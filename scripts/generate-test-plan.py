#!/usr/bin/env python3
"""Generate the SmartPDF comprehensive test plan XLSX file."""
import os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
from openpyxl.utils import get_column_letter

wb = Workbook()

# ─── Styles ─────────────────────────────────────────────────
hdr_font  = Font(bold=True, size=11, color="FFFFFF")
hdr_fill  = PatternFill("solid", fgColor="2F5496")
cat_font  = Font(bold=True, size=12, color="2F5496")
cat_fill  = PatternFill("solid", fgColor="D6E4F0")
pass_fill = PatternFill("solid", fgColor="C6EFCE")  # green
fail_fill = PatternFill("solid", fgColor="FFC7CE")  # red
na_fill   = PatternFill("solid", fgColor="FFEB9C")  # amber
wrap      = Alignment(wrap_text=True, vertical="top")
thin_border = Border(
    left=Side("thin"), right=Side("thin"),
    top=Side("thin"),  bottom=Side("thin"))

def style_header(ws, row):
    for c in range(1, ws.max_column + 1):
        cell = ws.cell(row, c)
        cell.font = hdr_font
        cell.fill = hdr_fill
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = thin_border

def style_category(ws, row):
    for c in range(1, ws.max_column + 1):
        cell = ws.cell(row, c)
        cell.font = cat_font
        cell.fill = cat_fill
        cell.border = thin_border

def add_row(ws, row, data, is_header=False, is_cat=False):
    for ci, val in enumerate(data, 1):
        c = ws.cell(row, ci, val)
        c.alignment = wrap
        c.border = thin_border
    if is_header:
        style_header(ws, row)
    elif is_cat:
        style_category(ws, row)

# ═══════════════════════════════════════════════════════════════
# SHEET 1 – Full Test Plan
# ═══════════════════════════════════════════════════════════════
ws = wb.active
ws.title = "Test Plan"

# Column widths
widths = [5, 18, 18, 48, 28, 22, 22, 22]
for i, w in enumerate(widths, 1):
    ws.column_dimensions[get_column_letter(i)].width = w

headers = ["#", "Module", "Feature", "Test Scenario", "Input / Steps",
           "Expected Result", "Actual Result", "Status (P/F/NA)"]
add_row(ws, 1, headers, is_header=True)

