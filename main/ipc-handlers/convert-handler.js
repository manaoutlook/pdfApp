// ============================================================
// SmartPDF - Convert From PDF Handler
// Handles PDF → DOCX, XLSX, Images, TXT, CSV, HTML conversions
// Uses pdfjs-dist for text extraction + page rendering
// Uses docx, xlsx, mammoth libraries for output formats
// ============================================================

const { BrowserWindow, dialog } = require('electron');
const { openAndReadFile, saveBase64File } = require('../utils/file-dialogs');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const os = require('os');

// pdfjs-dist setup for Node.js (no canvas needed for text extraction)
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
        HeadingLevel, AlignmentType, WidthType, BorderStyle,
        PageBreak, ShadingType } = require('docx');
const XLSX = require('xlsx');

function register(ipcMain) {
  // Open file dialog for a single PDF
  ipcMain.handle('convert:open-pdf', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return openAndReadFile(win, [{ name: 'PDF Files', extensions: ['pdf'] }], false);
  });

  // Choose output folder for batch saves (images, CSV per table)
  ipcMain.handle('convert:choose-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = dialog.showOpenDialogSync(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Choose folder to save converted files',
    });
    if (!result || result.length === 0) return null;
    return result[0];
  });

  // Save a base64 file to disk
  ipcMain.handle('convert:save-file', async (event, { base64, fileName, outputDir }) => {
    try {
      const filePath = path.join(outputDir, fileName);
      const buffer = Buffer.from(base64, 'base64');
      fs.writeFileSync(filePath, buffer);
      return true;
    } catch (err) {
      console.error('[convert] Failed to save file:', err);
      return false;
    }
  });

  // Save with a save dialog (returns filePath if saved, null if cancelled)
  ipcMain.handle('convert:save-dialog', async (event, { defaultName, filters }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = dialog.showSaveDialogSync(win, {
      defaultPath: defaultName,
      filters: filters,
    });
    return result || null;
  });

  // ============================================================
  // Core: Extract text with position info from all pages
  // ============================================================
  ipcMain.handle('convert:extract-text', async (event, { base64 }) => {
    try {
      const pdfBytes = Buffer.from(base64, 'base64');
      const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
      const totalPages = pdfDoc.numPages;
      const pagesData = [];

      for (let i = 1; i <= totalPages; i++) {
        const page = await pdfDoc.getPage(i);
        const textContent = await page.getTextContent();
        const viewport = page.getViewport({ scale: 1 });

        const items = textContent.items.map(item => ({
          text: item.str,
          x: Math.round(item.transform[4] * 100) / 100,
          y: Math.round((viewport.height - item.transform[5]) * 100) / 100,
          width: Math.round(item.width * 100) / 100,
          height: Math.round(item.height * 100) / 100,
          fontName: item.fontName || '',
          fontSize: Math.round(item.fontSize || 0),
        }));

        pagesData.push({
          pageNum: i,
          width: Math.round(viewport.width * 100) / 100,
          height: Math.round(viewport.height * 100) / 100,
          items: items,
          rawText: textContent.items.map(it => it.str).join(' '),
        });
      }

      return { success: true, data: { totalPages, pages: pagesData } };
    } catch (err) {
      console.error('[convert] extract-text error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → DOCX (with advanced table/formatting detection)
  // ============================================================
  ipcMain.handle('convert:to-docx', async (event, { base64, fileName }) => {
    try {
      const result = await extractAndConvertToDocx(base64);
      if (!result.success) return result;

      const docxBase64 = result.data.toString('base64');
      const defaultName = (fileName || 'output').replace(/\.pdf$/i, '') + '.docx';

      return { success: true, data: { base64: docxBase64, fileName: defaultName } };
    } catch (err) {
      console.error('[convert] to-docx error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → XLSX (extract tables with formatting)
  // ============================================================
  ipcMain.handle('convert:to-xlsx', async (event, { base64, fileName }) => {
    try {
      const result = await extractAndConvertToXlsx(base64);
      if (!result.success) return result;

      const xlsxBase64 = result.data.toString('base64');
      const defaultName = (fileName || 'output').replace(/\.pdf$/i, '') + '.xlsx';

      return { success: true, data: { base64: xlsxBase64, fileName: defaultName } };
    } catch (err) {
      console.error('[convert] to-xlsx error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → Images (PNG/JPEG per page)
  // ============================================================
  ipcMain.handle('convert:to-images', async (event, { base64, fileName, format, quality }) => {
    try {
      const pdfBytes = Buffer.from(base64, 'base64');
      const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
      const totalPages = pdfDoc.numPages;
      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const imageMime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const baseName = (fileName || 'output').replace(/\.pdf$/i, '');
      const images = [];

      // pdfjs-dist requires a canvas-like API for rendering. We use the 'canvas' package already installed.
      const { createCanvas } = require('canvas');

      for (let i = 1; i <= totalPages; i++) {
        const page = await pdfDoc.getPage(i);
        const scale = 2; // 2x for good quality
        const viewport = page.getViewport({ scale });

        const canvas = createCanvas(viewport.width, viewport.height);
        const ctx = canvas.getContext('2d');

        await page.render({ canvasContext: ctx, viewport }).promise;

        let imageBuffer;
        if (format === 'jpeg') {
          imageBuffer = canvas.toBuffer('image/jpeg', { quality: quality || 85 });
        } else {
          imageBuffer = canvas.toBuffer('image/png');
        }

        const pageFileName = totalPages > 1
          ? `${baseName}_page${i}.${ext}`
          : `${baseName}.${ext}`;

        images.push({
          base64: imageBuffer.toString('base64'),
          fileName: pageFileName,
          pageNum: i,
        });
      }

      return { success: true, data: { images, totalPages } };
    } catch (err) {
      console.error('[convert] to-images error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → TXT
  // ============================================================
  ipcMain.handle('convert:to-txt', async (event, { base64, fileName }) => {
    try {
      const result = await extractTextFromPdf(base64);
      if (!result.success) return result;

      const txtContent = result.pages.map((p, i) => {
        const header = `--- Page ${i + 1} ---\n`;
        return header + p.rawText + '\n\n';
      }).join('');

      const txtBase64 = Buffer.from(txtContent, 'utf-8').toString('base64');
      const defaultName = (fileName || 'output').replace(/\.pdf$/i, '') + '.txt';

      return { success: true, data: { base64: txtBase64, fileName: defaultName } };
    } catch (err) {
      console.error('[convert] to-txt error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → CSV (extract tables)
  // ============================================================
  ipcMain.handle('convert:to-csv', async (event, { base64, fileName }) => {
    try {
      const result = await extractAndConvertToCsv(base64, fileName);
      if (!result.success) return result;

      return { success: true, data: result.data };
    } catch (err) {
      console.error('[convert] to-csv error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: PDF → HTML
  // ============================================================
  ipcMain.handle('convert:to-html', async (event, { base64, fileName }) => {
    try {
      const result = await extractAndConvertToHtml(base64);
      if (!result.success) return result;

      const htmlBase64 = Buffer.from(result.data, 'utf-8').toString('base64');
      const defaultName = (fileName || 'output').replace(/\.pdf$/i, '') + '.html';

      return { success: true, data: { base64: htmlBase64, fileName: defaultName } };
    } catch (err) {
      console.error('[convert] to-html error:', err);
      return { success: false, error: err.message };
    }
  });
}

// ============================================================
// Core: Extract raw text from all pages
// ============================================================
async function extractTextFromPdf(base64) {
  try {
    const pdfBytes = Buffer.from(base64, 'base64');
    const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
    const totalPages = pdfDoc.numPages;
    const pages = [];

    for (let i = 1; i <= totalPages; i++) {
      const page = await pdfDoc.getPage(i);
      const textContent = await page.getTextContent();
      const rawText = textContent.items.map(it => it.str).join(' ');
      pages.push({ pageNum: i, rawText });
    }

    return { success: true, totalPages, pages };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============================================================
// Table Detection from PDF text items
// Detects tabular data by analyzing x-coordinate clustering
// ============================================================
function detectTables(textItems, pageWidth) {
  if (!textItems || textItems.length < 4) return null;

  // Group items by y-position (rows) — items within 8px vertically are same row
  const rowThreshold = 10;
  const rows = [];

  // Sort items by y, then x
  const sorted = [...textItems].sort((a, b) => a.y - b.y || a.x - b.x);

  let currentRow = { y: sorted[0].y, items: [sorted[0]] };
  for (let i = 1; i < sorted.length; i++) {
    const item = sorted[i];
    if (Math.abs(item.y - currentRow.y) <= rowThreshold) {
      currentRow.items.push(item);
      currentRow.y = (currentRow.y * (currentRow.items.length - 1) + item.y) / currentRow.items.length;
    } else {
      rows.push(currentRow);
      currentRow = { y: item.y, items: [item] };
    }
  }
  rows.push(currentRow);

  // Only consider tables with 3+ rows and 2+ columns
  if (rows.length < 3) return null;

  // Detect column boundaries by clustering x-positions
  const xPositions = [];
  rows.forEach(row => {
    row.items.forEach(item => {
      if (item.text && item.text.trim()) {
        xPositions.push(item.x);
      }
    });
  });

  if (xPositions.length < 6) return null; // Too few data points

  // Sort unique x positions
  const uniqueXs = [...new Set(xPositions.map(x => Math.round(x / 5) * 5))].sort((a, b) => a - b);

  // Cluster nearby x positions into columns
  const colThreshold = 15;
  const columns = [];
  let currentCluster = [uniqueXs[0]];
  for (let i = 1; i < uniqueXs.length; i++) {
    if (uniqueXs[i] - uniqueXs[i - 1] <= colThreshold) {
      currentCluster.push(uniqueXs[i]);
    } else {
      columns.push(Math.round(currentCluster.reduce((s, v) => s + v, 0) / currentCluster.length));
      currentCluster = [uniqueXs[i]];
    }
  }
  columns.push(Math.round(currentCluster.reduce((s, v) => s + v, 0) / currentCluster.length));

  if (columns.length < 2) return null;

  // Build table data: assign each item to a column based on x position
  const table = {
    columns: columns.map((cx, i) => ({
      index: i,
      x: cx,
      header: '',
    })),
    rows: [],
  };

  rows.forEach(row => {
    const rowData = [];
    row.items.forEach(item => {
      if (!item.text || !item.text.trim()) return;
      // Find closest column
      let minDist = Infinity;
      let colIdx = 0;
      columns.forEach((cx, ci) => {
        const dist = Math.abs(item.x - cx);
        if (dist < minDist) {
          minDist = dist;
          colIdx = ci;
        }
      });
      rowData.push({ colIdx, text: item.text });
    });
    if (rowData.length >= 2) {
      const rowCells = table.columns.map(c => '');
      rowData.forEach(rd => {
        rowCells[rd.colIdx] = (rowCells[rd.colIdx] || '') + (rowCells[rd.colIdx] ? ' ' : '') + rd.text;
      });
      table.rows.push(rowCells);
    }
  });

  // Use first row as header if it looks like one
  if (table.rows.length >= 2) {
    const firstRow = table.rows[0];
    const isHeader = firstRow.every(cell => cell.length < 30);
    if (isHeader) {
      table.columns.forEach((col, i) => {
        col.header = firstRow[i] || '';
      });
      table.headerRow = table.rows.shift();
    }
  }

  return table.rows.length >= 2 ? table : null;
}

// ============================================================
// PDF → DOCX conversion
// PRIMARY: Uses Python pdf2docx bridge for high-fidelity output
//           with tables, images, fonts, and layout fully preserved.
// FALLBACK: Paragraph-based JS conversion if Python is unavailable.
// ============================================================
async function extractAndConvertToDocx(base64) {
  // ---- Try Python pdf2docx bridge first ----
  const pythonResult = await convertViaPdf2docx(base64);
  if (pythonResult.success) return pythonResult;

  console.log('[convert] Python pdf2docx unavailable, using JS fallback. Error:', pythonResult.error);

  // ---- Fallback: JS paragraph-based conversion ----
  return await convertViaJsParagraphs(base64);
}

// ============================================================
// Primary: Convert PDF → DOCX using Python pdf2docx
// ============================================================
async function convertViaPdf2docx(base64) {
  return new Promise((resolve) => {
    // Find the Python bridge script relative to this file
    const scriptDir = path.resolve(__dirname, '..', '..', 'scripts');
    const pythonScript = path.join(scriptDir, 'pdf2docx.py');

    if (!fs.existsSync(pythonScript)) {
      resolve({ success: false, error: 'Python bridge script not found at: ' + pythonScript });
      return;
    }

    // Write PDF to temp file
    const tmpDir = os.tmpdir();
    const tempPdfPath = path.join(tmpDir, `smartpdf_convert_${Date.now()}.pdf`);
    const tempDocxPath = path.join(tmpDir, `smartpdf_convert_${Date.now()}.docx`);

    try {
      const pdfBuffer = Buffer.from(base64, 'base64');
      fs.writeFileSync(tempPdfPath, pdfBuffer);
    } catch (err) {
      resolve({ success: false, error: 'Failed to write temp PDF: ' + err.message });
      return;
    }

    // Find python3 executable
    const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';

    try {
      const result = spawnSync(pythonCmd, [pythonScript, tempPdfPath, tempDocxPath], {
        timeout: 120000, // 2 minute timeout for large PDFs
        encoding: 'utf-8',
      });

      // Clean up temp PDF
      try { fs.unlinkSync(tempPdfPath); } catch (_) {}

      if (result.error) {
        // Clean up any partial docx
        try { fs.unlinkSync(tempDocxPath); } catch (_) {}
        resolve({ success: false, error: 'Python spawn error: ' + result.error.message });
        return;
      }

      if (result.status !== 0) {
        try { fs.unlinkSync(tempDocxPath); } catch (_) {}
        const stderrMsg = (result.stderr || '').trim();
        resolve({ success: false, error: 'Python pdf2docx failed (exit ' + result.status + '): ' + stderrMsg });
        return;
      }

      // Read the generated DOCX
      if (!fs.existsSync(tempDocxPath)) {
        resolve({ success: false, error: 'Python script completed but no DOCX file was produced' });
        return;
      }

      const docxBuffer = fs.readFileSync(tempDocxPath);
      try { fs.unlinkSync(tempDocxPath); } catch (_) {}

      resolve({ success: true, data: docxBuffer });
    } catch (err) {
      try { fs.unlinkSync(tempPdfPath); } catch (_) {}
      try { fs.unlinkSync(tempDocxPath); } catch (_) {}
      resolve({ success: false, error: 'Python bridge error: ' + err.message });
    }
  });
}

// ============================================================
// Fallback: PDF → DOCX using JS paragraphs (if Python unavailable)
// ============================================================
async function convertViaJsParagraphs(base64) {
  const extractResult = await extractTextFromPdf(base64);
  if (!extractResult.success) return extractResult;

  const pdfBytes = Buffer.from(base64, 'base64');
  const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
  const totalPages = pdfDoc.numPages;

  const docxChildren = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });
    const pageWidth = viewport.width;
    const pageHeight = viewport.height;

    const items = textContent.items.map(item => ({
      text: item.str,
      x: Math.round(item.transform[4] * 100) / 100,
      y: Math.round((pageHeight - item.transform[5]) * 100) / 100,
      width: Math.round(item.width * 100) / 100,
      height: Math.round(item.height * 100) / 100,
      fontSize: Math.round((item.fontSize || 10) * 10) / 10,
      fontName: item.fontName || '',
      isBold: (item.fontName || '').toLowerCase().includes('bold'),
      isItalic: (item.fontName || '').toLowerCase().includes('italic') || (item.fontName || '').toLowerCase().includes('oblique'),
    }));

    if (items.length === 0) continue;

    // Group text items into lines by y-position
    const lineThreshold = 3;
    const rawLines = [];
    const sortedByY = [...items].sort((a, b) => a.y - b.y);

    let currentLine = { y: sortedByY[0].y, items: [sortedByY[0]], maxFontSize: sortedByY[0].fontSize };
    for (let i = 1; i < sortedByY.length; i++) {
      const item = sortedByY[i];
      if (Math.abs(item.y - currentLine.y) <= lineThreshold) {
        currentLine.items.push(item);
        currentLine.y = Math.round((currentLine.y + item.y) / 2 * 100) / 100;
        if (item.fontSize > currentLine.maxFontSize) currentLine.maxFontSize = item.fontSize;
      } else {
        rawLines.push(currentLine);
        currentLine = { y: item.y, items: [item], maxFontSize: item.fontSize };
      }
    }
    rawLines.push(currentLine);

    const lines = rawLines.map(rl => {
      const sorted = [...rl.items].sort((a, b) => a.x - b.x);
      const merged = [];
      for (const item of sorted) {
        if (!item.text) continue;
        const last = merged[merged.length - 1];
        const gapToLast = last ? (item.x - (last.x + last.width)) : Infinity;
        if (last && gapToLast < 3) {
          last.text += item.text;
          last.width = (item.x + item.width) - last.x;
          if (item.isBold) last.isBold = true;
          if (item.isItalic) last.isItalic = true;
          if (item.fontSize > last.fontSize) last.fontSize = item.fontSize;
        } else {
          merged.push({ ...item });
        }
      }
      const text = merged.map(it => it.text).join(' ').trim();
      const firstItem = merged[0] || rl.items[0];
      return {
        y: rl.y, text, items: merged,
        fontSize: rl.maxFontSize,
        isBold: merged.some(it => it.isBold),
        isItalic: merged.some(it => it.isItalic),
        startX: firstItem ? firstItem.x : 0,
        endX: merged.length > 0 ? merged[merged.length - 1].x + merged[merged.length - 1].width : 0,
      };
    }).filter(l => l.text.length > 0);

    if (lines.length === 0) continue;

    const fontSizes = lines.map(l => l.fontSize);
    const avgFontSize = fontSizes.length > 0
      ? fontSizes.reduce((s, v) => s + v, 0) / fontSizes.length : 11;

    const lineGaps = [];
    for (let i = 1; i < lines.length; i++) {
      const gap = lines[i].y - lines[i - 1].y;
      if (gap > 0) lineGaps.push(gap);
    }
    const typicalLineGap = lineGaps.length > 0
      ? lineGaps.sort((a, b) => a - b)[Math.floor(lineGaps.length / 2)] : avgFontSize * 1.4;
    const paraGapThreshold = Math.max(typicalLineGap * 1.8, avgFontSize * 2.5);

    const paragraphs = [];
    let currentPara = { lines: [] };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const prevLine = i > 0 ? lines[i - 1] : null;
      if (prevLine) {
        const gap = line.y - prevLine.y;
        if (gap > paraGapThreshold) {
          if (currentPara.lines.length > 0) paragraphs.push(currentPara);
          currentPara = { lines: [line] };
        } else {
          currentPara.lines.push(line);
        }
      } else {
        currentPara.lines.push(line);
      }
    }
    if (currentPara.lines.length > 0) paragraphs.push(currentPara);

    for (const para of paragraphs) {
      const firstLine = para.lines[0];
      const paraFontSize = para.lines.reduce((s, l) => s + l.fontSize, 0) / para.lines.length;
      const headingLevel = detectHeadingFromLine(firstLine, avgFontSize);

      if (headingLevel) {
        docxChildren.push(new Paragraph({
          heading: headingLevel,
          spacing: { before: 360, after: 120, line: 240 },
          children: [
            new TextRun({
              text: firstLine.text, bold: true,
              size: Math.round(firstLine.fontSize * 2), font: 'Calibri',
            }),
          ],
        }));
        if (para.lines.length > 1) {
          const bodyText = para.lines.slice(1).map(l => l.text).join(' ');
          if (bodyText.trim()) {
            docxChildren.push(createParagraphFromText(bodyText, paraFontSize, false, false, firstLine.startX, pageWidth));
          }
        }
      } else {
        const fullText = para.lines.map(l => l.text).join(' ').trim();
        if (!fullText) continue;
        const alignment = detectAlignment(para.lines[0].startX, para.lines[para.lines.length - 1].endX, pageWidth);
        const isBold = para.lines.every(l => l.isBold) && para.lines.length === 1 && fullText.length < 120;
        const isItalic = para.lines.some(l => l.isItalic);
        docxChildren.push(createParagraphFromText(fullText, paraFontSize, isBold, isItalic, para.lines[0].startX, pageWidth, alignment));
      }
    }

    if (pageNum < totalPages) {
      docxChildren.push(new Paragraph({ children: [new PageBreak()] }));
    }
  }

  const doc = new Document({
    title: 'Converted from PDF',
    description: 'Generated by SmartPDF',
    sections: [{
      properties: { page: { margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
      children: docxChildren,
    }],
  });

  const buffer = await Packer.toBuffer(doc);
  return { success: true, data: buffer };
}

// ============================================================
// Determine if a line is a heading based on font size & bold
// ============================================================
function detectHeadingFromLine(line, avgFontSize) {
  if (!line || !line.fontSize) return null;
  const ratio = line.fontSize / (avgFontSize || 11);
  if (ratio >= 2.0) return HeadingLevel.HEADING_1;
  if (ratio >= 1.6 && line.isBold) return HeadingLevel.HEADING_2;
  if (ratio >= 1.35 && line.isBold) return HeadingLevel.HEADING_3;
  if (ratio >= 1.2 && line.isBold && line.text.length < 80) return HeadingLevel.HEADING_4;
  return null;
}

// ============================================================
// Detect paragraph alignment from x-position
// ============================================================
function detectAlignment(startX, endX, pageWidth) {
  if (pageWidth <= 0) return AlignmentType.LEFT;
  // Account for typical page margins (~72pt = 1 inch for A4/Letter content area)
  const contentLeft = 50;
  const contentRight = pageWidth - 50;
  const center = pageWidth / 2;
  const textCenter = (startX + endX) / 2;

  if (Math.abs(textCenter - center) < 30 && startX > contentLeft + 30) {
    return AlignmentType.CENTER;
  }
  if (endX > contentRight - 20 && startX > contentLeft + 40) {
    return AlignmentType.RIGHT;
  }
  return AlignmentType.LEFT;
}

// ============================================================
// Create a clean DOCX paragraph from plain text
// ============================================================
function createParagraphFromText(text, fontSize, isBold, isItalic, startX, pageWidth, alignment) {
  if (!alignment) {
    alignment = detectAlignment(startX, 0, pageWidth);
  }

  const sizeInHalfPt = Math.round((fontSize || 11) * 2);
  return new Paragraph({
    alignment: alignment,
    spacing: { after: 120, line: 276 },
    children: [
      new TextRun({
        text: text,
        size: sizeInHalfPt,
        bold: isBold || false,
        italics: isItalic || false,
        font: 'Calibri',
      }),
    ],
  });
}

// ============================================================
// PDF → XLSX conversion
// PRIMARY: Uses Python pdf2xlsx bridge (openpyxl) for styled output
//           with tables, bold, italic, borders, and colors preserved.
// FALLBACK: Plain JS XLSX if Python is unavailable.
// ============================================================
async function extractAndConvertToXlsx(base64) {
  // ---- Try Python pdf2xlsx bridge first ----
  const pythonResult = await convertViaPdf2xlsx(base64);
  if (pythonResult.success) return pythonResult;

  console.log('[convert] Python pdf2xlsx unavailable, using JS fallback. Error:', pythonResult.error);

  // ---- Fallback: JS plain table detection ----
  return await convertViaJsXlsx(base64);
}

// ============================================================
// Primary: Convert PDF → XLSX using Python pdf2xlsx
// ============================================================
async function convertViaPdf2xlsx(base64) {
  return new Promise((resolve) => {
    const scriptDir = path.resolve(__dirname, '..', '..', 'scripts');
    const pythonScript = path.join(scriptDir, 'pdf2xlsx.py');

    if (!fs.existsSync(pythonScript)) {
      resolve({ success: false, error: 'Python bridge script not found at: ' + pythonScript });
      return;
    }

    const tmpDir = os.tmpdir();
    const tempPdfPath = path.join(tmpDir, `smartpdf_xlsx_${Date.now()}.pdf`);
    const tempXlsxPath = path.join(tmpDir, `smartpdf_xlsx_${Date.now()}.xlsx`);

    try {
      const pdfBuffer = Buffer.from(base64, 'base64');
      fs.writeFileSync(tempPdfPath, pdfBuffer);
    } catch (err) {
      resolve({ success: false, error: 'Failed to write temp PDF: ' + err.message });
      return;
    }

    const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';

    try {
      const result = spawnSync(pythonCmd, [pythonScript, tempPdfPath, tempXlsxPath], {
        timeout: 120000,
        encoding: 'utf-8',
      });

      try { fs.unlinkSync(tempPdfPath); } catch (_) {}

      if (result.error) {
        try { fs.unlinkSync(tempXlsxPath); } catch (_) {}
        resolve({ success: false, error: 'Python spawn error: ' + result.error.message });
        return;
      }

      if (result.status !== 0) {
        try { fs.unlinkSync(tempXlsxPath); } catch (_) {}
        const stderrMsg = (result.stderr || '').trim();
        resolve({ success: false, error: 'Python pdf2xlsx failed (exit ' + result.status + '): ' + stderrMsg });
        return;
      }

      if (!fs.existsSync(tempXlsxPath)) {
        resolve({ success: false, error: 'Python script completed but no XLSX file was produced' });
        return;
      }

      const xlsxBuffer = fs.readFileSync(tempXlsxPath);
      try { fs.unlinkSync(tempXlsxPath); } catch (_) {}

      resolve({ success: true, data: xlsxBuffer });
    } catch (err) {
      try { fs.unlinkSync(tempPdfPath); } catch (_) {}
      try { fs.unlinkSync(tempXlsxPath); } catch (_) {}
      resolve({ success: false, error: 'Python bridge error: ' + err.message });
    }
  });
}

// ============================================================
// Fallback: PDF → XLSX using JS table detection (no styling)
// ============================================================
async function convertViaJsXlsx(base64) {
  const pdfBytes = Buffer.from(base64, 'base64');
  const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
  const totalPages = pdfDoc.numPages;

  const workbook = XLSX.utils.book_new();

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });

    const items = textContent.items.map(item => ({
      text: item.str,
      x: Math.round(item.transform[4] * 100) / 100,
      y: Math.round((viewport.height - item.transform[5]) * 100) / 100,
      width: Math.round(item.width * 100) / 100,
    }));

    const table = detectTables(items, viewport.width);

    if (table && table.rows.length >= 2) {
      const sheetData = [];
      if (table.headerRow) sheetData.push(table.headerRow);
      table.rows.forEach(row => sheetData.push(row));
      const sheetName = `Page ${pageNum}`;
      const ws = XLSX.utils.aoa_to_sheet(sheetData);

      const colWidths = table.columns.map((col, i) => {
        const maxLen = sheetData.reduce((max, row) => Math.max(max, String(row[i] || '').length), 10);
        return { wch: Math.min(maxLen + 2, 50) };
      });
      ws['!cols'] = colWidths;

      XLSX.utils.book_append_sheet(workbook, ws, sheetName);
    } else if (items.length > 0) {
      const sortedItems = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
      const lines = sortedItems
        .filter(it => it.text.trim())
        .map(it => [it.text.trim()]);

      if (lines.length > 0) {
        const sheetName = `Page ${pageNum}`;
        const ws = XLSX.utils.aoa_to_sheet(lines);
        ws['!cols'] = [{ wch: 80 }];
        XLSX.utils.book_append_sheet(workbook, ws, sheetName);
      }
    }
  }

  if (workbook.SheetNames.length === 0) {
    const txtResult = await extractTextFromPdf(base64);
    if (txtResult.success) {
      const data = txtResult.pages.map(p => [p.rawText]);
      const ws = XLSX.utils.aoa_to_sheet(data);
      XLSX.utils.book_append_sheet(workbook, ws, 'Content');
    }
  }

  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  return { success: true, data: buffer };
}

// ============================================================
// PDF → CSV conversion
// ============================================================
async function extractAndConvertToCsv(base64, fileName) {
  const pdfBytes = Buffer.from(base64, 'base64');
  const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
  const totalPages = pdfDoc.numPages;

  const csvFiles = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });

    const items = textContent.items.map(item => ({
      text: item.str,
      x: Math.round(item.transform[4] * 100) / 100,
      y: Math.round((viewport.height - item.transform[5]) * 100) / 100,
    }));

    const table = detectTables(items, viewport.width);
    const baseName = (fileName || 'output').replace(/\.pdf$/i, '');

    if (table && table.rows.length >= 2) {
      const wsData = [];
      if (table.headerRow) wsData.push(table.headerRow);
      table.rows.forEach(row => wsData.push(row));

      const ws = XLSX.utils.aoa_to_sheet(wsData);
      const csvContent = XLSX.utils.sheet_to_csv(ws);
      const csvFileName = totalPages > 1
        ? `${baseName}_page${pageNum}.csv`
        : `${baseName}.csv`;

      csvFiles.push({ fileName: csvFileName, data: csvContent });
    }
  }

  // If no tables detected, return raw text as single-column CSV
  if (csvFiles.length === 0) {
    const txtResult = await extractTextFromPdf(base64);
    if (txtResult.success) {
      const baseName = (fileName || 'output').replace(/\.pdf$/i, '');
      const lines = [];
      txtResult.pages.forEach((p, i) => {
        if (txtResult.pages.length > 1) lines.push([`Page ${i + 1}`]);
        lines.push([p.rawText]);
      });
      const ws = XLSX.utils.aoa_to_sheet(lines);
      const csvContent = XLSX.utils.sheet_to_csv(ws);
      csvFiles.push({ fileName: `${baseName}.csv`, data: csvContent });
    }
  }

  return { success: true, data: { files: csvFiles } };
}

// ============================================================
// PDF → HTML conversion
// ============================================================
async function extractAndConvertToHtml(base64) {
  const pdfBytes = Buffer.from(base64, 'base64');
  const pdfDoc = await pdfjsLib.getDocument({ data: pdfBytes }).promise;
  const totalPages = pdfDoc.numPages;

  let htmlParts = [];
  htmlParts.push(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Converted from PDF</title>
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; max-width: 900px; margin: 40px auto; padding: 0 20px; color: #333; line-height: 1.6; }
    h1 { color: #1a73e8; border-bottom: 2px solid #1a73e8; padding-bottom: 8px; }
    h2 { color: #333; margin-top: 32px; }
    h3 { color: #555; margin-top: 24px; }
    p { margin: 12px 0; }
    .page-break { border-top: 2px dashed #ccc; margin: 40px 0; padding-top: 20px; color: #999; font-size: 12px; text-align: center; }
    table { border-collapse: collapse; width: 100%; margin: 16px 0; }
    th, td { border: 1px solid #ddd; padding: 8px 12px; text-align: left; font-size: 14px; }
    th { background: #f5f5f5; font-weight: 600; }
    tr:nth-child(even) { background: #fafafa; }
  </style>
</head>
<body>
  <h1>📄 Document converted from PDF</h1>
  <p><em>Generated by SmartPDF &bull; ${totalPages} page${totalPages > 1 ? 's' : ''}</em></p>
`);

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });

    const items = textContent.items.map(item => ({
      text: item.str,
      x: Math.round(item.transform[4] * 100) / 100,
      y: Math.round((viewport.height - item.transform[5]) * 100) / 100,
      fontSize: Math.round(item.fontSize * 10) / 10 || 11,
    }));

    if (totalPages > 1) {
      htmlParts.push(`  <div class="page-break">— Page ${pageNum} —</div>\n`);
    }

    // Detect tables
    const table = detectTables(items, viewport.width);

    if (table && table.rows.length >= 2) {
      htmlParts.push('  <table>\n');
      if (table.headerRow) {
        htmlParts.push('    <thead><tr>');
        table.headerRow.forEach(cell => {
          htmlParts.push(`<th>${escapeHtml(cell)}</th>`);
        });
        htmlParts.push('</tr></thead>\n');
      }
      htmlParts.push('    <tbody>\n');
      table.rows.forEach(row => {
        htmlParts.push('      <tr>');
        row.forEach(cell => {
          htmlParts.push(`<td>${escapeHtml(cell)}</td>`);
        });
        htmlParts.push('</tr>\n');
      });
      htmlParts.push('    </tbody>\n  </table>\n');
    } else {
      // Group by line
      let currentPara = '';
      sortedItems(items).forEach(item => {
        if (item.text.trim()) {
          currentPara += (currentPara ? ' ' : '') + escapeHtml(item.text.trim());
        } else if (currentPara) {
          htmlParts.push(`  <p>${currentPara}</p>\n`);
          currentPara = '';
        }
      });
      if (currentPara) {
        htmlParts.push(`  <p>${currentPara}</p>\n`);
      }
    }
  }

  htmlParts.push('</body>\n</html>');
  return { success: true, data: htmlParts.join('') };
}

function sortedItems(items) {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x);
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"');
}

module.exports = { register };