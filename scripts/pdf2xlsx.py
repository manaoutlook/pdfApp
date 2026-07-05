#!/usr/bin/env python3
"""
SmartPDF - PDF to XLSX: detects multi-column tables, falls back to list.
Uses PyMuPDF + openpyxl. Preserves bold, italic, font sizes, colors.
Usage: python3 pdf2xlsx.py <input.pdf> <output.xlsx>
"""
import sys, os, traceback
from collections import Counter

def _is_bold(fnt, flg):
    return ('bold' in (fnt or '').lower()) or bool(flg & (2**18))
def _is_italic(fnt, flg):
    return ('italic' in (fnt or '').lower() or 'oblique' in (fnt or '').lower()) or bool(flg & (2**1))
def _hex(rgb):
    if not rgb: return "000000"
    return f"{(rgb>>16)&0xFF:02X}{(rgb>>8)&0xFF:02X}{rgb&0xFF:02X}"

def extract_all_spans(page):
    blocks = page.get_text("dict", flags=0)["blocks"]
    spans = []
    for b in blocks:
        if b.get("type") != 0: continue
        for line in b.get("lines", []):
            y = (line["bbox"][1] + line["bbox"][3]) / 2
            for s in line.get("spans", []):
                t = s.get("text", "").strip()
                if not t: continue
                spans.append({
                    "text": t, "y": y,
                    "x0": s["bbox"][0], "x1": s["bbox"][2],
                    "size": round(s.get("size", 10), 1),
                    "bold": _is_bold(s.get("font",""), s.get("flags",0)),
                    "italic": _is_italic(s.get("font",""), s.get("flags",0)),
                    "color": _hex(s.get("color",0)),
                })
    spans.sort(key=lambda s: (s["y"], s["x0"]))
    return spans


def group_spans_into_rows(spans):
    if not spans: return []
    rows = []; cur = [spans[0]]; cy = spans[0]["y"]
    for s in spans[1:]:
        if abs(s["y"] - cy) <= 3.0:
            cur.append(s); cy = sum(x["y"] for x in cur) / len(cur)
        else:
            cur.sort(key=lambda x: x["x0"]); rows.append(cur)
            cur = [s]; cy = s["y"]
    if cur: cur.sort(key=lambda x: x["x0"]); rows.append(cur)
    return rows


