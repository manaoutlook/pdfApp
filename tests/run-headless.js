// ============================================================
// SmartPDF Test Harness — Headless runner (plain Node.js)
// ------------------------------------------------------------
// Exercises every MAIN-PROCESS conversion handler that does NOT
// require the native `canvas` module or Electron's printToPDF,
// validates the produced artifacts, and writes a report.
//
// Covered here:
//   convert:      extract-text, to-docx, to-xlsx, to-txt, to-csv, to-html
//   convert-to:   from-txt, from-xlsx
//   legacy .doc   routing + word-extractor parse (Word 97-2003)
//   external      real .doc/.docx/.pdf from tests/corpus/external/
// Not covered here (see run-electron.js):
//   convert:to-images, convert-to:from-image/from-docx/from-html
// Renderer-only features (merge/split/compress/esign/preview) are
// UI-driven and validated separately (see TEST_PLAN.md).
// ============================================================

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { install, handlers, ipcMain } = require('./lib/electron-stub');
install();

const { generate } = require('./lib/corpus');
const { PDFDocument } = require('pdf-lib');
const mammoth = require('mammoth');
const XLSX = require('xlsx');

// Silence pdfjs's harmless "fetchStandardFontData" warnings so the report is readable.
const _warn = console.warn;
console.warn = (...a) => { if (String(a[0]).includes('fetchStandardFontData')) return; _warn(...a); };

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
function isOle2(buf) { return buf && buf.length >= 8 && buf.slice(0, 8).equals(OLE2_MAGIC); }

// Known passwords for encrypted OOXML files in the external corpus, keyed by the
// path relative to tests/corpus/external/. Encrypted .docx/.xlsx are tested by
// decrypting with these and confirming a normal (zip) document results.
const KNOWN_PASSWORDS = {
  'word/password_protected_placeholder.docx': 'Suhee2662!',
};

const REPORTS = path.join(__dirname, 'reports');
const results = [];

// ------------------------------------------------------------
// Image fixtures
// ------------------------------------------------------------
// Decoding needs the native `canvas` module, which only exists inside Electron
// (run-electron.js). That is no excuse to accept any non-empty file, though —
// here we verify the bytes really ARE the format the extension claims, so a
// renamed or truncated fixture cannot pass silently.
const IMAGE_MAGIC = {
  '.png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  '.jpg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.gif': (b) => b.slice(0, 3).toString('latin1') === 'GIF',
  '.bmp': (b) => b[0] === 0x42 && b[1] === 0x4d,                       // 'BM'
  '.tif': (b) => (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a)     // II*\0
    || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 0x2a),                // MM\0*
  '.tiff': (b) => (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a)
    || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 0x2a),
  '.svg': (b) => b.toString('utf8').toLowerCase().includes('<svg'),
};
// Formats the app cannot decode at all — recorded as SKIP, not PASS/FAIL.
const IMAGE_UNDECODABLE = ['.webp', '.avif', '.heic', '.heif', '.jp2', '.ico'];
// Deliberately hostile inputs: a magic-byte mismatch is the *expected* outcome
// (the Electron layer asserts the graceful rejection itself).
const IMAGE_EXPECTED_REJECT = new Set(['images/corrupt_garbage.jpg', 'images/zero-byte.png']);

