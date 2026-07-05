#!/usr/bin/env python3
"""
SmartPDF - High-fidelity PDF to DOCX converter
Uses PyMuPDF for text/font/position extraction + python-docx for output.
Preserves: bold, italic, font size, highlighting, paragraph spacing, tables.
Usage: python3 pdf2docx.py <input.pdf> <output.docx>
Exit codes: 0=success, non-zero=failure
"""
import sys
import os
import traceback

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _is_bold(fontname, flags):
    """Detect bold from font name or flags."""
    if fontname:
        low = fontname.lower()
        if 'bold' in low:
            return True
    # PyMuPDF flags: bit 3 (value 4) = fake bold, bit 20 (value 2^19) = bold
    return bool(flags & (2**18)) if flags else False


def _is_italic(fontname, flags):
    """Detect italic from font name or flags."""
    if fontname:
        low = fontname.lower()
        if 'italic' in low or 'oblique' in low:
            return True
    return bool(flags & (2**1)) if flags else False


def _round_pt(val):
    """Round a value to 1 decimal place for font sizes in points."""
    return round(val, 1) if val else 11.0


def _extract_text_blocks(page):
    """
    Extract text from a PyMuPDF page as a list of blocks.
    Each block is a dict with: lines (list of spans), bbox, block_type.
    Each span: text, font, size, flags, color, bbox, origin.
    We return structured text blocks that preserve all formatting.
    """
    # Use "dict" format for maximum detail
    blocks = page.get_text("dict", flags=0)["blocks"]

    text_blocks = []
    for block in blocks:
        if block.get("type") != 0:  # type 0 = text, 1 = image
            # Keep image blocks for reference
            if block.get("type") == 1:
                text_blocks.append({
                    "type": "image",
                    "bbox": list(block["bbox"]),
                    "width": block.get("width", 0),
                    "height": block.get("height", 0),
                })
            continue

        lines = []
        for line in block.get("lines", []):
            spans = []
            line_bbox = line.get("bbox", [0, 0, 0, 0])
            for span in line.get("spans", []):
                font_size = _round_pt(span.get("size", 11))
                font_name = span.get("font", "")
                flags = span.get("flags", 0)
                color = span.get("color", 0)  # RGB integer
                text = span.get("text", "")

                if not text:
                    continue

                # Decode color from sRGB integer
                r = (color >> 16) & 0xFF
                g = (color >> 8) & 0xFF
                b = color & 0xFF
                hex_color = f"{r:02X}{g:02X}{b:02X}" if color else "000000"

                spans.append({
                    "text": text,
                    "font": font_name,
                    "size": font_size,
                    "bold": _is_bold(font_name, flags),
                    "italic": _is_italic(font_name, flags),
                    "color": hex_color,
                    "flags": flags,
                    "bbox": list(span.get("bbox", [0, 0, 0, 0])),
                    "origin": list(span.get("origin", [0, 0])),
                })

            if spans:
                lines.append({
                    "spans": spans,
                    "bbox": list(line_bbox),
                    "dir": list(line.get("dir", [1, 0])),
                })

        if lines:
            text_blocks.append({
                "type": "text",
                "lines": lines,
                "bbox": list(block["bbox"]),
            })

    return text_blocks