def detect_columns(rows, page_width):
    """
    Find columns by counting how many data rows have a span starting at each X.
    A column is a tight X-cluster that appears in many rows.
    """
    if len(rows) < 3: return None

    # Count X positions across ALL rows (including header)
    x_row_count = Counter()
    for row in rows:
        seen = set()
        for s in row:
            # Round to nearest 5pt to group tiny variations
            rx = round(s["x0"] / 5) * 5
            if rx not in seen:
                x_row_count[rx] += 1
                seen.add(rx)

    # Find X positions that appear in multiple rows
    # Use a lower threshold to catch auto-numbering columns
    min_rows = max(3, len(rows) // 3)
    candidate_x = sorted(x for x, cnt in x_row_count.items() if cnt >= min_rows)
    if len(candidate_x) < 2: return None

    # Merge candidates within 5pt into single column centers
    # (e.g., 280 and 282 merge, but 280 and 291 stay separate)
    merge_thresh = 5
    col_centers = []
    cur = [candidate_x[0]]
    for i in range(1, len(candidate_x)):
        if candidate_x[i] - candidate_x[i-1] <= merge_thresh:
            cur.append(candidate_x[i])
        else:
            col_centers.append(round(sum(cur) / len(cur)))
            cur = [candidate_x[i]]
    if cur: col_centers.append(round(sum(cur) / len(cur)))
    col_centers.sort()

    if len(col_centers) < 2: return None

    # Build column boundaries: midpoints between centers with padding
    col_pairs = []
    for i, center in enumerate(col_centers):
        if i == 0:
            left = max(0, center - 35)
        else:
            left = (col_centers[i-1] + center) // 2
        if i == len(col_centers) - 1:
            right = min(page_width, center + 80)
        else:
            right = (center + col_centers[i+1]) // 2
        col_pairs.append((left, right))

    # Validate: need at least 3 rows with spans in >= 2 columns
    valid_rows = 0
    for row in rows[-20:]:  # check last 20 rows
        filled = set()
        for s in row:
            sx = (s["x0"] + s["x1"]) / 2
            for ci, (left, right) in enumerate(col_pairs):
                if left <= sx < right:
                    filled.add(ci)
        if len(filled) >= 2:
            valid_rows += 1

    if valid_rows < 3: return None
    return col_pairs


def build_table_rows(rows, col_pairs):
    table = []
    for row in rows:
        cells = [{"text": "", "bold": False, "italic": False, "size": 10, "color": "000000"}
                 for _ in col_pairs]
        for s in row:
            sx = (s["x0"] + s["x1"]) / 2
            for ci, (left, right) in enumerate(col_pairs):
                if left <= sx < right:
                    if cells[ci]["text"]:
                        cells[ci]["text"] += " " + s["text"]
                    else:
                        cells[ci]["text"] = s["text"]
                        cells[ci]["bold"] = s["bold"]
                        cells[ci]["italic"] = s["italic"]
                        cells[ci]["size"] = s["size"]
                        cells[ci]["color"] = s["color"]
                    break
        if any(c["text"] for c in cells):
            table.append(cells)
    return table


def create_xlsx_from_table(table, output_path):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Border, Side, Alignment, Color

    wb = Workbook(); ws = wb.active; ws.title = "Table"
    border = Border(left=Side('thin','999999'), right=Side('thin','999999'),
                    top=Side('thin','999999'), bottom=Side('thin','999999'))
    hdr_f = Font(bold=True, size=11); hdr_fill = PatternFill('solid', fgColor='D9E2F3')
    hdr_a = Alignment(horizontal='center', vertical='center', wrap_text=True)
    ca = Alignment(vertical='top', wrap_text=True)

    for ri, row in enumerate(table):
        for ci, cell in enumerate(row):
            c = ws.cell(row=ri+1, column=ci+1)
            c.value = cell["text"]; c.border = border
            if ri == 0:
                c.font = hdr_f; c.fill = hdr_fill; c.alignment = hdr_a
            else:
                fp = {"size": int(cell.get("size", 10))}
                if cell.get("bold"): fp["bold"] = True
                if cell.get("italic"): fp["italic"] = True
                clr = cell.get("color","000000")
                if clr != "000000":
                    try: fp["color"] = Color(rgb=clr)
                    except: pass
                c.font = Font(**fp); c.alignment = ca

    for ci in range(len(table[0]) if table else 0):
        mx = 5
        for row in table:
            txt = str(row[ci].get("text", "")) if ci < len(row) else ""
            mx = max(mx, min(len(txt) + 3, 50))
        ws.column_dimensions[ws.cell(1, ci+1).column_letter].width = mx
    wb.save(output_path)


def create_xlsx_from_list(lines_list, output_path):
    from openpyxl import Workbook
    from openpyxl.styles import Font, Alignment, Color
    wb = Workbook(); ws = wb.active; ws.title = "Content"
    rn = 1
    for lines in lines_list:
        for ln in lines:
            c = ws.cell(row=rn, column=1); c.value = ln["text"]
            fa = {"size": int(ln.get("size", 10))}
            if ln.get("bold"): fa["bold"] = True
            if ln.get("italic"): fa["italic"] = True
            clr = ln.get("color","000000")
            if clr != "000000":
                try: fa["color"] = Color(rgb=clr)
                except: pass
            c.font = Font(**fa)
            c.alignment = Alignment(vertical="top", wrap_text=True)
            rn += 1
        rn += 1
    mx = 20
    for r in ws.iter_rows(min_col=1, max_col=1):
        for c in r:
            if c.value: mx = max(mx, min(len(str(c.value)) + 5, 120))
    ws.column_dimensions["A"].width = mx
    wb.save(output_path)


def pdf_to_xlsx(input_pdf, output_xlsx):
    import fitz
    doc = fitz.open(input_pdf)
    all_lines = []
    for pg in range(len(doc)):
        page = doc[pg]
        spans = extract_all_spans(page)
        if not spans: continue
        rows = group_spans_into_rows(spans)
        if not rows: continue
        col_pairs = detect_columns(rows, page.rect.width)
        if col_pairs:
            table = build_table_rows(rows, col_pairs)
            doc.close()
            create_xlsx_from_table(table, output_xlsx)
            return True
        else:
            for row in rows:
                txt = " ".join(s["text"] for s in row).strip()
                if txt:
                    all_lines.append({"text": txt, "bold": row[0]["bold"],
                                      "italic": row[0]["italic"], "size": row[0]["size"],
                                      "color": row[0]["color"]})
    doc.close()
    if not all_lines:
        from openpyxl import Workbook; Workbook().save(output_xlsx); return True
    create_xlsx_from_list([all_lines], output_xlsx)
    return True


def main():
    if len(sys.argv) < 3:
        print("Usage: pdf2xlsx.py <input.pdf> <output.xlsx>", file=sys.stderr); sys.exit(1)
    try:
        pdf_to_xlsx(sys.argv[1], sys.argv[2])
        if not os.path.isfile(sys.argv[2]):
            print("ERROR: No output", file=sys.stderr); sys.exit(3)
        print("OK")
    except ImportError as e:
        print(f"ERROR: pip3 install pymupdf openpyxl", file=sys.stderr); sys.exit(4)
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        traceback.print_exc(file=sys.stderr); sys.exit(5)


if __name__ == "__main__":
    main()