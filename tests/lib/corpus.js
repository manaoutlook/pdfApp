// ============================================================
// SmartPDF Test Harness — Fixture Corpus Generator
// ------------------------------------------------------------
// Generates input documents that exercise format/structural
// variance each converter must survive:
//   * PDFs  : text, multi-page, table-shaped, unicode, blank
//   * DOCX  : basic, headings, table, lists, TOC-like, unicode,
//             multi-page  (representative OOXML structures)
//   * XLSX  : single + multi sheet
//   * TXT / HTML / CSV / PNG
//
// NOTE ON "WORD VERSIONS":
//   Every .docx is OOXML, but real files differ by producer
//   (Word 2007/2010/2013/2016/2019/365, LibreOffice, Google Docs,
//   Pages export) in namespaces, style tables, smart tags, rsid
//   runs, AlternateContent, etc. Files below are STRUCTURAL probes.
//   For true version drift, drop real files per version into
//   tests/corpus/external/ — run-headless.js runs them identically.
// ============================================================

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const docx = require('docx');
const XLSX = require('xlsx');

const OUT_DIR = path.join(__dirname, '..', '.generated');

// A valid 1x1 PNG used across tests.
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }

async function makePdf(name, { pages = 1, table = false, unicode = false, blank = false }) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < pages; p++) {
    const page = doc.addPage([595.28, 841.89]); // A4
    if (blank) continue;
    let y = 800;
    page.drawText(`SmartPDF Test - Page ${p + 1}`, { x: 50, y, size: 18, font, color: rgb(0, 0, 0) });
    y -= 40;
    const body = unicode
      ? 'Resume - quotes, cafe, naive, 24 EUR - 50 EUR'
      : 'The quick brown fox jumps over the lazy dog.';
    page.drawText(body, { x: 50, y, size: 12, font, color: rgb(0, 0, 0) });
    y -= 30;
    if (table) {
      const rows = [
        ['Product', 'Qty', 'Price'],
        ['Apple', '10', '1.50'],
        ['Banana', '5', '0.75'],
        ['Cherry', '20', '3.20'],
      ];
      const colX = [50, 250, 400];
      let ry = y;
      for (const row of rows) {
        row.forEach((cell, ci) => {
          page.drawText(cell, { x: colX[ci], y: ry, size: 11, font, color: rgb(0, 0, 0) });
        });
        ry -= 20;
      }
    }
  }
  const bytes = await doc.save();
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, bytes);
  return file;
}

async function makeDocx(name, kind) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } = docx;
  let children = [];

  if (kind === 'basic') {
    children = [
      new Paragraph({ children: [new TextRun('SmartPDF DOCX basic file')] }),
      new Paragraph({ children: [new TextRun('Second paragraph of plain text.')] }),
    ];
  } else if (kind === 'headings') {
    children = [
      new Paragraph({ text: 'Document Title', heading: HeadingLevel.TITLE }),
      new Paragraph({ text: 'Section One', heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun('Body under section one.')] }),
      new Paragraph({ text: 'Subsection A', heading: HeadingLevel.HEADING_2 }),
      new Paragraph({ children: [new TextRun('Body under subsection A.')] }),
      new Paragraph({ text: 'Sub-subsection', heading: HeadingLevel.HEADING_3 }),
      new Paragraph({ children: [new TextRun('Deep body text.')] }),
    ];
  } else if (kind === 'table') {
    const row = (cells, header) => new TableRow({
      children: cells.map((c) => new TableCell({
        children: [new Paragraph({ children: [new TextRun({ text: c, bold: !!header })] })],
      })),
    });
    children = [
      new Paragraph({ children: [new TextRun('Invoice Table')] }),
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          row(['Item', 'Qty', 'Total'], true),
          row(['Widget', '3', '9.00'], false),
          row(['Gadget', '1', '15.00'], false),
        ],
      }),
    ];
  } else if (kind === 'list') {
    children = [
      new Paragraph({ children: [new TextRun('Shopping list:')] }),
      new Paragraph({ text: 'Milk', bullet: { level: 0 } }),
      new Paragraph({ text: 'Eggs', bullet: { level: 0 } }),
      new Paragraph({ text: 'Bread', bullet: { level: 0 } }),
    ];
  } else if (kind === 'unicode') {
    children = [
      new Paragraph({ children: [new TextRun('Unicode & special chars')] }),
      new Paragraph({ children: [new TextRun('Resume cafe naive - smart quotes & <tags> 24 EUR')] }),
      new Paragraph({ children: [new TextRun('Math: 5 != 3, a <= b, x -> y')] }),
    ];
  } else if (kind === 'multipage') {
    for (let i = 1; i <= 5; i++) {
      children.push(new Paragraph({ text: `Heading ${i}`, heading: HeadingLevel.HEADING_1 }));
      children.push(new Paragraph({ children: [new TextRun(`Content block number ${i}. `.repeat(10))] }));
    }
  } else if (kind === 'toc') {
    children = [
      new Paragraph({ text: 'Contents', heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun('Chapter 1 Introduction .... 1')] }),
      new Paragraph({ children: [new TextRun('Chapter 2 Methods .... 5')] }),
      new Paragraph({ children: [new TextRun('Chapter 3 Results .... 12')] }),
    ];
  }

  const doc = new Document({ sections: [{ children }] });
  const buffer = await Packer.toBuffer(doc);
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, buffer);
  return file;
}

