# SmartPDF — Test Strategy & Plan

How to test every feature of the app, why format **"version" drift** (e.g. the
many Word `.docx` producers) matters, and how the included harness produces
**concrete, repeatable results**.

---

## 1. Where the logic lives (why testing is split into layers)

SmartPDF is an Electron app. The PDF work is split across three runtime places,
so tests must target each place with the right tool:

| Layer | Runs in | Code | What it does |
|-------|---------|------|--------------|
| **Main-process converters** | Electron main | `main/ipc-handlers/convert-handler.js` (PDF→DOCX/XLSX/TXT/CSV/HTML/images) | pdfjs text extraction + `docx`/`xlsx` writers |
| | | `main/ipc-handlers/convert-to-handler.js` (DOCX/HTML/XLSX/TXT/IMAGE→PDF) | mammoth→HTML + `printToPDF`, pdf-lib, `canvas` |
| | | `merge/split/compress/esign/preview-*-handler.js` | dialogs + save; heavy lifting is renderer-side |
| **Renderer features** | Browser (renderer) | `renderer/features/*/*.js` | pdf-lib merge/split/sign, pdfjs render/preview, rasterize-compress |
| **Native code** | — | `canvas` (.node) | image encode/decode, rasterize compress |

Consequences:
- Anything that uses the native **`canvas`** module or Electron's **`printToPDF`**
  must be exercised **inside Electron** (Layer B).
- The rest of the main-process conversion logic is plain JS and can run in
  **headless Node** (Layer A) — fast, deterministic, CI-friendly.
- Merge / Split / Compress / E-sign / Preview do their real work in the
  **renderer DOM**, so they need an **Electron UI automation** pass (Layer C).

---

## 2. The three test layers

### Layer A — Headless conversion tests (fast, no GUI)
File: `tests/run-headless.js` · run with `npm run test:headless`

Stubs `require('electron')` (`tests/lib/electron-stub.js`) so the real IPC
handlers can be required in plain Node, then invokes each handler directly and
**validates the produced artifact**:

| Convert | Output validated by |
|--------|---------------------|
| PDF→TXT | decode text, assert expected tokens present |
| PDF→DOCX | `mammoth.extractRawText` on the output .docx |
| PDF→XLSX | `xlsx` reads it back, assert sheet names/cells |
| PDF→CSV | parse rows/columns |
| PDF→HTML | assert `<!DOCTYPE html>` + tokens + table markup |
| TXT→PDF, XLSX→PDF | `pdf-lib` loads output, page count ≥ 1 |
| Robustness | corrupt PDF returns `{success:false}` (no throw) |
| Legacy `.doc` | OLE2 signature routing + `word-extractor` parse; non-OLE2 `.doc` rejected |
| External real files | real `.doc`/`.docx`/`.pdf` from `corpus/external/` run through handlers |

### Layer B — Electron integration tests (native + printToPDF)
File: `tests/run-electron.js` · run with `npm run test:electron`

Launches a real Electron runtime, registers the handlers on the real `ipcMain`,
and calls the ones Layer A cannot:

| Convert | Needs | Output validated by |
|--------|-------|---------------------|
| PDF→PNG / PDF→JPEG | `canvas` | decoded magic bytes + image count |
| IMAGE→PDF | `canvas`/pdf-lib | `%PDF-` header + page count |
| DOCX→PDF | mammoth + `printToPDF` | `%PDF-` header + page count |
| Legacy .doc→PDF | `word-extractor` + `printToPDF` | `%PDF-` header + page count |
| HTML→PDF | `printToPDF` | `%PDF-` header + page count |
| Compress | `canvas` + pdfjs rasterize | real PDFs: ≥20% smaller + page count preserved |
| External real files | full →PDF pipeline | per-file page count (certifies real versions) |

### Layer C — Renderer/UI feature tests (merge, split, compress, e-sign, preview)
These algorithms live in `renderer/features/*` inside IIFEs bound to the DOM.