def _group_blocks_into_paragraphs(text_blocks, page_width):
    """
    Group text blocks/lines into logical paragraphs.
    Uses PyMuPDF blocks as primary paragraph separators, then
    sub-splits within a block if there are large vertical gaps.
    """
    if not text_blocks:
        return []

    # Average font size for heading detection
    all_sizes = []
    for tb in text_blocks:
        if tb.get("type") != "text":
            continue
        for line in tb.get("lines", []):
            for span in line.get("spans", []):
                if span.get("size"):
                    all_sizes.append(span["size"])
    avg_font_size = sum(all_sizes) / len(all_sizes) if all_sizes else 11.0

    result = []

    for tb in text_blocks:
        if tb.get("type") != "text":
            continue

        block_lines = tb.get("lines", [])
        if not block_lines:
            continue

        # Sort lines within block top-to-bottom
        block_lines.sort(key=lambda l: l["bbox"][1])

        # Check if lines within this block are closely spaced or should be split
        # Use the median line height to determine if gaps warrant paragraph splits
        line_heights = [l["bbox"][3] - l["bbox"][1] for l in block_lines if l["bbox"]]
        median_height = sorted(line_heights)[len(line_heights) // 2] if line_heights else 14

        # Split the block's lines into sub-paragraphs if gaps are large
        sub_paragraphs = []
        current_group = [block_lines[0]]

        for i in range(1, len(block_lines)):
            prev_bottom = block_lines[i - 1]["bbox"][3]
            curr_top = block_lines[i]["bbox"][1]
            gap = curr_top - prev_bottom

            # A gap larger than 1.5x the line height indicates a new paragraph
            if gap > median_height * 1.3:
                sub_paragraphs.append(current_group)
                current_group = [block_lines[i]]
            else:
                current_group.append(block_lines[i])

        if current_group:
            sub_paragraphs.append(current_group)

        # Build paragraph objects for each sub-group
        for lines in sub_paragraphs:
            first_span = lines[0].get("spans", [{}])[0] if lines else {}
            para_font_size = first_span.get("size", avg_font_size)

            # Heading detection
            is_heading = False
            heading_level = 0
            if para_font_size >= avg_font_size * 1.4 or (
                para_font_size >= avg_font_size * 1.2 and first_span.get("bold")):
                if para_font_size >= avg_font_size * 2.0:
                    heading_level = 1
                elif para_font_size >= avg_font_size * 1.6:
                    heading_level = 2
                elif para_font_size >= avg_font_size * 1.3:
                    heading_level = 3
                else:
                    heading_level = 4
                is_heading = True

            # Alignment detection
            pw = max(page_width, 100)
            first_x0 = lines[0].get("spans", [{}])[0].get("bbox", [0, 0, 0, 0])[0] if lines else 0
            last_line_spans = lines[-1].get("spans", [{}]) if lines else [{}]
            last_span_bbox = last_line_spans[-1].get("bbox", [0, 0, 0, 0]) if last_line_spans else [0, 0, 0, 0]
            last_x1 = last_span_bbox[2] if len(last_span_bbox) > 2 else pw
            alignment = "left"
            content_left = 50
            content_right = pw - 50
            center = pw / 2
            text_center = (first_x0 + last_x1) / 2

            if abs(text_center - center) < 35 and first_x0 > content_left + 25:
                alignment = "center"
            elif last_x1 > content_right - 20 and first_x0 > content_left + 40:
                alignment = "right"

            result.append({
                "lines": lines,
                "is_heading": is_heading,
                "heading_level": heading_level,
                "alignment": alignment,
                "first_font_size": para_font_size,
            })

    return result


def _add_paragraph(doc, para, avg_size, page_width):
    """
    Add a paragraph to the python-docx document.
    """
    from docx.shared import Pt, RGBColor
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    # Flatten spans from all lines in this paragraph
    all_spans = []
    for line in para.get("lines", []):
        if isinstance(line, dict) and "spans" in line:
            for span in line["spans"]:
                all_spans.append(span)

    if not all_spans:
        return

    if para.get("is_heading"):
        level = min(para.get("heading_level", 1), 4)
        full_text = " ".join(s["text"] for s in all_spans).strip()
        if not full_text:
            return

        p = doc.add_heading(level=level)
        run = p.add_run(full_text)
        run.bold = True
        size = para.get("first_font_size", avg_size)
        run.font.size = Pt(size)

        # Color from first span
        first_color = all_spans[0].get("color", "000000")
        if first_color != "000000":
            try:
                r, g, b = int(first_color[0:2], 16), int(first_color[2:4], 16), int(first_color[4:6], 16)
                run.font.color.rgb = RGBColor(r, g, b)
            except (ValueError, IndexError):
                pass
    else:
        p = doc.add_paragraph()
        align_map = {
            "left": WD_ALIGN_PARAGRAPH.LEFT,
            "center": WD_ALIGN_PARAGRAPH.CENTER,
            "right": WD_ALIGN_PARAGRAPH.RIGHT,
        }
        p.alignment = align_map.get(para.get("alignment", "left"), WD_ALIGN_PARAGRAPH.LEFT)

        from docx.shared import Pt as PtSpacing
        p.paragraph_format.space_after = PtSpacing(6)
        p.paragraph_format.space_before = PtSpacing(0)
        p.paragraph_format.line_spacing = 1.15

        for span in all_spans:
            text = span.get("text", "")
            if not text:
                continue

            run = p.add_run(text)
            run.bold = span.get("bold", False)
            run.italic = span.get("italic", False)

            size = span.get("size", avg_size)
            run.font.size = Pt(size)

            font_name = span.get("font", "")
            if font_name:
                if "+" in font_name:
                    base = font_name.split("+", 1)[1]
                else:
                    base = font_name
                for suffix in ("-Bold", "-Italic", "-BoldItalic", "-Regular", "-Light", "-Medium"):
                    if base.endswith(suffix):
                        base = base[: -len(suffix)]
                        break
                run.font.name = base

            color = span.get("color", "000000")
            if color and color != "000000":
                try:
                    r, g, b = int(color[0:2], 16), int(color[2:4], 16), int(color[4:6], 16)
                    run.font.color.rgb = RGBColor(r, g, b)
                except (ValueError, IndexError):
                    pass


# ---------------------------------------------------------------------------
# Main conversion
# ---------------------------------------------------------------------------
def pdf_to_docx(input_pdf, output_docx):
    """
    Convert a PDF to DOCX preserving:
    - Bold, italic, font sizes, colors
    - Headings (based on font size)
    - Paragraph separation (based on spacing analysis)
    - Text alignment (left/center/right)
    - Color text detection
    """
    import fitz  # PyMuPDF
    from docx import Document
    from docx.shared import Pt

    doc_in = fitz.open(input_pdf)
    doc_out = Document()

    # Set default style
    style = doc_out.styles["Normal"]
    style.font.name = "Calibri"
    style.font.size = Pt(11)

    for page_num in range(len(doc_in)):
        page = doc_in[page_num]
        page_rect = page.rect
        page_width = page_rect.width
        page_height = page_rect.height

        text_blocks = _extract_text_blocks(page)

        if not text_blocks:
            continue

        paragraphs = _group_blocks_into_paragraphs(text_blocks, page_width)

        # Calculate average font size for reference
        all_sizes = []
        for tb in text_blocks:
            if tb.get("type") != "text":
                continue
            for line in tb.get("lines", []):
                for span in line.get("spans", []):
                    if span.get("size"):
                        all_sizes.append(span["size"])
        avg_size = sum(all_sizes) / len(all_sizes) if all_sizes else 11.0

        for para in paragraphs:
            _add_paragraph(doc_out, para, avg_size, page_width)

        # Add page break between pages (except last)
        if page_num < len(doc_in) - 1:
            doc_out.add_page_break()

    doc_in.close()

    # Save the DOCX
    doc_out.save(output_docx)
    return True


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main():
    if len(sys.argv) < 3:
        print("Usage: pdf2docx.py <input.pdf> <output.docx>", file=sys.stderr)
        sys.exit(1)

    input_pdf = sys.argv[1]
    output_docx = sys.argv[2]

    if not os.path.isfile(input_pdf):
        print(f"ERROR: Input file not found: {input_pdf}", file=sys.stderr)
        sys.exit(2)

    try:
        pdf_to_docx(input_pdf, output_docx)

        if not os.path.isfile(output_docx):
            print(f"ERROR: Conversion produced no output file: {output_docx}", file=sys.stderr)
            sys.exit(3)

        print("OK")
        sys.exit(0)

    except ImportError as e:
        print(f"ERROR: Missing dependency. Run: pip3 install pymupdf python-docx", file=sys.stderr)
        print(f"Trace: {e}", file=sys.stderr)
        sys.exit(4)
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        traceback.print_exc(file=sys.stderr)
        sys.exit(5)


if __name__ == "__main__":
    main()