function makeLegacyDoc(name) {
  // Legacy binary .doc (Word 97-2003) is an OLE2 compound file. There is no
  // pure-JS writer, but macOS ships `textutil`, which emits a genuine OLE2 .doc
  // that word-extractor can read. On other platforms we cannot synthesize one,
  // so return null and let callers fall back to real files in corpus/external/.
  if (process.platform !== 'darwin') return null;
  try {
    const txt = path.join(OUT_DIR, 'legacy-src.txt');
    fs.writeFileSync(txt,
      'SmartPDF Legacy Doc Test\n\nThis is a Word 97-2003 document.\nSecond paragraph line.\n');
    const out = path.join(OUT_DIR, name);
    execFileSync('textutil', ['-convert', 'doc', txt, '-output', out], { stdio: 'ignore' });
    const head = fs.readFileSync(out).slice(0, 8);
    const OLE2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    return head.equals(OLE2) ? out : null;
  } catch (e) {
    return null;
  }
}

function makeXlsx(name, sheets) {
  const wb = XLSX.utils.book_new();
  sheets.forEach(({ name: sn, aoa }) => {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sn);
  });
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, buf);
  return file;
}

async function generate() {
  ensureDir(OUT_DIR);
  const manifest = { pdf: {}, docx: {}, xlsx: {}, other: {} };

  manifest.pdf.simple = await makePdf('simple.pdf', { pages: 1 });
  manifest.pdf.multi = await makePdf('multi.pdf', { pages: 3 });
  manifest.pdf.table = await makePdf('table.pdf', { pages: 1, table: true });
  manifest.pdf.unicode = await makePdf('unicode.pdf', { pages: 1, unicode: true });
  manifest.pdf.blank = await makePdf('blank.pdf', { pages: 1, blank: true });

  for (const kind of ['basic', 'headings', 'table', 'list', 'unicode', 'multipage', 'toc']) {
    manifest.docx[kind] = await makeDocx(`${kind}.docx`, kind);
  }

  manifest.xlsx.single = makeXlsx('single.xlsx', [
    { name: 'Sheet1', aoa: [['Name', 'Age', 'City'], ['Alice', 30, 'NYC'], ['Bob', 25, 'LA']] },
  ]);
  manifest.xlsx.multi = makeXlsx('multi.xlsx', [
    { name: 'Q1', aoa: [['Region', 'Sales'], ['North', 100], ['South', 200]] },
    { name: 'Q2', aoa: [['Region', 'Sales'], ['North', 150], ['South', 250]] },
  ]);

  manifest.other.txt = path.join(OUT_DIR, 'sample.txt');
  fs.writeFileSync(manifest.other.txt, 'SmartPDF text file\nLine two with tabs\tand spaces.\nUnicode: cafe 24 EUR\n');

  manifest.other.html = path.join(OUT_DIR, 'sample.html');
  fs.writeFileSync(manifest.other.html,
    '<h1>HTML Title</h1><p>Paragraph with <strong>bold</strong> and <em>italic</em>.</p>' +
    '<ul><li>One</li><li>Two</li></ul>' +
    '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>');

  manifest.other.csv = path.join(OUT_DIR, 'sample.csv');
  fs.writeFileSync(manifest.other.csv, 'Name,Age,City\nAlice,30,NYC\nBob,25,LA\n');

  manifest.other.png = path.join(OUT_DIR, 'tiny.png');
  fs.writeFileSync(manifest.other.png, Buffer.from(TINY_PNG_B64, 'base64'));

  // Genuine legacy .doc (OLE2) fixture when the platform can produce one.
  const legacyDoc = makeLegacyDoc('legacy.doc');
  if (legacyDoc) manifest.other.legacyDoc = legacyDoc;

  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

module.exports = { generate, OUT_DIR };

if (require.main === module) {
  generate().then((m) => {
    console.log('Fixtures written to', OUT_DIR);
    console.log(JSON.stringify(m, null, 2));
  }).catch((e) => { console.error(e); process.exit(1); });
}