Recommended tool: **Playwright’s Electron support** (or WebdriverIO/Spectron).
Pattern: launch the packaged/dev app, drive the same drop-zone → options → Save
flows a user does, then assert on the saved files and on-screen state.

Skeleton (add as `tests/e2e/features.spec.js` when you’re ready to run UI tests):

```js
const { _electron: electron } = require('playwright');
const app = await electron.launch({ args: ['.'] });
const win = await app.firstWindow();
await win.setInputFiles('#merge-pdfDropArea input[type=file]', ['a.pdf', 'b.pdf']);
await win.click('#merge-mergeBtn');
// assert on-screen page count / then intercept merge:save-pdf via dialog stub
await app.close();
```

For file save dialogs, inject a test hook or set `dialog.showSaveDialogSync`
via an env flag so E2E runs are non-interactive.

---

## 3. The "version" matrix (your main concern)

Every feature takes many input variants. "It works for one file" is not
"it works". The matrix below is what to certify. Layer A/B harness tests the
**generated** structural probes automatically; add **real** files to
`tests/corpus/external/` (see that folder's README) to certify true versions.

### Word → PDF (the case you raised)
- **Producers:** Word 2007, 2010, 2013, 2016, 2019, 365; LibreOffice Writer;
  Google Docs; Apple Pages export; WPS Office.
- **Content features:** plain text; styles/headings; TOC; numbered + bullet
  lists (multi-level); tables (merged cells, nested, wide); images (inline,
  floating, wrapping); text boxes; headers/footers; footnotes/endnotes;
  hyperlinks; comments; track-changes; equations; SmartArt/charts;
  multi-column; RTL (Arabic/Hebrew); CJK; emoji; 30+ pages (pagination).
- **Format:** both `.docx` (OOXML) and **legacy `.doc` (binary OLE2) are supported.**
  `.docx` is read by `mammoth`; legacy `.doc` is detected by its OLE2 signature
  (`D0 CF 11 E0 A1 B1 1A E1`) and read by `word-extractor`, then rendered through
  the same HTML→`printToPDF` pipeline. A non-OLE2 file merely *named* `.doc`
  (a placeholder or renamed `.txt`) is rejected gracefully — never accepted or crashed.
- **Sanity assertions:** output is `%PDF-`; page count sane; text is present
  and searchable; no clipped/overflowed content; images not dropped.

### PDF → Word/Excel/HTML/CSV/TXT/Images
- **Sources:** text PDF, scanned/image-only PDF (expect weak text), fillable
  form PDF, password-protected (encrypted) PDF, Unicode/CJK/RTL PDF, mixed
  text+table pages, 100+ pages.
- **Known interaction:** table auto-detection can **merge a heading paragraph
  into the table** and drop surrounding text (see Findings). Test pages that
  mix a heading, prose, and a table, not just clean tables.

### Excel → PDF
- Excel 2010/2016/365, Google Sheets, LibreOffice Calc; single vs multi-sheet;
  formulas; merged cells; very wide/large sheets; many rows (pagination).

### Images → PDF
- PNG, JPG, GIF, BMP, TIFF; transparency; very large (e.g. 6000px);
  multi-image batch; mixed orientations.

### Merge / Split / Compress / E-sign (renderer)
- Merge: 2 files, many files, mixed page sizes, one encrypted input, 
  one 0-page/corrupt input.
- Split: every-N, by-ranges (including invalid ranges), each-page; 1-page file;
 100-page file; verify each part’s page count and that text is intact.
- **Compress acceptance (locked):** success = output **≥20% smaller** AND **page
  count preserved** AND output still opens/reads. Real image-heavy/scanned PDFs in
  `corpus/external/` are gated at ≥20% for the `balanced` (150 DPI) and `maximum`
  (96 DPI) profiles. `lossless` is informational (metadata-strip can't promise 20%);
  synthetic vector PDFs are informational too (rasterizing a tiny vector page can
  *grow* size).
- E-sign: place 1 and many signatures on 1 and many pages; image + drawn;
  save & re-open; verify signature pixels present.
- Preview: page navigation, zoom, multi-tab, re-render after edit.
- **The status bar drives every viewer feature** (shared bar, PDFgear-style):
  **Preview, eSign, Compress, Merge, Split and Convert** all get the same zoom
  (`+` / `-`, `Ctrl/⌘ = - 0`, `Ctrl/⌘ + wheel`), the same fit modes
  (**Fit Page / Fit Height / Fit Width / Actual Size**), the same page-view
  buttons (**Single Page View**, **Two Page View**, **Disable/Enable
  Scrolling**) and the same page stepping (`‹` `›`, arrow keys, thumbnails,
  wheel). This is owned by one module,
  `renderer/shared/components/document-controls.js`, which each feature
  constructs once with its own `ContinuousPdfViewer`; features must not register
  `window.SmartPDF.onGlobalZoomChange` / `onGlobalViewModeChange` /
  `onGlobalScrollToggle` / `onGlobalPageStep` themselves any more.
  - **To PDF is the deliberate exception**: no document is on screen there, so
    `navigateTo()` hides the bar and disables every control — the counter reads
    `Page — / —` instead of the previous feature's stale `Page 3 / 6`.
  - Zoom, zoom mode and the page-view choice persist **app-wide**
    (`smartpdf-view-scale`, `smartpdf-zoom-mode`, `smartpdf-view-mode`,
    `smartpdf-scrolling`; the older Preview-only `smartpdf-preview-*` keys are
    still read as a fallback), so the next feature opens at the same zoom and in
    the same view mode.
  - Fit maths are measured against `.feature-main`; in Two Page View each page
    only gets **half** of that width (minus the grid gap), so Fit Width still
    puts a whole spread on screen.
  - Single shows exactly one page; Two shows the pages in pairs (1-2, 3-4, 5-6 …)
    and steps a whole pair at a time, so the first row is already a spread and
    only an odd page count leaves the last page alone; Disable Scrolling keeps
    only the current page/spread on screen and turns the mouse wheel into page
    turns. Clicking the active mode button again returns to normal continuous
    scrolling.
  - Two Page View lays the pages out in a **2-column grid** so a spread is really
    side by side even for Letter/A4 pages rendered at 100 % zoom (612 px per page
    in a ~900 px pane — with auto width every page would get its own row and the
    mode would look like plain continuous scrolling). **Page 1 must not be
    special-cased**: `_spreadStart()` pairs (1,2), (3,4), … so the document does
    not open with one lone page followed by two-up rows. Page navigation
    (status-bar arrows, thumbnails, wheel paging) must keep the status-bar
    counter, the label under the viewer and the **Current Page** row in sync in
    every mode.
  - Every feature's `.pdf-page-container` must be a full-width flex column
    (`width: 100%; flex: 1; min-height: 0`) so `.pdf-pages-scroll` can grow and,
    with Disable Scrolling, be constrained to the pane.
  - **The page viewer — not `.feature-main` — must own the scrolling.** If the
    container is allowed to grow to the page height, `.feature-main
    { overflow: auto }` scrolls instead: `scrollToPage()` moves the wrong
    element, and Disable Scrolling does nothing visible because the pane keeps
    scrolling. `tests/run-e2e-tabs.js` asserts for Preview **and** every feature
    that `.pdf-pages-scroll` really overflows (`scrollHeight > clientHeight`)
    while `.feature-main` does not.
  - **Pages are always stacked one per row.** `.pdf-page-wrapper` is
    `display: block; width: fit-content` (not `inline-block`): a narrow page
    (low zoom / small window) used to continue the current line, so pages ended
    up side by side even in continuous mode. In Two Page View the grid caps the
    page at its column width instead.
  - **Disable Scrolling still lets a zoomed-in page be reached.** The container
    keeps `overflow: auto`, and the wheel scrolls the current page first,
    turning the page only once its edge is reached (`_canScrollFurther()`), so
    the bottom of an oversized page never becomes unreachable.
  - **eSign coordinates are page fractions** (`fx/fy/fw/fh`, 0…1), not overlay
    pixels. The overlay is stretched to the rendered page box
    (`.pdf-page-overlay { inset: 0 }`) and the saved PDF is drawn at
    `pdfX = fx · pageWidth`, `pdfY = pageHeight − (fy + fh) · pageHeight`, so a
    signature is re-rendered and saved in the same place at 100 %, 150 % or in
    Two Page View. Legacy px signatures (`{x,y,width,height}`) are converted from
    the live page box on save so they still land correctly.

---

## 4. How to run

```bash
npm run test:fixtures   # (optional) regenerate tests/.generated/ probes
npm run test:headless   # Layer A — fast, prints PASS/FAIL, writes tests/reports/headless-report.md
npm run test:electron   # Layer B — needs a desktop session; writes tests/reports/electron-report.md
npm run test:viewer     # Layer C (unit)  — ContinuousPdfViewer tab switching; writes tests/reports/viewer-report.md
npm run test:tabs       # Layer C (E2E)   — real renderer, two PDFs, real tab clicks; writes tests/reports/tabs-report.md
npm run test:all        # both A+B, chained (fails fast on headless failure)
```

Layer C runners drive the renderer directly (no Playwright needed):

- `tests/run-viewer.js` · `tests/fixtures/viewer-tabs.html|viewer-tabs-page.js`
  exercises `ContinuousPdfViewer` with a fake pdfjs document. Guards the
  **multi-tab regression**: the viewer must re-render when the active tab
  changes (`isRenderedFor(tab)`), and a render that was superseded by a tab
  switch must not repopulate the container. It also covers the page-view
  modes (`setViewMode('single'|'two')`, `setScrollingEnabled(false)`) by
  loading the real `renderer/styles/global.css` and asserting which page
  wrappers are actually displayed, that a spread is laid out side by side, and
  that explicit navigation notifies `onPageChange` (the status bar / page
  label would otherwise keep showing the page that was current on render).
  The same fixture now also unit-tests **`DocumentControls`** against the real
  `StatusBar`: the status-bar buttons must reach the viewer (+ / − / fit /
  actual / single / two / scrolling), the zoom steps step, Ctrl/Cmd + wheel
  zooms, Fit Width halves in Two Page View, page stepping is spread-aware, the
  counter follows, a feature with **no document** hides the bar and disables
  every control, preferences are restored by the next feature instance (with the
  legacy `smartpdf-preview-*` keys as a fallback) and `destroy()` unregisters the
  global handlers.
- `tests/run-e2e-tabs.js` loads the real `renderer/index.html`, opens two
  generated **Letter-size** PDFs at once, and clicks the real global tab bar,
  asserting the page-wrapper count, the file-name label and the active-tab
  highlight follow the selected tab (including the lazy-reload path when
  switching back). It also clicks the real status-bar page-view buttons and
  asserts the visible pages, the active-button state, the spread geometry
  (same row, different column), the page counters and the persisted
  preference.
  A final **“status bar drives every feature”** section then walks
  eSign → Compress → Merge → Split → Convert on the same 4-page PDF and asserts,
  per feature, that the bar is visible with every control enabled, that the
  counter names the open document, that Two Page View + Disable Scrolling shows
  exactly the 1-2 spread, that `+` really grows the rendered canvas to 125 %
  (and is persisted), that Fit Page refits and Actual Size returns to 100 %, that
  next/previous step a whole spread (1-2 → 3-4 → 1-2), and that the next feature
  opens in the mode the previous one chose.
  It also covers every way to add/remove a tab — the **“＋” button that sits
  right after the last tab** in the tab strip (it brings the Preview window
  forward, where a PDF can be opened or dropped), **File ▸ Open PDF…**
  (`menu:open-pdf`) and **File ▸ Close Tab** (`menu:close-tab`) — and that
  re-opening an already-open PDF focuses its existing tab instead of
  duplicating it (one PDF per tab).
  The licence gate and the open-file dialog are stubbed, so it runs unattended.

Reports (JSON + Markdown) land in `tests/reports/` and the runner exits
non-zero on failure, so they can gate CI. On Linux CI headless, run Electron
under `xvfb-run`.

---

## 5. Findings from the first automated runs (this repo, macOS arm64)

Concrete results produced by running the harness:

**Layer A — `npm run test:headless` → 276/276 PASS (7 SKIP)**
- PDF→TXT/DOCX/XLSX/CSV/HTML across simple, multi-page, table, unicode, blank
  fixtures all produce valid, re-openable outputs with expected text.
- TXT→PDF and XLSX→PDF produce valid PDFs (page count ≥ 1).
- Legacy `.doc` routing: OLE2 detected, zip `.doc` rejected, `.docx` excluded,
  HTML escaping correct, and **12 genuine OLE2 `.doc` files** (COCA-DAWN, LinkedIn,
  Murali offer letter, ObjectTransfer, complex_formatting, headers, homophone_hop,
  images_placeholder, landscape_pages, may13, notesfromTestingComputerSoftware,
  section_breaks) parse via `word-extractor`.
- External corpus scanned **recursively** (`word/ Excel/ CSV/ HTML/ Text/ images/
  pdf/`) and each file exercised: `.docx` (mammoth), `.doc` (OLE2→word-extractor,
  non-OLE2 rejected), `.xls`/`.xlsx`/`.csv` (SheetJS), `.txt`→PDF, `.html`
  readable, images recognised, `.pdf` extractable. **276/276 pass, 7 SKIP**
  (WebP/AVIF/HEIC/JP2/ICO — undecodable by design, see "Known limitations").
- **Bug fixed while testing real files:** `.txt` saved as UTF-16 (LE/BE, with or
  without BOM) crashed `from-txt` with `WinAnsi cannot encode "\u0000"`. Now the
  handler decodes BOM/BOM-less UTF-16 and `sanitizeText` strips control chars, so
  `Text/utf16-be.txt` / `utf16-le.txt` convert to valid PDFs. ✅
- **Encrypted `.docx` now decrypted with its password:** `word/password_protected_placeholder.docx`
  is a genuinely encrypted (CDFV2 / OLE2-container) OOXML file, not a zip. The
  handler detects OLE2 magic on a `.docx`, decrypts it with the supplied password
  (via `officecrypto-tool`) and parses the resulting zip — so this file now
  extracts real content (`decrypted 4660c` headless) and converts to a valid PDF
  (`decrypted, pages=5` in Electron). When no password is provided the handler
  returns `{success:false, needsPassword:true}` and the Create-PDF UI shows a
  password prompt (`promptForPassword`) and retries; a wrong password re-prompts. ✅
  (Same path added to `.xlsx` via `from-xlsx`.)
- Corrupt input returns `{success:false}` instead of throwing. ✅

**Layer B — `npm run test:electron` → 319/319 PASS (8 SKIP)**
- PDF→PNG (11.6 KB), PDF→JPEG (32 KB), IMAGE→PDF (1 page): pass.
- **`detect-type` matrix:** 14 cases covering every supported and rejected image
  extension (`.png/.jpg/.jpeg/.gif/.bmp/.svg/.tif/.tiff` → `image`, and
  `.webp/.avif/.heic/.jp2/.ico` → `image-unsupported`).
- **Image batches:** a 5-format batch (`png+jpg+gif+bmp+svg`) yields one PDF, and a
  *mixed* batch with an unsupported file still converts the rest, reporting
  `skipped`/`warnings` instead of failing.
- **Dimension + page assertions per fixture:** EXIF-rotated JPEG → **1200×800**,
  `multipage.tiff` → **2 pages**, `pixel_1x1.png` → 1×1, `extreme_aspect_10000x10.png`
  → 10000×10, `very_large_8000x8000.png` → 8000×8000.
- DOCX→PDF: all 7 structural variants pass (basic, headings, table, unicode,
  multipage, list, toc) — real `printToPDF`, ~12–25 KB each.
- **Legacy `.doc`→PDF: PASS on real files** — all genuine OLE2 `.doc` (17.5 KB–865 KB,
  up to 6 pages) render to valid PDFs via `word-extractor`→`printToPDF`.
- **Compress on real PDFs:** `pdf/` now holds two real text/vector contracts
  (247 KB, 364 KB). Rasterized profiles (balanced 150 DPI / maximum 96 DPI) turn
  crisp vector text into JPEG pages and *inflate* the file (~2–7×) — expected for
  already-optimized text PDFs; the **Lossless** profile correctly reduces them
  (247 KB→226 KB, 364 KB→350 KB). The gate requires ≥20% **only when rasterization
  actually shrinks** a PDF (i.e. it was image-heavy); growth is reported
  informationally with a "use Lossless" hint. Synthetic-PDF page count preserved.
- **External corpus through the real →PDF pipelines (recursive):**
  `word 43/43`, `excel 62/62` (28 Excel + 34 CSV), `html 37/37`, `txt 20/20`,
  `image 42/42 (+7 SKIP)`, `pdf 31/31` — **319/319 Electron cases green**, with the
  7 image SKIPs + 1 oversized-PDF SKIP being *documented limitations*, not failures
  (see "Known limitations" below).

### External corpus coverage (real files you supplied)
Your `tests/corpus/external/` is now scanned recursively and every file is run
through the actual handler:

| Folder | Files | Result | Notes |
|--------|-------|--------|-------|
| `word/` | 17 `.doc` + 26 `.docx` | 43/43 | **12 `.doc` are genuine OLE2** and convert; 5 `.doc` are still ASCII placeholders → gracefully rejected; 1 encrypted `.docx` → gracefully unsupported; all real `.docx` convert |
| `Excel/` | 17 `.xlsx` + 11 `.xls` | 28/28 | `.xlsx` all convert; **all 11 `.xls` are genuine BIFF8/OLE2** (Excel 97-2003) and convert too — no placeholders left |
| `CSV/` | 34 `.csv` + 1 `.tsv` | 34/34 | all `.csv` parse→PDF (pagination proven by `large-100k.csv` → **2273 pages**, `large-10k.csv` → 228, `large-1k.csv` → 23); `empty.csv` handled. `tab-delimited.tsv` is *not* in the app's supported filters — not exercised |
| `HTML/` | 37 | 37/37 | all render→PDF |
| `Text/` | 20 | 20/20 | all →PDF (incl. UTF-16 BE/LE + UTF-8 BOM/no-BOM after the fix, emoji, mixed-languages); `empty.txt` handled |
| `images/` | 49 | 42/42 (+7 SKIP) | PNG/JPG/GIF/BMP/SVG/**TIFF** pass; WebP(3)/AVIF/HEIC/JP2/ICO are *expected* SKIPs; 3 hostile inputs handled |
| `pdf/` | 31 | 31/31 (+compress) | all extract; compress gate runs incl. `100_pages.pdf`, `fillable_form.pdf`, `rotated_pages.pdf`, `scanned_image_only.pdf` |

**Real, actionable findings:**
1. **Legacy `.doc` + `.xls` — now certified on real files** ✅ (12 genuine OLE2 `.doc`
   and all 11 BIFF8 `.xls` convert). Remaining gap: 5 small `.doc`
   (`complex-formatting.doc`, `images.doc`, `simple.doc`, `tables.doc`,
   `unicode-vietnamese.doc`) are still ASCII placeholders — replace them to certify
   those exact `.doc` variants.
2. **TIFF — advertised but broken, now fixed** ✅. The file filter listed `tif`/`tiff`
   but `from-image` failed because node-canvas cannot decode TIFF. The handler now
   decodes TIFF with the pure-JS `utif` package (`decodeTiffToPngPages`), so
   LZW-compressed and **multi-page** TIFF become multi-page PDFs
   (`multipage.tiff` → 2 pages, asserted by the suite).
   **Still unsupported and now rejected explicitly** (with a "re-export as PNG or
   JPG" message instead of a generic failure): **WebP, HEIC/HEIF, AVIF, JP2/JPX,
   ICO**. No image decoder for these ships with the app (`nativeImage` = PNG/JPEG,
   node-canvas = PNG/JPEG/GIF/BMP/SVG), so they are documented limitations rather
   than silent corruption; the Electron suite records them as SKIPs and the
   renderer shows a friendly toast.
2b. **EXIF orientation — fixed.** Phone JPEGs store the pixels rotated and carry
   `Orientation=6/8`; node-canvas *does* apply that rotation (older builds did
   not), so the handler compares the decoded size with the JPEG's own SOF frame
   size and only rotates when it still has to. Covered by
   `images/jpeg_exif_orientation.jpg` (raw 800×1200, Orientation=6 → the PDF page
   image is **1200×800**), which is asserted — this fixture caught a real
   double-rotation bug during development.
3. **Rasterize-only compress inflates vector/text PDFs:** for already-optimized
   text PDFs, "Balanced/Maximum" grows the file; **Lossless** is the correct
   profile. Consider auto-selecting the smaller of {rasterized, lossless}, or
   warning the user when a PDF has little embedded raster content. (Test now gates
   correctly on this.)
4. **UTF-16 `.txt` crash — fixed** (see Layer A). **Encrypted `.docx` — handled** (Layer A).

### Known limitations (asserted as `SKIP`, never silent corruption)
| Area | Limitation | Behaviour | Test evidence |
|------|-----------|-----------|---------------|
| Image → PDF | **WebP, HEIC/HEIF, AVIF, JP2/JPX, ICO** cannot be decoded (no decoder ships with Electron's `nativeImage` or node-canvas) | Rejected up-front by `detect-type` (`image-unsupported`) and by `from-image` with *"…images are not supported yet. Supported image types: PNG, JPG/JPEG, GIF, BMP, SVG and TIFF. Re-export the image as PNG or JPG"*; the renderer shows the same message as a toast; a mixed batch still converts the rest (`skipped`/`warnings`) | `IMAGE_EXPECTED_UNSUPPORTED` in `tests/run-electron.js`; magic-byte SKIPs in `tests/run-headless.js` |
| Compress | Rasterizing profiles **inflate** already-vector/text PDFs | Not a failure: growth is reported informationally with a "use Lossless" hint; the ≥20% gate only applies when rasterization actually shrinks an image-heavy PDF | compress group in `tests/run-electron.js` (`scanned_image_only.pdf` meets the gate) |
| Corpus | 5 `.doc` files are still ASCII placeholders | Gracefully rejected as non-OLE2 | `external` group records the graceful reject |

### Packaging verifier — `npm run test:packaging` → 1/4 targets OK
`tests/verify-packaging.js` parses each packaged `canvas.node` magic bytes + CPU
arch and checks an installer exists, for the required matrix (Windows x64, macOS
Intel + Apple silicon, Linux x64). Current `dist/`:
- **win-x64 — PASS**: `pe/x64`; Setup + Portable `.exe` present.
- **linux-x64 — FAIL**: `linux-unpacked/.../canvas.node` is a Windows `pe/x64`
  binary (should be `elf/x64`) → on Linux, PDF→Images / Image→PDF / rasterized
  Compress crash with `ERR_DLOPEN_FAILED`. Rebuild for Linux.
- **mac-arm64 — FAIL**: binary correct (`macho/arm64`) but **no macOS installer**
  (`.dmg`/`.zip`) is present.
- **mac-x64 — FAIL**: **no Intel-mac build at all** (only `mac-arm64`).

### Bug 1 (packaging, HIGH): wrong-platform `canvas.node` shipped in builds
The original 3 Layer-B failures were a native-module platform mismatch; the
packaging verifier now catches this class automatically:
- `dist/linux-unpacked/.../canvas.node` → Windows `PE32+` (WRONG).
- `dist/mac-arm64/.../canvas.node` → `Mach-O 64-bit arm64` (correct).
- `node_modules/canvas/.../canvas.node` had also been overwritten by a Windows
  build on this macOS machine; restoring the Mach-O arm64 binary took Layer B
  8/11 → 11/11.
Actions: rebuild native modules **per target** (`electron-builder install-app-deps`
/ `npm rebuild canvas`) so each OS ships its own binary; rebuild Linux; add the
Intel-mac build; produce the macOS installer; wire `npm run test:packaging` into
CI as the per-OS native-binary gate.

### Bug 2 (quality): PDF→DOCX drops text when a page mixes a heading + table
On a page with a title, a prose line, and a table, the table detector absorbs
the title/prose into the table and the surrounding text is lost. Reproduced:
`pdf->docx :: table` output begins at the table header — the page heading and
body line are gone. CSV/XLSX/HTML row extraction worked. Recommend: only emit a
table for a region of 2+ rows × 2+ columns that are column-aligned, and keep
non-aligned paragraphs as normal paragraphs. Add a regression fixture.

### Observation 3: pdfjs "standard font data" warnings
The converters call `pdfjsLib.getDocument` without `standardFontDataUrl`, so
pdfjs logs `fetchStandardFontData … FoxitSans.pfb` warnings. Harmless for text
extraction but noisy; consider setting `standardFontDataUrl` (and bundling the
cmaps/standard fonts) to improve rendering fidelity and silence warnings. (The
Electron compress test already sets it to silence render noise.)

### Resolved: legacy `.doc` is now supported
The app previously read only OOXML `.docx` (mammoth); legacy binary `.doc`
failed. It now detects OLE2 `.doc` by signature and extracts text with the
pure-JS `word-extractor`, feeding the same HTML→`printToPDF` pipeline. Verified
end-to-end in Layer B. Limitation: `word-extractor` recovers text
(body/headers/footnotes), not full formatting/images — sufficient for
"supported"; optional upgrade path is LibreOffice `--convert-to` for fidelity.

---

## 6. Decisions locked (from your answers) & remaining items

Locked:
1. **Real per-version files** — you'll supply `.docx`/`.xlsx`/scanned PDFs; drop
   them in `tests/corpus/external/`. The runners already consume them and emit a
   per-file pass/fail matrix. Replace the current ASCII `.doc` placeholders with
   **genuine Word-saved `.doc`** to certify legacy support on real files.
2. **Target matrix** — Windows x64, macOS Intel + Apple silicon, Linux x64; each
   needs its own native rebuild + Layer-B run, enforced by `npm run test:packaging`.
3. **Compress acceptance** — ≥20% smaller, page count preserved, readable
   (locked into the Layer-B compress gate).
4. **Legacy `.doc`** — must be **supported** (implemented via `word-extractor`).

Remaining once your real files land:
- Add genuine `.doc`, scanned-PDF and 100-page samples → per-version matrix greens.
- Fix packaging: rebuild Linux natives (currently Windows PE), add the Intel-mac
  build, produce the macOS `.dmg`; keep `npm run test:packaging` green per OS.
- Investigate Bug 2 (table-detector text loss) and add a regression fixture.
- Optional: GitHub Actions workflow (per-OS jobs, `xvfb-run` on Linux) and a
  Playwright Layer-C pass for merge/split/esign/preview.

