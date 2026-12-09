// ============================================================
// Generate the STRUCTURAL PDF fixtures that the hand-made corpus lacks:
//   pdf/100_pages.pdf        — 120 pages (split/merge/compress pagination)
//   pdf/fillable_form.pdf    — real AcroForm fields (text/checkbox/dropdown)
//   pdf/rotated_pages.pdf    — /Rotate 90 & 180 page dictionaries
//
// Run with plain node (pdf-lib is pure JS, no native modules):
//   node tests/lib/gen-pdf-fixtures.js [--check]
//
// The image-heavy `scanned_image_only.pdf` is produced by
// gen-pdf-fixtures.py because only Pillow can write DCTDecode streams.
// ============================================================

const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');

const PDF_DIR = path.join(__dirname, '..', 'corpus', 'external', 'pdf');

const BODY = [
  'Smoke-test contract for SmartPDF pagination and page-range operations.',
  'This page exists so that split ranges, merge order and page-count',
  'preservation can be verified without shipping confidential documents.',
  'Every page carries a unique footer marker so pages can be identified',
  'after a split or merge has reordered them.',
];

async function build100Pages() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const TOTAL = 120;
  for (let n = 1; n <= TOTAL; n++) {
    const page = doc.addPage([595.28, 841.89]); // A4 portrait
    page.drawText(`Synthetic Contract — Page ${n} of ${TOTAL}`, {
      x: 60, y: 760, size: 18, font: bold, color: rgb(0.1, 0.1, 0.2),
    });
    let y = 710;
    for (const line of BODY) {
      page.drawText(line, { x: 60, y, size: 11, font, color: rgb(0.2, 0.2, 0.25) });
      y -= 20;
    }
    page.drawText(`PAGE-MARKER-${String(n).padStart(3, '0')}`, {
      x: 60, y: 70, size: 10, font, color: rgb(0.55, 0.55, 0.6),
    });
    page.drawText(`${n} / ${TOTAL}`, { x: 500, y: 70, size: 10, font, color: rgb(0.55, 0.55, 0.6) });
  }
  const out = path.join(PDF_DIR, '100_pages.pdf');
  fs.writeFileSync(out, await doc.save());
  return out;
}

async function buildFillableForm() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('Rental Application (fillable)', {
    x: 60, y: 780, size: 20, font, color: rgb(0.1, 0.1, 0.2),
  });
  const form = doc.getForm();

  const name = form.createTextField('applicant.fullName');
  name.addToPage(page, { x: 60, y: 700, width: 320, height: 24 });
  page.drawText('Full name', { x: 60, y: 730, size: 10, font });

  const email = form.createTextField('applicant.email');
  email.addToPage(page, { x: 60, y: 640, width: 320, height: 24 });
  page.drawText('Email', { x: 60, y: 670, size: 10, font });

  const agree = form.createCheckBox('applicant.terms');
  agree.addToPage(page, { x: 60, y: 590, width: 16, height: 16 });
  page.drawText('I accept the terms', { x: 90, y: 592, size: 10, font });

  const country = form.createDropdown('applicant.country');
  country.addOptions(['Vietnam', 'Singapore', 'Australia', 'Other']);
  country.addToPage(page, { x: 60, y: 530, width: 200, height: 24 });
  page.drawText('Country', { x: 60, y: 560, size: 10, font });

  const plan = form.createRadioGroup('applicant.plan');
  plan.addOptionToPage('Basic', page, { x: 60, y: 470, width: 16, height: 16 });
  plan.addOptionToPage('Pro', page, { x: 150, y: 470, width: 16, height: 16 });
  page.drawText('Basic        Pro', { x: 84, y: 472, size: 10, font });

  const notes = form.createTextField('applicant.notes');
  notes.enableMultiline();
  notes.addToPage(page, { x: 60, y: 300, width: 460, height: 120 });
  page.drawText('Notes', { x: 60, y: 430, size: 10, font });

  const out = path.join(PDF_DIR, 'fillable_form.pdf');
  fs.writeFileSync(out, await doc.save());
  return out;
}

async function buildRotatedPages() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const specs = [[0, 'Upright — 0°'], [90, 'Landscape scan — /Rotate 90'], [180, 'Upside down — /Rotate 180']];
  for (const [rot, label] of specs) {
    const page = doc.addPage([595.28, 841.89]);
    page.drawText(label, { x: 60, y: 780, size: 16, font, color: rgb(0.1, 0.1, 0.2) });
    page.drawText(`rotation = ${rot}`, { x: 60, y: 740, size: 11, font });
    if (rot) page.setRotation(degrees(rot));
  }
  const out = path.join(PDF_DIR, 'rotated_pages.pdf');
  fs.writeFileSync(out, await doc.save());
  return out;
}

async function main() {
  const out = [await build100Pages(), await buildFillableForm(), await buildRotatedPages()];
  for (const p of out) console.log(`Wrote ${p} (${fs.statSync(p).size} bytes)`);

  // Cheap structural verification (runs with --check too).
  const DOCS = [
    ['100_pages.pdf', 120],
    ['fillable_form.pdf', 1],
    ['rotated_pages.pdf', 3],
  ];
  let bad = 0;
  for (const [name, pages] of DOCS) {
    const file = path.join(PDF_DIR, name);
    const doc = await PDFDocument.load(fs.readFileSync(file));
    const ok = doc.getPageCount() === pages;
    if (!ok) bad++;
    console.log(`${ok ? 'OK ' : 'BAD'} ${name.padEnd(20)} pages=${doc.getPageCount()} (expected ${pages})`);
  }
  const form = (await PDFDocument.load(fs.readFileSync(path.join(PDF_DIR, 'fillable_form.pdf')))).getForm();
  const fields = form.getFields().map((f) => f.getName());
  console.log(`${fields.length >= 6 ? 'OK ' : 'BAD'} fillable_form.pdf fields=${fields.length} [${fields.join(', ')}]`);
  if (fields.length < 6) bad++;
  process.exit(bad ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
