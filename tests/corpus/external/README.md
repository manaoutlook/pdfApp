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
> - **`.xls`: still ALL ASCII placeholders** (not BIFF/OLE2) → gracefully skipped.
>   Replace with Excel-saved `.xls` to certify true BIFF support.
> - **`.pdf`: 2 real text/vector PDFs** — exercise the extraction + compress gate.
>   Rasterize profiles inflate text PDFs; **Lossless** reduces them (expected).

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
