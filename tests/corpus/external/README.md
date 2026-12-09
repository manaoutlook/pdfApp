# External corpus — real-world "version" documents

Drop REAL files produced by the apps/versions you want to certify here.
`tests/run-headless.js` and `tests/run-electron.js` scan this folder
**recursively**, so organise files in sub-folders (`word/`, `Excel/`, `CSV/`,
`HTML/`, `Text/`, `images/`, `pdf/`). Every file is run through the same handlers
the app uses: `.docx`/`.doc` → printToPDF, `.xls`/`.xlsx`/`.csv` → SheetJS → PDF,
`.txt`/`.html` → PDF, images → from-image → PDF, `.pdf` → extract (+ compress gate).

> ℹ Status of what's here now (auto-detected by magic bytes):
> - **`.doc`: mostly REAL** — 12 genuine OLE2 Word 97-2003 files convert fine. Still
>   ASCII placeholders (replace to certify those exact variants): `complex-formatting.doc`,
>   `images.doc`, `simple.doc`, `tables.doc`, `unicode-vietnamese.doc`.
> - **`.docx`: all real** — including `password_protected_placeholder.docx`, an
>   *encrypted* (CDFV2/OLE2) OOXML file. It is now decrypted with its password
>   (see `KNOWN_PASSWORDS` in the runners) and parsed/converted like any other docx.
> - **`.xls`: now all REAL** — 11 genuine OLE2/BIFF8 workbooks (Excel 97-2003) convert
>   through SheetJS, including `Large_Dataset_50K.xls`, `unicode-vietnamese.xls` and
>   `Enterprise Excel Stress Test.xls`. No ASCII placeholders remain.
> - **`images/`: 49 files = 39 supported-format images + 7 documented limitations
>   (WebP×3, AVIF, HEIC, JP2, ICO) + 3 hostile inputs.**
>   Supported and decoded for real: PNG (RGBA/transparent, palette-indexed, 1-bit,
>   16-bit, metadata, 1×1, 10000×10, 8000×8000, 4000×3000), JPG/JPEG (baseline,
>   progressive, CMYK, ICC-profiled, quality 50/75/95, 300 DPI, `.jpeg` ext,
>   `UPPERCASE.JPG`, **EXIF Orientation=6** → page is 1200×800, not 800×1200),
>   GIF (incl. animated), BMP, SVG (simple + rich), TIFF (**LZW-compressed via
>   `utif`**, plus `multipage.tiff` → 2 pages). Non-ASCII filename (Vietnamese) works.
>   **Rejected on purpose** (decoder not available: WebP, AVIF, HEIC, JP2, ICO) —
>   the UI/API returns an actionable "re-export as PNG or JPG" message and the
>   batch skips the file without failing the rest. **Hostile inputs:**
>   `corrupt_garbage.jpg` (no SOI → hard reject), `corrupt_truncated.jpg`
>   (partial decode — libjpeg recovers the scanlines it has, like a browser →
>   still converts), `zero-byte.png` (empty → skip).
> - **`.pdf`: 31 real text/vector PDFs** — extraction + compress gate. Newly
>   generated for coverage: `100_pages.pdf` (120 pages), `fillable_form.pdf`
>   (6 AcroForm fields), `rotated_pages.pdf` (0/90/180/270),
>   `scanned_image_only.pdf` (>500 KB JPEG-only pages, so the "compress ≥20%"
>   gate can actually be met). Rasterize profiles inflate text PDFs; **Lossless**
>   reduces them (expected).
> - Regenerate the synthetic fixtures with `python3 tests/lib/gen-image-fixtures.py`,
>   `node tests/lib/gen-pdf-fixtures.js` and `python3 tests/lib/gen-pdf-fixtures.py`
>   (deterministic; the image generator needs Pillow).

This is where true **Word/Excel "version" testing** happens. The generated
fixtures in `tests/.generated/` are structural probes only; they cannot
reproduce the namespace/style/rsid differences between real producers.

## Suggested minimum set

DOCX (name them so the report is readable, e.g. `word2016-basic.docx`):

- Word 2007 (.docx) — one simple doc
- Word 2010, 2013, 2016, 2019, Microsoft 365 — same content, each saved by that version
- LibreOffice Writer (.docx export)
- Google Docs (.docx download)
- Apple Pages (.docx export)
- One document with each of: headings/TOC, a large table, bullet+numbered lists,
  embedded images, headers/footers, footnotes, track-changes, comments,
  and a Unicode/CJK/RTL (Arabic/Hebrew) sample
- One LONG document (30+ pages) to verify pagination
- One legacy `.doc` (Word 97-2003) — **SUPPORTED**: OLE2 files are parsed via
  `word-extractor` and rendered with printToPDF; a non-OLE2/"placeholder" `.doc`
  is rejected gracefully

Also welcome (used by the Electron runner):

- XLSX from Excel 2010/2016/365, Google Sheets, LibreOffice Calc
  (single sheet, multi-sheet, merged cells, formulas, large sheet)
- PNG/JPG/GIF/BMP/TIFF images, and multi-image batches
- Real-world PDFs: text PDF, scanned PDF (image-only), fillable form,
  password-protected, Unicode, a 100+ page file

Keep files small enough to commit or share out-of-band. Do not commit
confidential data — use redacted samples.