tests = [
    # ── CATEGORY ──
    ("", "A. PDF → DOCX Conversion", "", "", "", "", "", ""),
    (1, "", "Basic text", "Convert a text-only PDF with paragraphs, headings, and normal text.",
     "Open PDF → Convert → Choose DOCX → Save",
     "DOCX has correct text, paragraph separation, heading styles (H1-H4). No tables unless original had tables.", "", ""),
    (2, "", "Bold / Italic", "Convert PDF with bold, italic, and mixed-format text.",
     "Use PDF with bold headings, italic phrases, and normal text.",
     "Bold text preserved <b>bold</b>. Italic preserved <i>italic</i>. Normal text normal.", "", ""),
    (3, "", "Text colors", "Convert PDF with colored text (red, blue, green).",
     "PDF with at least 2 different text colors.",
     "Colors rendered in DOCX as RGB font colors.", "", ""),
    (4, "", "Font sizes", "PDF with H1 (24 pt), H2 (16 pt), body (11 pt).",
     "Multi-font-size PDF.",
     "Font sizes in DOCX match original (±2 pt tolerance).", "", ""),
    (5, "", "Multi-page PDF", "PDF with 3+ pages.",
     "3+ page PDF → DOCX",
     "All pages converted; page breaks between pages.", "", ""),
    (6, "", "Empty PDF", "PDF with no text (blank page).",
     "Open blank PDF → Convert → DOCX",
     "DOCX created with 1 empty paragraph (no crash).", "", ""),
    (7, "", "Large PDF", "100+ page PDF.",
     "Large PDF → DOCX",
     "Converts within 2 min. No memory leak.", "", ""),
    (8, "", "Special characters", "PDF with Unicode (à, é, ₹, 中文).",
     "Unicode PDF → DOCX",
     "All characters preserved; no mojibake.", "", ""),
    (9, "", "Center alignment", "PDF with centered text.",
     "Centered-title PDF → DOCX",
     "DOCX paragraph has center alignment.", "", ""),
    (10, "", "Fallback (no Python)", "Conversion when python3 is NOT installed.",
     "Uninstall or rename python3; convert PDF → DOCX.",
     "Falls back to JS conversion. Text is readable; basic bold/italic.", "", ""),

    # ── CATEGORY ──
    ("", "B. PDF → XLSX Conversion", "", "", "", "", "", ""),
    (11, "", "Multi-column table", "PDF with 3-column table (e.g. No., Name, Qty).",
     "Tablets PDF → XLSX",
     "3 columns detected. Row 1 = header (bold, blue fill). All cells have thin borders.", "", ""),
    (12, "", "Single-column list", "PDF with plain paragraphs (no table).",
     "Plain PDF → XLSX",
     "Falls back to single-column list in Column A.", "", ""),
    (13, "", "Bold headers", "PDF table has bold header row.",
     "Table PDF → XLSX",
     "Header row cells have bold font + blue background.", "", ""),
    (14, "", "Multi-page table", "PDF with table spanning 2+ pages.",
     "Multi-page PDF → XLSX",
     "All data merged into one sheet with correct rows.", "", ""),
    (15, "", "Empty PDF", "Blank PDF → XLSX",
     "Blank PDF → XLSX",
     "Empty workbook created (no crash).", "", ""),
    (16, "", "Fallback (no Python)", "XLSX conversion when python3 missing.",
     "No python → XLSX",
     "Falls back to JS XLSX. Plain text in cells; no formatting.", "", ""),

    # ── CATEGORY ──
    ("", "C. PDF → TXT Conversion", "", "", "", "", "", ""),
    (17, "", "Plain text PDF", "Simple text PDF → TXT",
     "Open → Convert → TXT → Save",
     "TXT file has all text; page headers like '--- Page 1 ---'.", "", ""),
    (18, "", "Multi-page PDF", "3-page PDF → TXT",
     "3-page PDF → TXT",
     "3 page sections separated by headers.", "", ""),

    # ── CATEGORY ──
    ("", "D. PDF → CSV Conversion", "", "", "", "", "", ""),
    (19, "", "Table to CSV", "Table PDF → CSV",
     "Table PDF → CSV",
     "CSV has comma-separated columns; 1 CSV per page if multi-page.", "", ""),
    (20, "", "Fallback CSV", "No table in PDF → CSV",
     "Plain PDF → CSV",
     "Creates single-column CSV with all text.", "", ""),

    # ── CATEGORY ──
    ("", "E. PDF → HTML Conversion", "", "", "", "", "", ""),
    (21, "", "Basic HTML", "Any PDF → HTML",
     "Convert PDF → HTML",
     "HTML with styled headings, tables (if detected), paragraphs, page breaks.", "", ""),
    (22, "", "HTML output check", "Open generated HTML in browser.",
     "Open HTML in Chrome/Firefox",
     "Renders correctly with CSS styling.", "", ""),

    # ── CATEGORY ──
    ("", "F. PDF → Images Conversion", "", "", "", "", "", ""),
    (23, "", "PNG export", "Single-page PDF → PNG",
     "PDF → Images → PNG → Save",
     "PNG with correct content; resolution 2x native.", "", ""),
    (24, "", "JPEG export", "PDF → JPEG (quality 85%)",
     "PDF → JPEG → Save",
     "JPEG file created; reasonable quality.", "", ""),
    (25, "", "Multi-page images", "5-page PDF → Images",
     "5-page PDF → Images → Folder",
     "5 image files: filename_page1.png … page5.png", "", ""),

    # ── CATEGORY ──
    ("", "G. DOCX → PDF Conversion", "", "", "", "", "", ""),
    (26, "", "DOCX to PDF", "Word document → PDF",
     "DOCX → Convert to PDF → Save",
     "PDF created. Content matches DOCX. Page size correct.", "", ""),
    (27, "", "DOCX headings", "DOCX with H1-H3 → PDF",
     "DOCX with headings → PDF",
     "Headings rendered with proper sizes/bold.", "", ""),
    (28, "", "DOCX with tables", "DOCX with 3-column table → PDF",
     "Table DOCX → PDF",
     "Table rendered correctly in PDF.", "", ""),
    (29, "", "DOCX TOC", "DOCX with Table of Contents → PDF",
     "TOC DOCX → PDF",
     "TOC rendered with dot leaders and page numbers.", "", ""),

    # ── CATEGORY ──
    ("", "H. XLSX → PDF Conversion", "", "", "", "", "", ""),
    (30, "", "Single sheet", "XLSX with 1 sheet → PDF",
     "Simple XLSX → PDF",
     "Table rendered with header row highlighted.", "", ""),
    (31, "", "Multiple sheets", "XLSX with 3 sheets → PDF",
     "3-sheet XLSX → PDF",
     "All sheets rendered in one PDF with separators.", "", ""),

    # ── CATEGORY ──
    ("", "I. Image → PDF Conversion", "", "", "", "", "", ""),
    (32, "", "PNG → PDF", "Single PNG → PDF",
     "PNG → Convert to PDF",
     "Image embedded in PDF; centered on page.", "", ""),
    (33, "", "JPEG → PDF", "Single JPEG → PDF",
     "JPEG → PDF",
     "Image embedded; page size matches chosen setting.", "", ""),
    (34, "", "Multiple images", "3 images → single PDF",
     "Select 3 images → Convert to PDF",
     "One PDF with 3 pages; each image on its own page.", "", ""),
    (35, "", "BMP/GIF/TIFF", "BMP, GIF, TIFF → PDF",
     "Non-PNG/JPEG image → PDF",
     "Image converted via canvas and embedded.", "", ""),
    (36, "", "Page sizes", "A3, A4, A5, Letter, Legal, Tabloid",
     "Image → PDF → change page size",
     "Output PDF has selected page dimensions.", "", ""),
    (37, "", "Orientation", "Landscape vs Portrait",
     "Image → PDF → choose landscape",
     "PDF page is landscape.", "", ""),

    # ── CATEGORY ──
    ("", "J. TXT → PDF Conversion", "", "", "", "", "", ""),
    (38, "", "Plain text", "TXT file → PDF",
     "TXT → PDF",
     "Monospaced font; line wrapping; multiple pages if needed.", "", ""),
    (39, "", "Long text", "1000-line TXT → PDF",
     "Long TXT → PDF",
     "Paginated correctly; no missing lines.", "", ""),

    # ── CATEGORY ──
    ("", "K. HTML → PDF Conversion", "", "", "", "", "", ""),
    (40, "", "HTML with tables", "HTML file → PDF",
     "HTML → PDF via printToPDF",
     "Styled PDF with headings/tables/borders.", "", ""),

    # ── CATEGORY ──
    ("", "L. CSV → PDF Conversion", "", "", "", "", "", ""),
    (41, "", "CSV table", "CSV with 3 columns → PDF",
     "CSV → PDF (handled as XLSX)",
     "Table rendered in PDF.", "", ""),

    # ── CATEGORY ──
    ("", "M. Merge PDFs", "", "", "", "", "", ""),
    (42, "", "Merge 2 PDFs", "Merge 2 single-page PDFs",
     "Select 2 PDFs → Merge → Save",
     "Single 2-page PDF. Pages in correct order.", "", ""),
    (43, "", "Merge 5+ PDFs", "Merge 5 PDFs",
     "Select 5 PDFs → Merge",
     "All pages merged; correct order.", "", ""),
    (44, "", "Drag-reorder merge", "Drag to reorder before merge.",
     "Add 3 PDFs; drag #3 to #1 position → Merge",
     "Pages follow drag order.", "", ""),
    (45, "", "Merge empty selection", "Click Merge with no PDFs added.",
     "Click Merge with 0 files",
     "Error message or disabled button (no crash).", "", ""),
    (46, "", "Merge password PDF", "Merge encrypted PDF.",
     "Add protected PDF → Merge",
     "Error or password prompt (no silent failure).", "", ""),

    # ── CATEGORY ──
    ("", "N. Split PDF", "", "", "", "", "", ""),
    (47, "", "Split by page count", "10-page PDF → 2 pages each",
     "Select 10-page PDF → Split every 2 pages",
     "5 output PDFs: 2+2+2+2+2 pages.", "", ""),
    (48, "", "Split single pages", "5-page PDF → each page",
     "Split every 1 page",
     "5 single-page PDFs.", "", ""),
    (49, "", "Split by range", "Split pages 2-4 from 10-page PDF",
     "Select pages 2-4 → Split",
     "Single 3-page PDF with pages 2,3,4.", "", ""),
    (50, "", "Split single page", "Split 1-page PDF",
     "1-page PDF → Split",
     "Error or message: cannot split single page.", "", ""),

    # ── CATEGORY ──
    ("", "O. Compress PDF", "", "", "", "", "", ""),
    (51, "", "Compress large PDF", "50 MB PDF → Compress",
     "50 MB PDF → Compress",
     "Output < original size. Content readable.", "", ""),
    (52, "", "Compression levels", "Try Low / Medium / High compression.",
     "Same PDF × 3 compression levels",
     "High produces smallest file. Low preserves most quality.", "", ""),
    (53, "", "Compress small PDF", "10 KB PDF → Compress",
     "Small PDF → Compress",
     "No crash; output size similar.", "", ""),

    # ── CATEGORY ──
    ("", "P. E-Sign PDF", "", "", "", "", "", ""),
    (54, "", "Image signature", "Add image signature to PDF.",
     "PDF → E-Sign → Upload signature image → Place → Save",
     "Signature image embedded on PDF.", "", ""),
    (55, "", "Draw signature", "Draw signature with mouse/trackpad.",
     "PDF → E-Sign → Draw → Save",
     "Drawn signature rendered on PDF.", "", ""),
    (56, "", "Type signature", "Type name as signature.",
     "PDF → E-Sign → Type 'John Doe' → Pick font → Save",
     "Typed signature rendered on PDF.", "", ""),
    (57, "", "Multi-page sign", "Sign specific pages of multi-page PDF.",
     "3-page PDF → sign only page 2",
     "Signature on page 2 only; pages 1,3 untouched.", "", ""),
    (58, "", "Delete signature", "Remove placed signature.",
     "Add signature → Delete/undo",
     "Signature removed; PDF unchanged.", "", ""),

    # ── CATEGORY ──
    ("", "Q. Create PDF", "", "", "", "", "", ""),
    (59, "", "Create from blank", "Create new PDF from scratch.",
     "Create PDF → Add text → Save",
     "New PDF with typed content.", "", ""),
    (60, "", "Add pages", "Add multiple pages to created PDF.",
     "Create PDF → Add 3 pages",
     "3-page PDF created.", "", ""),

    # ── CATEGORY ──
    ("", "R. Preview PDF", "", "", "", "", "", ""),
    (61, "", "Open and scroll", "Open PDF in Preview tab.",
     "Open PDF → Preview",
     "All pages rendered; smooth scrolling.", "", ""),
    (62, "", "Zoom in/out", "Zoom controls in preview.",
     "Preview → zoom 200% → zoom 50%",
     "Zoom works; rendering sharp.", "", ""),
    (63, "", "Page navigation", "Jump to page 5 of 10.",
     "Preview 10-page PDF → Go to page 5",
     "Navigates to page 5.", "", ""),
    (64, "", "Thumbnails", "Thumbnail sidebar.",
     "Preview → thumbnails visible",
     "All pages shown as thumbnails; clicking navigates.", "", ""),

    # ── CATEGORY ──
    ("", "S. Drag & Drop", "", "", "", "", "", ""),
    (65, "", "Drag PDF into app", "Drag a PDF file onto the application window.",
     "Drag test.pdf onto app",
     "PDF loads and is usable.", "", ""),
    (66, "", "Drag multiple PDFs", "Drag 3 PDFs into Merge tab.",
     "Drag 3 PDFs → Merge area",
     "All 3 added to merge list.", "", ""),

    # ── CATEGORY ──
    ("", "T. Error Handling", "", "", "", "", "", ""),
    (67, "", "Non-PDF file", "Try to open .exe as PDF.",
     "File → Open → select .exe",
     "File filtered; cannot select non-PDF.", "", ""),
    (68, "", "Corrupt PDF", "Damaged/invalid PDF file.",
     "Open corrupt.pdf",
     "Error message displayed; no crash.", "", ""),
    (69, "", "No disk space", "Save to full disk.",
     "Fill disk → convert → save",
     "Error message; no crash.", "", ""),
    (70, "", "Cancel dialogs", "Cancel file save/open dialog.",
     "Open dialog → Cancel",
     "App returns to previous state; no error.", "", ""),
    (71, "", "Close during operation", "Close app while converting large PDF.",
     "Start 100MB conversion → close window",
     "Clean exit or graceful warning.", "", ""),

    # ── CATEGORY ──
    ("", "U. UI / UX", "", "", "", "", "", ""),
    (72, "", "Dark / Light mode", "Toggle between dark and light themes.",
     "Preferences → Switch theme",
     "UI updates correctly; all text readable.", "", ""),
    (73, "", "Status bar", "Check status bar messages.",
     "Perform any operation",
     "Status bar shows progress/messages.", "", ""),
    (74, "", "Tab switching", "Switch between Convert, Merge, Split, etc.",
     "Click each sidebar tab",
     "Each tab loads its UI without lag.", "", ""),
    (75, "", "Resize window", "Resize app window to 800×600 and 1920×1080.",
     "Drag window corners",
     "UI responsive; no elements cut off.", "", ""),

    # ── CATEGORY ──
    ("", "V. Cross-Platform", "", "", "", "", "", ""),
    (76, "", "macOS build", "Install and run on macOS (Apple Silicon).",
     "Open DMG → drag to Applications → launch",
     "App launches; all features work.", "", ""),
    (77, "", "macOS (Intel)", "Install and run on macOS Intel (x64).",
     "Open x64 DMG → install → launch",
     "App launches; no architecture errors.", "", ""),
    (78, "", "Windows build", "Install on Windows 10/11.",
     "Run .exe installer → launch",
     "App installs; Python detection uses 'python'.", "", ""),
    (79, "", "Linux build", "Install AppImage on Ubuntu/Debian.",
     "chmod +x AppImage → run",
     "App launches; python3 used for bridges.", "", ""),
]