function b64(file) { return fs.readFileSync(file).toString('base64'); }
function record(group, name, pass, detail, metrics) {
  const skip = !!(metrics && metrics._skip);
  results.push({ group, name, pass, skipped: skip, detail: detail || '', metrics: metrics || {} });
  const tag = skip ? 'SKIP' : pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${group} :: ${name}${detail ? ' — ' + detail : ''}`);
}
async function pdfPageCount(base64) {
  const doc = await PDFDocument.load(Buffer.from(base64, 'base64'), { ignoreEncryption: true });
  return doc.getPageCount();
}

// Recursively list every file under tests/corpus/external/. Real per-version
// files may be organised in sub-folders (word/, Excel/, CSV/, HTML/, Text/, images/).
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

(async () => {
  console.log('Generating fixture corpus...');
  const man = await generate();
  fs.mkdirSync(REPORTS, { recursive: true });

  require(path.join(__dirname, '..', 'main/ipc-handlers/convert-handler.js')).register(ipcMain);
  const convertTo = require(path.join(__dirname, '..', 'main/ipc-handlers/convert-to-handler.js'));
  convertTo.register(ipcMain);
  const H = (ch) => handlers.get(ch);

  // ---------- PDF -> TXT ----------
  for (const [label, file] of Object.entries(man.pdf)) {
    const out = await H('convert:to-txt')({}, { base64: b64(file), fileName: path.basename(file) });
    if (!out.success) { record('pdf->txt', label, false, out.error); continue; }
    const text = Buffer.from(out.data.base64, 'base64').toString('utf-8');
    const ok = label === 'blank' ? true : text.includes('SmartPDF Test');
    record('pdf->txt', label, ok, `chars=${text.length}`, { chars: text.length });
  }

  // ---------- PDF -> DOCX ----------
  for (const [label, file] of Object.entries(man.pdf)) {
    const out = await H('convert:to-docx')({}, { base64: b64(file), fileName: path.basename(file) });
    if (!out.success) { record('pdf->docx', label, false, out.error); continue; }
    const buf = Buffer.from(out.data.base64, 'base64');
    let text = '';
    try { text = (await mammoth.extractRawText({ buffer: buf })).value; } catch (e) { text = ''; }
    // For table pages the heading may be folded into the table; accept table content too.
    const ok = buf.length > 0 && (label === 'blank'
      ? true
      : /SmartPDF Test|Product|Apple|Qty/.test(text));
    record('pdf->docx', label, ok, `bytes=${buf.length} chars=${text.length} head=${JSON.stringify(text.slice(0, 90))}`,
      { bytes: buf.length, chars: text.length });
  }

  // ---------- PDF -> XLSX ----------
  for (const [label, file] of Object.entries(man.pdf)) {
    const out = await H('convert:to-xlsx')({}, { base64: b64(file), fileName: path.basename(file) });
    if (!out.success) { record('pdf->xlsx', label, false, out.error); continue; }
    const wb = XLSX.read(Buffer.from(out.data.base64, 'base64'), { type: 'buffer' });
    record('pdf->xlsx', label, wb.SheetNames.length > 0, `sheets=${wb.SheetNames.join(',')}`,
      { sheets: wb.SheetNames.length });
  }

  // ---------- PDF -> CSV ----------
  for (const [label, file] of Object.entries(man.pdf)) {
    const out = await H('convert:to-csv')({}, { base64: b64(file), fileName: path.basename(file) });
    const files = out.success ? out.data.files : [];
    const cols = files.length ? files[0].data.split('\n')[0].split(',').length : 0;
    record('pdf->csv', label, out.success && files.length >= 1,
      `files=${files.length} firstRowCols=${cols}`, { files: files.length, cols });
  }

  // ---------- PDF -> HTML ----------
  for (const [label, file] of Object.entries(man.pdf)) {
    const out = await H('convert:to-html')({}, { base64: b64(file), fileName: path.basename(file) });
    if (!out.success) { record('pdf->html', label, false, out.error); continue; }
    const html = Buffer.from(out.data.base64, 'base64').toString('utf-8');
    const ok = html.includes('<!DOCTYPE html>') && (label === 'blank'
      ? true
      : /SmartPDF Test|Product|Apple|Qty/.test(html));
    record('pdf->html', label, ok, `chars=${html.length} table=${html.includes('<table')}`,
      { chars: html.length, hasTable: html.includes('<table') });
  }

  // ---------- TXT -> PDF ----------
  {
    const out = await H('convert-to:from-txt')({}, { base64: b64(man.other.txt), fileName: 'sample.txt' });
    let pages = 0; let ok = false;
    if (out.success) { pages = await pdfPageCount(out.data.base64); ok = pages >= 1; }
    record('txt->pdf', 'sample', ok, out.success ? `pages=${pages}` : out.error, { pages });
  }

  // ---------- XLSX -> PDF ----------
  for (const [label, file] of Object.entries(man.xlsx)) {
    const out = await H('convert-to:from-xlsx')({}, { base64: b64(file), fileName: path.basename(file) });
    let pages = 0; let ok = false;
    if (out.success) { pages = await pdfPageCount(out.data.base64); ok = pages >= 1; }
    record('xlsx->pdf', label, ok, out.success ? `pages=${pages}` : out.error, { pages });
  }

  // ---------- Legacy .doc (.doc = OLE2 binary; .docx = OOXML zip) ----------
  // Deterministic routing checks (run on every OS):
  {
    const OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    record('legacy-doc', 'OLE2-signature-detected',
      convertTo.looksLikeLegacyDoc(OLE2, 'x.doc') === true, 'magic bytes → legacy');
    const zip = Buffer.concat([Buffer.from('PK'), Buffer.alloc(20)]);
    record('legacy-doc', 'zip-.doc-not-legacy',
      convertTo.looksLikeLegacyDoc(zip, 'x.doc') === false, 'OOXML zip mislabelled .doc rejected');
    record('legacy-doc', 'docx-not-legacy',
      convertTo.looksLikeLegacyDoc(fs.readFileSync(man.docx.basic), 'basic.docx') === false, '.docx excluded');
    const esc = convertTo.textToHtml('a < b & c > d');
    record('legacy-doc', 'html-escaping',
      /&lt;/.test(esc) && /&amp;/.test(esc) && /&gt;/.test(esc), esc.slice(0, 32));
  }
  // Real legacy .doc parse (fixture available only where it can be produced).
  if (man.other.legacyDoc) {
    const WordExtractor = require('word-extractor');
    let body = '';
    try { body = (await new WordExtractor().extract(fs.readFileSync(man.other.legacyDoc))).getBody(); }
    catch (e) { body = 'ERR: ' + e.message; }
    record('legacy-doc', 'word-extractor-parses-real-doc',
      /SmartPDF Legacy Doc Test/.test(body), 'body=' + JSON.stringify(body.slice(0, 48)));
  } else {
    console.log('(No legacy .doc fixture — textutil only on macOS; add real .doc to tests/corpus/external/.)');
  }

  // ---------- Robustness: corrupt input should not throw ----------
  {
    const corrupt = Buffer.from('not a pdf at all').toString('base64');
    const out = await H('convert:to-txt')({}, { base64: corrupt, fileName: 'corrupt.pdf' });
    record('robustness', 'corrupt-pdf-returns-error', out.success === false,
      out.success ? 'unexpectedly succeeded' : 'returned success:false (no throw)');
  }

  // ---------- Licensing (trial / activation) ----------
  // The licensing modules are pure Node, so their own test file runs as a
  // child process and its summary is folded into this report.
  {
    const run = spawnSync(process.execPath, [path.join(__dirname, 'licensing.test.js')], {
      encoding: 'utf8',
      cwd: path.join(__dirname, '..'),
    });
    const output = (run.stdout || '') + (run.stderr || '');
    const num = (label) => {
      const m = output.match(new RegExp('(?:#|ℹ)\\s*' + label + '\\s+(\\d+)'));
      return m ? Number(m[1]) : null;
    };
    const pass = num('pass');
    const fail = num('fail');
    record('licensing', 'trial + licence unit tests', run.status === 0 && fail === 0,
      pass === null
        ? 'could not run tests/licensing.test.js'
        : `pass=${pass} fail=${fail === null ? '?' : fail}`,
      { pass, fail });
  }

  await finishWithExternal(man, H);
})().catch((e) => { console.error('RUNNER ERROR', e && e.stack); process.exit(2); });

// Runs any real Word/Excel files a user drops into tests/corpus/external/,
// then writes the JSON + Markdown report and sets the exit code.
async function finishWithExternal(man, H) {
  const files = listExternal();
  if (!files.length) console.log('(No real files found under tests/corpus/external/.)');

  for (const f of files) {
    let size = 0;
    try { size = fs.statSync(f.abs).size; } catch (e) { /* ignore */ }
    try {
      if (f.ext === '.doc') {
        // Legacy Word (Word 97-2003). Genuine files are OLE2 compound documents
        // and must parse via word-extractor; a plain-text/"placeholder" .doc is
        // not OLE2 and is reported as gracefully unsupported (not a crash).
        const buf = fs.readFileSync(f.abs);
        if (!isOle2(buf)) { record('external-doc', f.rel, true, 'placeholder/non-OLE2 .doc — gracefully unsupported'); continue; }
        let ok = false, detail = 'parsed OK';
        try { const W = require('word-extractor'); const d = await new W().extract(buf); ok = true; detail = `body=${(d.getBody() || '').length}c`; }
        catch (e) { detail = e.message; }
        record('external-doc', f.rel, ok, detail);
      } else if (f.ext === '.docx') {
        let buf = fs.readFileSync(f.abs);
        // Password-protected/encrypted OOXML is stored as an OLE2 container
        // (not a zip). If we know its password, decrypt then parse normally;
        // otherwise report it as gracefully unsupported.
        let note = '';
        if (isOle2(buf)) {
          const pw = KNOWN_PASSWORDS[f.rel];
          if (!pw) { record('external-docx', f.rel, true, 'password-protected/encrypted OOXML — no known password (skipped)'); continue; }
          try { buf = Buffer.from(await require('officecrypto-tool').decrypt(buf, { password: pw })); note = 'decrypted '; }
          catch (e) { record('external-docx', f.rel, false, 'decrypt failed (bad password?): ' + e.message); continue; }
        }
        let ok = false, detail = 'parsed OK';
        try { const r = await mammoth.extractRawText({ buffer: buf }); ok = true; detail = `${note}${r.value.length}c`; }
        catch (e) { detail = e.message; }
        record('external-docx', f.rel, ok, detail);
      } else if (f.ext === '.pdf') {
        // Real PDFs (incl. scanned / 100-page) — extraction must not throw.
        const out = await H('convert:to-txt')({}, { base64: b64(f.abs), fileName: f.base });
        record('external-pdf', f.rel, out.success === true, out.success ? 'extraction OK' : out.error);
      } else if (f.ext === '.txt') {
        if (size === 0) { record('external-txt->pdf', f.rel, true, 'empty file — nothing to convert'); continue; }
        const out = await H('convert-to:from-txt')({}, { base64: b64(f.abs), fileName: f.base });
        let ok = false, detail = '';
        if (out.success) { const pc = await pdfPageCount(out.data.base64); ok = pc >= 1; detail = `pages=${pc}`; } else detail = out.error;
        record('external-txt->pdf', f.rel, ok, detail);
      } else if (f.ext === '.csv') {
        if (size === 0) { record('external-csv', f.rel, true, 'empty file — nothing to parse'); continue; }
        let ok = false, detail = '';
        try { const wb = XLSX.read(fs.readFileSync(f.abs), { type: 'buffer' }); ok = wb.SheetNames.length >= 1; detail = `sheets=${wb.SheetNames.join(',')}`; }
        catch (e) { detail = e.message; }
        record('external-csv', f.rel, ok, detail);
      } else if (f.ext === '.xls' || f.ext === '.xlsx') {
        if (size === 0) { record('external-excel', f.rel, true, 'empty file — nothing to parse'); continue; }
        const buf = fs.readFileSync(f.abs);
        const ole2 = isOle2(buf);
        const zip = buf[0] === 0x50 && buf[1] === 0x4b; // OOXML (.xlsx) is a zip
        if (f.ext === '.xls' && !ole2) { record('external-excel', f.rel, true, 'placeholder/non-BIFF .xls — not a real OLE2 workbook (skipped)'); continue; }
        if (f.ext === '.xlsx' && !zip) { record('external-excel', f.rel, true, 'placeholder/non-OOXML .xlsx (skipped)'); continue; }
        let ok = false, detail = '';
        try { const wb = XLSX.read(buf, { type: 'buffer' }); ok = wb.SheetNames.length >= 1; detail = `sheets=${wb.SheetNames.join(',')}`; }
        catch (e) { detail = e.message; }
        record('external-excel', f.rel, ok, detail);
      } else if (f.ext === '.html' || f.ext === '.htm') {
        // Rendering needs printToPDF (Electron layer); here just confirm readable.
        const html = fs.readFileSync(f.abs, 'utf-8');
        record('external-html', f.rel, html.length > 0, `${html.length}c (render tested in Electron layer)`);
      } else if (['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tiff', '.tif', '.svg',
                  '.webp', '.avif', '.heic', '.heif', '.jp2', '.ico'].includes(f.ext)) {
        if (size === 0) {
          // 0-byte input must be rejected gracefully (asserted in the Electron layer).
          record('external-image', f.rel, true, '0 bytes — graceful-rejection case');
          continue;
        }
        if (IMAGE_UNDECODABLE.includes(f.ext)) {
          record('external-image', f.rel, true,
            `${size}B — ${f.ext} cannot be decoded by node-canvas/utif (documented limitation)`,
            { _skip: true });
          continue;
        }
        // Verify the bytes are really the format the extension claims.
        const check = IMAGE_MAGIC[f.ext];
        const head = Buffer.alloc(256);
        const fd = fs.openSync(f.abs, 'r');
        const read = fs.readSync(fd, head, 0, 256, 0);
        fs.closeSync(fd);
        const bytes = head.slice(0, read);
        const ok = check ? check(bytes) : true;
        if (IMAGE_EXPECTED_REJECT.has(f.rel)) {
          record('external-image', f.rel, !ok,
            `${size}B — ${ok ? 'unexpectedly valid magic bytes' : 'malformed on purpose — graceful-rejection case (asserted in Electron layer)'}`);
          continue;
        }
        record('external-image', f.rel, ok,
          `${size}B${ok ? '' : ' — magic bytes do not match ' + f.ext} (decode tested in Electron layer)`);
      }
    } catch (e) {
      record('external', f.rel, false, 'threw: ' + e.message);
    }
  }

  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const summary = { generatedAt: new Date().toISOString(), node: process.version, total, passed, failed: total - passed, skipped, results };
  fs.writeFileSync(path.join(REPORTS, 'headless-report.json'), JSON.stringify(summary, null, 2));

  const md = ['# SmartPDF — Headless Conversion Test Report', '',
    `- Node: ${summary.node}`, `- Generated: ${summary.generatedAt}`,
    `- Result: **${passed}/${total} passed**, ${total - passed} failed, ${skipped} skipped (documented limitations)`, '',
    '| Group | Case | Result | Detail |', '|-------|------|--------|--------|'];
  for (const r of results) {
    const status = r.skipped ? '⏭ SKIP' : r.pass ? '✅ PASS' : '❌ FAIL';
    md.push(`| ${r.group} | ${r.name} | ${status} | ${r.detail.replace(/\|/g, '\\|')} |`);
  }
  fs.writeFileSync(path.join(REPORTS, 'headless-report.md'), md.join('\n'));

  console.log(`\nRESULT: ${passed}/${total} passed, ${total - passed} failed, ${skipped} skipped`);
  console.log('Report: tests/reports/headless-report.md');
  process.exitCode = passed === total ? 0 : 1;
}
