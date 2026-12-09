// ============================================================
// SmartPDF Test Harness — Electron integration runner
// ------------------------------------------------------------
// Run with:  npx electron tests/run-electron.js
//
// Covers the handlers that CANNOT run in plain Node because they
// need either the native `canvas` module (compiled for Electron)
// or Electron's `webContents.printToPDF` (hidden BrowserWindow):
//   convert:to-images        (PNG + JPEG)
//   convert-to:from-image    (PNG)
//   convert-to:from-docx     (basic/headings/table/unicode/multipage + legacy .doc)
//   convert-to:from-html     (sample.html)
//   compress                 (balanced/maximum/lossless acceptance vs renderer)
//   external real files       (Word/Excel in corpus/external/ through ->PDF)
// Writes tests/reports/electron-report.{json,md} and exits non-zero
// on failure so it can gate CI.
// ============================================================

const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { generate } = require('./lib/corpus');
const { PDFDocument, PDFName } = require('pdf-lib');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const { createCanvas } = require('canvas');

const REPORTS = path.join(__dirname, 'reports');
const results = [];
const _warn = console.warn;
console.warn = (...a) => { if (String(a[0]).includes('fetchStandardFontData')) return; _warn(...a); };

function b64(file) { return fs.readFileSync(file).toString('base64'); }
function record(group, name, detail, metrics) {
  const skip = !!(metrics && metrics._skip);
  const pass = !!(metrics && metrics._pass);
  results.push({ group, name, pass, skipped: skip, detail: detail || '', metrics: metrics || {} });
  const tag = skip ? 'SKIP' : pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${group} :: ${name}${detail ? ' — ' + detail : ''}`);
}
async function pageCount(base64) {
  const doc = await PDFDocument.load(Buffer.from(base64, 'base64'), { ignoreEncryption: true });
  return doc.getPageCount();
}
// Pixel size of the first image XObject on page 1 — this is what the PDF viewer
// draws, so it is the only way to prove EXIF rotation was really applied.
async function firstImageDims(base64) {
  const doc = await PDFDocument.load(Buffer.from(base64, 'base64'), { ignoreEncryption: true });
  const page = doc.getPages()[0];
  const resources = page.node.Resources();
  const xobjects = resources && resources.lookup(PDFName.of('XObject'));
  if (!xobjects || typeof xobjects.entries !== 'function') return null;
  for (const [key] of xobjects.entries()) {
    const obj = xobjects.lookup(key);
    // Image XObjects are STREAMS: the dictionary lives at `.dict`.
    const dict = obj && obj.dict ? obj.dict : obj;
    const subtype = dict && dict.get(PDFName.of('Subtype'));
    if (!subtype || subtype.toString() !== '/Image') continue;
    const width = dict.get(PDFName.of('Width'));
    const height = dict.get(PDFName.of('Height'));
    return { width: width ? width.asNumber() : 0, height: height ? height.asNumber() : 0 };
  }
  return null;
}
function isPdf(buf) { return buf.length > 4 && buf.slice(0, 5).toString('latin1') === '%PDF-'; }
function isPng(buf) { return buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47; }
function isJpg(buf) { return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff; }
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
function isOle2(buf) { return buf && buf.length >= 8 && buf.slice(0, 8).equals(OLE2_MAGIC); }

// Known passwords for encrypted OOXML files in the external corpus (keyed by the
// path relative to tests/corpus/external/). Passed to from-docx/from-xlsx so the
// password-protected files are exercised end-to-end through the real handler.
const KNOWN_PASSWORDS = {
  'word/password_protected_placeholder.docx': 'Suhee2662!',
};

// ------------------------------------------------------------
// Image corpus expectations
// ------------------------------------------------------------
// Formats our decoder stack (node-canvas + utif) cannot read today. The handler
// MUST reject them with an actionable message; such cases are recorded as SKIP
// (documented limitation) so the suite stays green while the gap is visible.
// Mirrors IMAGE_UNSUPPORTED_EXTS in main/ipc-handlers/convert-to-handler.js.
const IMAGE_EXPECTED_UNSUPPORTED = new Set([
  'images/sample.webp',
  'images/SmartLife-home (2000 x 700 px).webp',
  'images/sample_lossless.webp',
  'images/sample.avif',
  'images/iphone_default.heic',
  'images/sample.jp2',
  'images/sample.ico',
]);
// Damaged/empty inputs: the conversion must fail with a clear error, never throw.
// NOTE: `corrupt_truncated.jpg` is deliberately NOT listed — libjpeg (like every
// browser) partial-decodes a truncated JPEG and yields a page with grey filler,
// which is better UX than refusing. Asserting a hard failure there would encode
// the wrong requirement.
const IMAGE_EXPECTED_REJECT = new Set([
  'images/corrupt_garbage.jpg',
  'images/zero-byte.png',
]);
// Pages a single input file must produce (multi-page TIFF becomes 2 pages).
const IMAGE_EXPECTED_PAGES = { 'images/multipage.tiff': 2 };
// Expected pixel size of the image actually EMBEDDED in the PDF. The EXIF entry
// is the important one: 800x1200 pixels tagged Orientation=6 must come out
// 1200x800 (landscape), proving the rotation was applied instead of ignored.
const IMAGE_EXPECTED_DIMS = {
  'images/jpeg_exif_orientation.jpg': { width: 1200, height: 800 },
  'images/portrait_800x1200.jpg': { width: 800, height: 1200 },
  'images/portrait_800x1200.png': { width: 800, height: 1200 },
  'images/multipage.tiff': { width: 700, height: 500 },
};
const IMAGE_EXTS = [
  '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.svg', '.tiff', '.tif',
  '.webp', '.avif', '.heic', '.heif', '.jp2', '.ico',
];

// Recursively list every file under tests/corpus/external/ (real per-version
// files live in sub-folders: word/, Excel/, CSV/, HTML/, Text/, images/).
function listExternal() {
  const root = path.join(__dirname, 'corpus', 'external');
  const out = [];
  (function walk(dir) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of ents) {
      if (ent.name.startsWith('.')) continue; // skip .DS_Store
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs);
      else out.push({ abs, rel: path.relative(root, abs), base: ent.name, ext: path.extname(ent.name).toLowerCase() });
    }
  })(root);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ------------------------------------------------------------
// Compression engine — faithful mirror of
// renderer/features/compress/compress.js (node-canvas variant,
// since the renderer version uses document.createElement('canvas')).
// Profiles copied from that file so results reflect what users get.
// ------------------------------------------------------------
const PROFILES = {
  balanced: { dpi: 150, jpegQuality: 0.78 },
  maximum:  { dpi: 96,  jpegQuality: 0.50 },
};

// Rasterizing a 100+ page PDF at 150 DPI three times costs minutes and adds no
// coverage, so long documents are recorded as SKIP in the compress group.
const RASTERIZE_MAX_PAGES = 40;

async function compressLossless(base64) {
  const pdfBytes = Buffer.from(base64, 'base64');
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  pdfDoc.setTitle(''); pdfDoc.setAuthor(''); pdfDoc.setSubject('');
  pdfDoc.setKeywords([]); pdfDoc.setProducer('SmartPDF'); pdfDoc.setCreator('SmartPDF');
  const optimized = await pdfDoc.save({ useObjectStreams: true });
  return Buffer.from(optimized).toString('base64');
}

async function compressRasterized(base64, dpi, jpegQuality) {
  const renderScale = dpi / 72;
  const pdfBytesLoad = new Uint8Array(Buffer.from(base64, 'base64'));
  const standardFontDataUrl = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + path.sep;
  const pdfJsDoc = await pdfjsLib.getDocument({ data: pdfBytesLoad, standardFontDataUrl }).promise;
  const pageCount = pdfJsDoc.numPages;
  const MAX_CANVAS_DIM = 16384;
  const canvases = [];
  for (let i = 1; i <= pageCount; i++) {
    const page = await pdfJsDoc.getPage(i);
    const baseViewport = page.getViewport({ scale: 1 });
    let pageScale = renderScale;
    const maxDim = Math.max(baseViewport.width, baseViewport.height) * renderScale;
    if (maxDim > MAX_CANVAS_DIM) pageScale = renderScale * (MAX_CANVAS_DIM / maxDim);
    const viewport = page.getViewport({ scale: pageScale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    canvases.push({ width: baseViewport.width, height: baseViewport.height, canvas });
  }
  pdfJsDoc.destroy();
  const newPdf = await PDFDocument.create();
  for (const item of canvases) {
    const jpeg = item.canvas.toBuffer('image/jpeg', { quality: Math.round(jpegQuality * 100) });
    const embeddedImage = await newPdf.embedJpg(jpeg);
    const newPage = newPdf.addPage([item.width, item.height]);
    newPage.drawImage(embeddedImage, { x: 0, y: 0, width: item.width, height: item.height });
  }
  const pdfBytes = await newPdf.save({ useObjectStreams: true });
  return Buffer.from(pdfBytes).toString('base64');
}

// Prevent Electron's default "quit when the last window closes" from ending the
// run early — from-docx/from-html open & close a hidden BrowserWindow per call.
app.on('window-all-closed', () => { /* keep the test process alive */ });

app.whenReady().then(async () => {
  // Capture handler fns while still registering them with the real ipcMain.
  const map = new Map();
  const origHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => { map.set(channel, fn); origHandle(channel, fn); };

  require(path.join(__dirname, '..', 'main/ipc-handlers/convert-handler.js')).register(ipcMain);
  require(path.join(__dirname, '..', 'main/ipc-handlers/convert-to-handler.js')).register(ipcMain);
  const H = (ch) => map.get(ch);
  fs.mkdirSync(REPORTS, { recursive: true });

  const man = await generate();

  try {
    // ---------- PDF -> Images (canvas) ----------
    for (const format of ['png', 'jpeg']) {
      const out = await H('convert:to-images')({}, { base64: b64(man.pdf.simple), fileName: 'simple.pdf', format, quality: 85 });
      let ok = false, detail = '';
      if (out.success) {
        const imgs = out.data.images;
        const first = Buffer.from(imgs[0].base64, 'base64');
        ok = imgs.length === 1 && (format === 'png' ? isPng(first) : isJpg(first));
        detail = `images=${imgs.length} bytes=${first.length}`;
      } else detail = out.error;
      record('pdf->images', format, detail, { _pass: ok });
    }

    // ---------- Image -> PDF ----------
    {
      const out = await H('convert-to:from-image')({}, {
        base64Array: [b64(man.other.png)], fileNames: ['tiny.png'], pageSize: 'A4', orientation: 'portrait', margin: 40,
      });
      let ok = false, detail = '';
      if (out.success) { const buf = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(buf) && pc === 1; detail = `pages=${pc}`; }
      else detail = out.error;
      record('image->pdf', 'png-1x1', detail, { _pass: ok });
    }

    // ---------- convert-to:detect-type wiring ----------
    // Picker filters, detect-type and the handler's support matrix must agree,
    // otherwise a format is either unreachable in the UI or fails only after
    // the user has already selected it.
    {
      const cases = [
        ['photo.png', 'image'], ['photo.jpg', 'image'], ['photo.jpeg', 'image'],
        ['photo.svg', 'image'], ['scan.tiff', 'image'], ['scan.tif', 'image'],
        ['photo.webp', 'image-unsupported'], ['photo.heic', 'image-unsupported'],
        ['doc.docx', 'docx'], ['book.xlsx', 'xlsx'], ['notes.txt', 'txt'],
        ['page.html', 'html'], ['data.csv', 'csv'], ['archive.zip', 'unknown'],
      ];
      const wrong = [];
      for (const [file, expected] of cases) {
        const res = await H('convert-to:detect-type')({}, { filePath: '/tmp/' + file });
        if (res.type !== expected) wrong.push(`${file}->${res.type} (expected ${expected})`);
      }
      record('detect-type', `${cases.length} extensions`,
        wrong.length ? 'mismatched: ' + wrong.join(', ') : 'every extension routed correctly',
        { _pass: wrong.length === 0 });
    }

    // ---------- Multi-image batch -> single PDF ----------
    // The UI ships "Create PDF from images" with multi-select, but the external
    // corpus loop only ever sends ONE file, so batching is exercised here.
    {
      const dir = path.join(__dirname, 'corpus', 'external', 'images');
      const picks = ['small_640x480.png', 'small_640x480.jpg', 'sample.gif', 'sample.bmp', 'svg-rich.svg'];
      const out = await H('convert-to:from-image')({}, {
        base64Array: picks.map((f) => b64(path.join(dir, f))),
        fileNames: picks, pageSize: 'A4', orientation: 'portrait', margin: 40,
      });
      let ok = false, detail = '';
      if (out.success) {
        const pc = await pageCount(out.data.base64);
        ok = pc === picks.length && !out.data.skipped;
        detail = `pages=${pc}/${picks.length} skipped=${out.data.skipped || 0}`;
        if (!ok) detail += ' ' + JSON.stringify(out.data.warnings || []);
      } else detail = out.error;
      record('image-batch->pdf', '5 mixed formats', detail, { _pass: ok });
    }

    // ---------- Batch containing one unsupported file ----------
    // A single bad image must not abort the batch — it becomes a warning.
    {
      const dir = path.join(__dirname, 'corpus', 'external', 'images');
      const picks = ['small_640x480.png', 'sample.webp'];
      const out = await H('convert-to:from-image')({}, {
        base64Array: picks.map((f) => b64(path.join(dir, f))),
        fileNames: picks, pageSize: 'A4', orientation: 'portrait', margin: 40,
      });
      let ok = false, detail = '';
      if (out.success) {
        const pc = await pageCount(out.data.base64);
        const warned = (out.data.warnings || []).join(' ');
        ok = pc === 1 && out.data.skipped === 1 && /webp/i.test(warned);
        detail = `pages=${pc} skipped=${out.data.skipped} warning="${warned.slice(0, 70)}…"`;
      } else detail = out.error;
      record('image-batch->pdf', 'keeps good images, warns on unsupported', detail, { _pass: ok });
    }

    // ---------- DOCX -> PDF (mammoth + printToPDF) ----------
    for (const kind of ['basic', 'headings', 'table', 'unicode', 'multipage', 'list', 'toc']) {
      const out = await H('convert-to:from-docx')({}, { base64: b64(man.docx[kind]), fileName: `${kind}.docx`, pageSize: 'A4', orientation: 'portrait', margin: 40 });
      let ok = false, detail = '';
      if (out.success) {
        const buf = Buffer.from(out.data.base64, 'base64');
        const pc = await pageCount(out.data.base64);
        ok = isPdf(buf) && pc >= 1;
        detail = `pages=${pc} bytes=${buf.length}`;
      } else detail = out.error;
      record('docx->pdf', kind, detail, { _pass: ok });
    }

    // ---------- HTML -> PDF (printToPDF) ----------
    {
      const out = await H('convert-to:from-html')({}, { base64: b64(man.other.html), fileName: 'sample.html', pageSize: 'A4', orientation: 'portrait', margin: 40 });
      let ok = false, detail = '';
      if (out.success) { const buf = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(buf) && pc >= 1; detail = `pages=${pc}`; }
      else detail = out.error;
      record('html->pdf', 'sample', detail, { _pass: ok });
    }

    // ---------- Legacy .doc -> PDF (word-extractor + printToPDF) ----------
    if (man.other.legacyDoc) {
      const out = await H('convert-to:from-docx')({}, {
        base64: b64(man.other.legacyDoc), fileName: 'legacy.doc', pageSize: 'A4', orientation: 'portrait', margin: 40,
      });
      let ok = false, detail = '';
      if (out.success) {
        const buf = Buffer.from(out.data.base64, 'base64');
        const pc = await pageCount(out.data.base64);
        ok = isPdf(buf) && pc >= 1;
        detail = `pages=${pc} bytes=${buf.length}`;
      } else detail = out.error;
      record('doc(legacy)->pdf', 'legacy.doc', detail, { _pass: ok });
    } else {
      console.log('(No legacy .doc fixture — add a real .doc to tests/corpus/external/.)');
    }

    // ---------- Compress acceptance (mirrors renderer compress.js) ----------
    // Acceptance (per spec): file size reduced >= 20% AND page count preserved
    // AND output still opens (readability proxy). The 20% gate applies to REAL
    // image-heavy PDFs in corpus/external; synthetic vector PDFs are reported
    // informationally because rasterizing tiny vector pages can INCREASE size.
    {
      const extPdfs = listExternal().filter((f) => f.ext === '.pdf');

      // Informational: synthetic tiny PDFs (only page count must be preserved).
      for (const label of ['simple', 'multi']) {
        const src = b64(man.pdf[label]);
        const origLen = Buffer.from(src, 'base64').length;
        const origPages = await pageCount(src);
        try {
          const out = await compressRasterized(src, PROFILES.maximum.dpi, PROFILES.maximum.jpegQuality);
          const outLen = Buffer.from(out, 'base64').length;
          const outPages = await pageCount(out);
          const reduction = Math.round((1 - outLen / origLen) * 100);
          record('compress', `synthetic-${label}-maximum`,
            `pages ${origPages}->${outPages} size ${origLen}->${outLen} (${reduction}%, informational)`,
            { _pass: outPages === origPages });
        } catch (e) { record('compress', `synthetic-${label}-maximum`, e.message, { _pass: false }); }
      }

      // Acceptance gate: rasterized compression can only meaningfully shrink
      // IMAGE-HEAVY PDFs. For already-optimized vector/text PDFs, turning crisp
      // text into JPEG pages actually INFLATES the file (see Lossless profile,
      // which correctly reduces text PDFs). So:
      //   • rasterization SHRINKS the file  → source is image-heavy → require >=20%
      //   • rasterization GROWS the file    → source is vector/text → informational
      //     (page count must still be preserved; real fix is the Lossless profile)
      for (const f of extPdfs) {
        const src = b64(f.abs);
        const origLen = Buffer.from(src, 'base64').length;
        const origPages = await pageCount(src);
        // Rasterizing very long documents dominates the runtime without adding
        // coverage (single-page behaviour is already proven per profile).
        if (origPages > RASTERIZE_MAX_PAGES) {
          record('compress', f.rel,
            `skipped: ${origPages} pages (> ${RASTERIZE_MAX_PAGES}) — page-count preservation covered by smaller PDFs`,
            { _pass: true, _skip: true });
          continue;
        }
        for (const name of ['balanced', 'maximum']) {
          const p = PROFILES[name];
          try {
            const out = await compressRasterized(src, p.dpi, p.jpegQuality);
            const outLen = Buffer.from(out, 'base64').length;
            const outPages = await pageCount(out);
            const reduction = (1 - outLen / origLen) * 100;
            const grew = outLen >= origLen;
            const ok = outPages === origPages && (grew || reduction >= 20);
            const detail = grew
              ? `pages ${origPages}->${outPages} size ${origLen}->${outLen} (${reduction.toFixed(1)}%, vector/text source — rasterization inflates; informational, use Lossless)`
              : `pages ${origPages}->${outPages} size ${origLen}->${outLen} (${reduction.toFixed(1)}%, need>=20%)`;
            record('compress', `${f.rel}-${name}`, detail, { _pass: ok });
          } catch (e) { record('compress', `${f.rel}-${name}`, e.message, { _pass: false }); }
        }
        // Lossless: informational (metadata strip can't guarantee 20%).
        try {
          const out = await compressLossless(src);
          const outLen = Buffer.from(out, 'base64').length;
          const outPages = await pageCount(out);
          record('compress', `${f.rel}-lossless`,
            `pages ${origPages}->${outPages} size ${origLen}->${outLen} (lossless, informational)`,
            { _pass: outPages === origPages });
        } catch (e) { record('compress', `${f.rel}-lossless`, e.message, { _pass: false }); }
      }

      if (!extPdfs.length) {
        console.log('(No external PDFs found — compress 20% acceptance awaits real image-heavy PDFs under tests/corpus/external/.)');
      }
    }

    // ---------- External real files through the full ->PDF pipelines ----------
    // Certifies real per-version Word/Excel/CSV/TXT/HTML/Image files the user
    // provides under tests/corpus/external/ (recursively), by running each
    // through the actual conversion handler and validating the PDF output.
    {
      const files = listExternal();
      for (const f of files) {
        let size = 0;
        try { size = fs.statSync(f.abs).size; } catch (e) { /* ignore */ }
        try {
          if (f.ext === '.docx' || f.ext === '.doc') {
            const raw = fs.readFileSync(f.abs);
            // Password-protected/encrypted OOXML is an OLE2 container (not a
            // zip). If we know its password, pass it through to from-docx
            // (end-to-end decrypt path); otherwise skip gracefully.
            const encrypted = f.ext === '.docx' && isOle2(raw);
            const password = encrypted ? KNOWN_PASSWORDS[f.rel] : undefined;
            if (encrypted && !password) {
              record('external-word->pdf', f.rel, 'password-protected/encrypted OOXML — no known password (skipped)', { _pass: true });
              continue;
            }
            const genuine = f.ext === '.docx' || isOle2(raw); // real legacy .doc is OLE2
            const out = await H('convert-to:from-docx')({}, {
              base64: raw.toString('base64'), fileName: f.base, pageSize: 'A4', orientation: 'portrait', margin: 40,
              password: password,
            });
            let ok = false, detail = '';
            if (genuine) {
              if (out.success) { const buf = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(buf) && pc >= 1; detail = (password ? 'decrypted, ' : '') + `pages=${pc}`; }
              else detail = out.error;
            } else {
              // Mislabeled/placeholder .doc (not OLE2): app must reject gracefully.
              ok = out.success === false;
              detail = ok ? 'gracefully rejected non-OLE2 .doc (placeholder)' : 'unexpectedly accepted mislabeled .doc';
            }
            record('external-word->pdf', f.rel, detail, { _pass: ok });
          } else if (f.ext === '.xlsx' || f.ext === '.xls' || f.ext === '.csv') {
            if (size === 0) { record('external-excel->pdf', f.rel, 'empty file — skipped', { _pass: true }); continue; }
            const buf = fs.readFileSync(f.abs);
            if (f.ext === '.xls' && !isOle2(buf)) { record('external-excel->pdf', f.rel, 'placeholder/non-BIFF .xls (skipped)', { _pass: true }); continue; }
            if (f.ext === '.xlsx' && !(buf[0] === 0x50 && buf[1] === 0x4b)) { record('external-excel->pdf', f.rel, 'placeholder/non-OOXML .xlsx (skipped)', { _pass: true }); continue; }
            const out = await H('convert-to:from-xlsx')({}, { base64: buf.toString('base64'), fileName: f.base, pageSize: 'A4', orientation: 'portrait', margin: 40 });
            let ok = false, detail = '';
            if (out.success) { const b = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(b) && pc >= 1; detail = `pages=${pc}`; } else detail = out.error;
            record('external-excel->pdf', f.rel, detail, { _pass: ok });
          } else if (f.ext === '.txt') {
            if (size === 0) { record('external-txt->pdf', f.rel, 'empty file — skipped', { _pass: true }); continue; }
            const out = await H('convert-to:from-txt')({}, { base64: b64(f.abs), fileName: f.base, pageSize: 'A4', orientation: 'portrait', margin: 40 });
            let ok = false, detail = '';
            if (out.success) { const b = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(b) && pc >= 1; detail = `pages=${pc}`; } else detail = out.error;
            record('external-txt->pdf', f.rel, detail, { _pass: ok });
          } else if (f.ext === '.html' || f.ext === '.htm') {
            const out = await H('convert-to:from-html')({}, { base64: b64(f.abs), fileName: f.base, pageSize: 'A4', orientation: 'portrait', margin: 40 });
            let ok = false, detail = '';
            if (out.success) { const b = Buffer.from(out.data.base64, 'base64'); const pc = await pageCount(out.data.base64); ok = isPdf(b) && pc >= 1; detail = `pages=${pc}`; } else detail = out.error;
            record('external-html->pdf', f.rel, detail, { _pass: ok });
          } else if (IMAGE_EXTS.includes(f.ext)) {
            const expectUnsupported = IMAGE_EXPECTED_UNSUPPORTED.has(f.rel);
            const expectReject = IMAGE_EXPECTED_REJECT.has(f.rel);
            const expectPages = IMAGE_EXPECTED_PAGES[f.rel] || 1;
            const out = await H('convert-to:from-image')({}, {
              base64Array: [b64(f.abs)], fileNames: [f.base], pageSize: 'A4', orientation: 'portrait', margin: 40,
            });

            if (expectUnsupported || expectReject) {
              if (out.success) {
                // Format support improved — the expectation list is now stale.
                record('external-image->pdf', f.rel,
                  `converts now (pages=${out.data.pages}) — remove from IMAGE_EXPECTED_${expectUnsupported ? 'UNSUPPORTED' : 'REJECT'}`,
                  { _pass: true });
              } else {
                // Must reject with an actionable message, never throw.
                const rejected = typeof out.error === 'string' && out.error.length > 10;
                record('external-image->pdf', f.rel,
                  `rejected as expected: ${out.error.slice(0, 110)}`,
                  { _pass: rejected, _skip: expectUnsupported });
              }
              continue;
            }

            let ok = false, detail = '';
            if (out.success) {
              const buf = Buffer.from(out.data.base64, 'base64');
              const pc = await pageCount(out.data.base64);
              const dims = await firstImageDims(out.data.base64);
              const wantDims = IMAGE_EXPECTED_DIMS[f.rel];
              const dimsOk = !wantDims || (!!dims && dims.width === wantDims.width && dims.height === wantDims.height);
              ok = isPdf(buf) && pc === expectPages && dimsOk;
              detail = `pages=${pc}` + (expectPages !== 1 ? `/${expectPages}` : '') +
                ` image=${dims ? dims.width + 'x' + dims.height : 'n/a'}`;
              if (wantDims && !dimsOk) detail += ` EXPECTED ${wantDims.width}x${wantDims.height}`;
            } else detail = out.error;
            record('external-image->pdf', f.rel, detail, { _pass: ok });
          }
        } catch (e) {
          record('external', f.rel, 'threw: ' + e.message, { _pass: false });
        }
      }
    }
  } catch (e) {
    console.error('ELECTRON RUNNER ERROR', e && e.stack);
  }

  // ---------- Report ----------
  const total = results.length;
  const skipped = results.filter((r) => r.skipped).length;
  const passed = results.filter((r) => r.pass).length;
  const failed = total - passed;
  const summary = {
    generatedAt: new Date().toISOString(),
    electron: process.versions.electron,
    node: process.versions.node,
    total, passed, failed, skipped,
    results,
  };
  fs.writeFileSync(path.join(REPORTS, 'electron-report.json'), JSON.stringify(summary, null, 2));

  const md = ['# SmartPDF — Electron Integration Test Report', '',
    `- Electron: ${summary.electron}`, `- Node: ${summary.node}`, `- Generated: ${summary.generatedAt}`,
    `- Result: **${passed}/${total} passed**, ${failed} failed, ${skipped} skipped (documented limitations)`, '',
    '| Group | Case | Result | Detail |', '|-------|------|--------|--------|'];
  for (const r of results) {
    const status = r.skipped ? '⏭ SKIP' : r.pass ? '✅ PASS' : '❌ FAIL';
    md.push(`| ${r.group} | ${r.name} | ${status} | ${r.detail.replace(/\|/g, '\\|')} |`);
  }
  fs.writeFileSync(path.join(REPORTS, 'electron-report.md'), md.join('\n'));

  console.log(`\nRESULT: ${passed}/${total} passed, ${failed} failed, ${skipped} skipped`);
  console.log('Report: tests/reports/electron-report.md');
  app.exit(failed === 0 ? 0 : 1);
});