row = 2
for t in tests:
    if not t[0] and t[1]:  # category row
        add_row(ws, row, list(t), is_cat=True)
    else:
        add_row(ws, row, list(t))
    row += 1

# Add legend at bottom
row += 1
add_row(ws, row, ["", "LEGEND", "", "", "", "", "", ""], is_cat=True)
row += 1
colors = [
    ("Green", pass_fill, "PASS – Feature works as expected"),
    ("Red", fail_fill, "FAIL – Feature does not work"),
    ("Amber", na_fill, "N/A – Not applicable (e.g., Python not installed for fallback test)"),
]
for label, fill, desc in colors:
    c = ws.cell(row, 2, label)
    c.fill = fill; c.font = Font(bold=True); c.border = thin_border
    ws.cell(row, 3, desc).border = thin_border
    row += 1

# ═══════════════════════════════════════════════════════════════
# SHEET 2 – Prerequisites & Setup
# ═══════════════════════════════════════════════════════════════
ws2 = wb.create_sheet("Setup & Prerequisites")

ws2.column_dimensions["A"].width = 28
ws2.column_dimensions["B"].width = 60

rows2 = [
    ("Item", "Details"),
    ("", ""),
    ("Python 3 (optional)", "Install python3 (macOS: brew install python3, Windows: python.org, Linux: sudo apt install python3). Required for high-fidelity DOCX/XLSX conversion."),
    ("", "After installing python3:"),
    ("", 'pip3 install pymupdf python-docx openpyxl'),
    ("", ""),
    ("Test PDFs needed", "Create sample PDFs for each scenario:"),
    ("", "1. text_only.pdf — plain paragraphs, no tables"),
    ("", "2. formatted.pdf — bold, italic, colored text, multiple font sizes"),
    ("", "3. table_3col.pdf — 3-column table (like Tablets PDF)"),
    ("", "4. multipage.pdf — 5+ pages with headings and paragraphs"),
    ("", "5. blank.pdf — single empty page"),
    ("", "6. unicode.pdf — special characters: àé₹中文"),
    ("", "7. centered.pdf — title centered, body left-aligned"),
    ("", "8. large.pdf — 100+ pages (generate with Python or Word)"),
    ("", ""),
    ("Test Input Files", "Create files for Convert To PDF:"),
    ("", "1. test.docx — Word document with H1-H3, bold, italic, tables, TOC"),
    ("", "2. test.xlsx — Excel with 3 sheets, formulas, formatting"),
    ("", "3. test.png, test.jpg, test.bmp, test.gif — sample images"),
    ("", "4. test.txt — 1000-line text file"),
    ("", "5. test.html — HTML with tables and CSS"),
    ("", "6. test.csv — 3-column CSV"),
    ("", ""),
    ("Merge Test Files", "Create multiple small PDFs (1-2 pages each) for merge testing."),
    ("", ""),
    ("Split Test Files", "Create a 10-page PDF for split testing."),
    ("", ""),
    ("Compress Test File", "Create or obtain a 50+ MB PDF for compress testing."),
    ("", ""),
    ("E-Sign Test", "Have a sample signature image (PNG/JPG) ready."),
]

for i, (a, b) in enumerate(rows2, 1):
    c1 = ws2.cell(i, 1, a)
    c2 = ws2.cell(i, 2, b)
    c1.font = Font(bold=True) if a else Font()
    c2.alignment = wrap
    c1.border = thin_border
    c2.border = thin_border

# ═══════════════════════════════════════════════════════════════
# SHEET 3 – Results Summary
# ═══════════════════════════════════════════════════════════════
ws3 = wb.create_sheet("Results Summary")

ws3.column_dimensions["A"].width = 30
ws3.column_dimensions["B"].width = 20

summary_headers = ["Metric", "Value"]
for i, h in enumerate(summary_headers, 1):
    c = ws3.cell(1, i, h)
    c.font = hdr_font; c.fill = hdr_fill; c.border = thin_border

metrics = [
    ("Total Test Cases", "=COUNTA('Test Plan'!D:D)-1"),
    ("PASS", "=COUNTIF('Test Plan'!H:H,\"P\")"),
    ("FAIL", "=COUNTIF('Test Plan'!H:H,\"F\")"),
    ("N/A", "=COUNTIF('Test Plan'!H:H,\"N/A\")"),
    ("Pass Rate", "=IF((B3+B4+B5)=0,\"0%\",TEXT(B3/(B3+B4)*100,\"0.0\")&\"%\")"),
    ("", ""),
    ("Tester Name", ""),
    ("Date Tested", ""),
    ("App Version", "1.0.0"),
    ("Platform", "e.g., macOS 25 (arm64) / Windows 11 / Ubuntu 24.04"),
    ("Python Version", "e.g., Python 3.14.6 (run: python3 --version)"),
]

for i, (k, v) in enumerate(metrics, 2):
    ws3.cell(i, 1, k).font = Font(bold=True)
    ws3.cell(i, 2, v)
    ws3.cell(i, 1).border = thin_border
    ws3.cell(i, 2).border = thin_border

# ─── Save ─────────────────────────────────────────────────
out_path = os.path.join(os.path.dirname(__file__), "..", "SmartPDF_Test_Plan.xlsx")
wb.save(out_path)
print(f"Test plan saved to: {os.path.abspath(out_path)}")