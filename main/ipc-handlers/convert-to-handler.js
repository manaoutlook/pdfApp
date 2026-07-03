// ============================================================
// SmartPDF - Convert To PDF Handler
// Handles DOCX, XLSX, Images, TXT, HTML, CSV → PDF conversions
// Uses pdf-lib for PDF creation, mammoth for DOCX, xlsx for XLSX
// ============================================================

const { BrowserWindow, dialog } = require('electron');
const { openAndReadFile } = require('../utils/file-dialogs');
const fs = require('fs');
const path = require('path');

// pdfjs-dist for text extraction (used for DOCX text fallback)
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

const { PDFDocument, rgb, StandardFonts, PageSizes } = require('pdf-lib');
const mammoth = require('mammoth');
const XLSX = require('xlsx');

function register(ipcMain) {
  // Open file dialog for supported input formats
  ipcMain.handle('convert-to:open-file', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return openAndReadFile(win, [
      { name: 'Supported Formats', extensions: ['docx', 'xlsx', 'xls', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'tiff', 'tif', 'txt', 'html', 'htm', 'csv'] },
      { name: 'Word Documents', extensions: ['docx'] },
      { name: 'Excel Workbooks', extensions: ['xlsx', 'xls'] },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'tiff', 'tif'] },
      { name: 'Text Files', extensions: ['txt'] },
      { name: 'HTML Files', extensions: ['html', 'htm'] },
      { name: 'CSV Files', extensions: ['csv'] },
    ], false);
  });

  // Open file dialog for MULTIPLE images (batch to single PDF)
  ipcMain.handle('convert-to:open-images', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return openAndReadFile(win, [
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'tiff', 'tif'] },
    ], true);
  });

  // Save PDF with save dialog
  ipcMain.handle('convert-to:save-pdf', async (event, { base64, defaultName }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = dialog.showSaveDialogSync(win, {
      defaultPath: defaultName,
      filters: [{ name: 'PDF File', extensions: ['pdf'] }],
    });
    if (!result) return null;

    try {
      const buffer = Buffer.from(base64, 'base64');
      fs.writeFileSync(result, buffer);
      return result;
    } catch (err) {
      console.error('[convert-to] Failed to save PDF:', err);
      return null;
    }
  });

  // ============================================================
  // Detect file type from extension
  // ============================================================
  ipcMain.handle('convert-to:detect-type', async (event, { filePath }) => {
    const ext = path.extname(filePath).toLowerCase();
    let type = 'unknown';
    if (['.docx'].includes(ext)) type = 'docx';
    else if (['.xlsx', '.xls'].includes(ext)) type = 'xlsx';
    else if (['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tiff', '.tif'].includes(ext)) type = 'image';
    else if (['.txt'].includes(ext)) type = 'txt';
    else if (['.html', '.htm'].includes(ext)) type = 'html';
    else if (['.csv'].includes(ext)) type = 'csv';
    return { type, ext };
  });

  // ============================================================
  // Convert: Image(s) → PDF
  // ============================================================
  ipcMain.handle('convert-to:from-image', async (event, { base64Array, fileNames, pageSize, orientation, margin }) => {
    try {
      const pdfDoc = await PDFDocument.create();
      const { createCanvas, loadImage } = require('canvas');

      for (let i = 0; i < base64Array.length; i++) {
        const imgBuffer = Buffer.from(base64Array[i], 'base64');
        const ext = path.extname(fileNames[i]).toLowerCase();

        let image;
        if (ext === '.png') {
          image = await pdfDoc.embedPng(imgBuffer);
        } else if (['.jpg', '.jpeg'].includes(ext)) {
          image = await pdfDoc.embedJpg(imgBuffer);
        } else {
          // BMP, GIF, TIFF — convert via canvas to PNG buffer
          const img = await loadImage(imgBuffer);
          const canvas = createCanvas(img.width, img.height);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const pngBuffer = canvas.toBuffer('image/png');
          image = await pdfDoc.embedPng(pngBuffer);
        }

        const size = getPageSize(pageSize || 'A4', orientation || 'portrait');
        const m = margin || 40;
        const page = pdfDoc.addPage(size);

        // Calculate scale to fit within margins
        const maxW = size[0] - m * 2;
        const maxH = size[1] - m * 2;
        const scale = Math.min(maxW / image.width, maxH / image.height);
        const scaledW = image.width * scale;
        const scaledH = image.height * scale;
        const x = (size[0] - scaledW) / 2;
        const y = (size[1] - scaledH) / 2;

        page.drawImage(image, { x, y, width: scaledW, height: scaledH });
      }

      const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
      const defaultName = base64Array.length === 1
        ? fileNames[0].replace(/\.[^.]+$/, '') + '.pdf'
        : 'images_combined.pdf';

      return { success: true, data: { base64: Buffer.from(pdfBytes).toString('base64'), fileName: defaultName } };
    } catch (err) {
      console.error('[convert-to] from-image error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: TXT → PDF
  // ============================================================
  ipcMain.handle('convert-to:from-txt', async (event, { base64, fileName, pageSize, orientation, margin }) => {
    try {
      const textContent = Buffer.from(base64, 'base64').toString('utf-8');
      const pdfDoc = await PDFDocument.create();
      const font = await pdfDoc.embedFont(StandardFonts.Courier);

      const size = getPageSize(pageSize || 'A4', orientation || 'portrait');
      const m = margin || 40;
      const fontSize = 11;
      const lineHeight = fontSize * 1.4;
      const maxW = size[0] - m * 2;
      const maxH = size[1] - m * 2;
      const charsPerLine = Math.floor(maxW / (fontSize * 0.6));
      const linesPerPage = Math.floor(maxH / lineHeight);

      const lines = wrapText(textContent, charsPerLine);
      let lineIdx = 0;

      while (lineIdx < lines.length) {
        const page = pdfDoc.addPage(size);
        let y = size[1] - m - fontSize;

        for (let i = 0; i < linesPerPage && lineIdx < lines.length; i++) {
          page.drawText(sanitizeText(lines[lineIdx]), {
            x: m,
            y: y,
            size: fontSize,
            font: font,
            color: rgb(0, 0, 0),
          });
          y -= lineHeight;
          lineIdx++;
        }
      }

      const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
      const defaultName = (fileName || 'output').replace(/\.[^.]+$/, '') + '.pdf';

      return { success: true, data: { base64: Buffer.from(pdfBytes).toString('base64'), fileName: defaultName } };
    } catch (err) {
      console.error('[convert-to] from-txt error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: DOCX → PDF (using mammoth HTML + Electron printToPDF)
  // ============================================================
  ipcMain.handle('convert-to:from-docx', async (event, { base64, fileName, pageSize, orientation, margin }) => {
    try {
      const docxBuffer = Buffer.from(base64, 'base64');

      // Use mammoth to convert DOCX to HTML with style mapping to preserve alignment
      const options = {
        buffer: docxBuffer,
        styleMap: [
          // Map paragraph styles to preserve alignment
          "p[style-name='Title'] => p.title:fresh",
          "p[style-name='Subtitle'] => p.subtitle:fresh",
          "p[style-name='Heading 1'] => h1:fresh",
          "p[style-name='Heading 2'] => h2:fresh",
          "p[style-name='Heading 3'] => h3:fresh",
          "p[style-name='Heading 4'] => h4:fresh",
          "p[style-name='Heading 5'] => h5:fresh",
          "p[style-name='Heading 6'] => h6:fresh",
          "p[style-name='TOCHeading'] => p.toc-heading:fresh",
          "p[style-name='TOC1'] => p.toc1:fresh",
          "p[style-name='TOC2'] => p.toc2:fresh",
          "p[style-name='TOC3'] => p.toc3:fresh",
          "p[style-name='Normal'] => p:fresh",
          // Preserve inline bold/italic
          "r[style-name='Strong'] => strong",
          "r[style-name='Emphasis'] => em",
        ],
      };
      const result = await mammoth.convertToHtml(options);
      const htmlContent = result.value;

      // Build a complete HTML document with print-friendly CSS
      const pageSizeCSS = getPageSizeCSS(pageSize || 'A4', orientation || 'portrait');
      const m = margin || 40;

      const fullHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  @page {
    size: ${pageSizeCSS};
    margin: ${m}px;
  }
  body {
    font-family: 'Calibri', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif;
    font-size: 11pt;
    line-height: 1.4;
    color: #000;
    margin: 0;
    padding: 0;
  }

  /* Title / centered heading styles */
  p.title {
    text-align: center;
    font-size: 26pt;
    font-weight: bold;
    margin: 24pt 0 6pt 0;
  }
  p.subtitle {
    text-align: center;
    font-size: 14pt;
    margin: 0 0 12pt 0;
  }

  /* Heading styles */
  h1 { font-size: 24pt; font-weight: bold; margin: 18pt 0 6pt 0; }
  h2 { font-size: 20pt; font-weight: bold; margin: 16pt 0 6pt 0; }
  h3 { font-size: 16pt; font-weight: bold; margin: 14pt 0 6pt 0; }
  h4 { font-size: 14pt; font-weight: bold; margin: 12pt 0 6pt 0; }
  h5 { font-size: 12pt; font-weight: bold; margin: 10pt 0 6pt 0; }
  h6 { font-size: 11pt; font-weight: bold; margin: 8pt 0 6pt 0; }

  /* Paragraph */
  p { margin: 0 0 8pt 0; }

  /* Table of Contents styles */
  p.toc-heading {
    font-size: 16pt;
    font-weight: bold;
    margin: 18pt 0 10pt 0;
  }
  /* TOC items rendered as flex rows by JavaScript */
  .toc-row {
    display: flex;
    margin: 2pt 0;
    line-height: 1.6;
    align-items: baseline;
  }
  .toc-row .toc-title-text {
    white-space: nowrap;
    flex-shrink: 0;
  }
  .toc-row .toc-dots {
    flex: 1;
    min-width: 10px;
    border-bottom: 1pt dotted #000;
    margin: 0 4px;
    height: 0;
    align-self: flex-end;
  }
  .toc-row .toc-page {
    white-space: nowrap;
    flex-shrink: 0;
  }

  /* Table styles */
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 8pt 0;
    font-size: 9pt;
  }
  table, th, td {
    border: 1px solid #333;
  }
  th, td {
    padding: 4pt 6pt;
    text-align: left;
    vertical-align: top;
  }
  th {
    background-color: #d9e2f0;
    font-weight: bold;
  }

  /* List styles */
  ul, ol { margin: 4pt 0 8pt 0; padding-left: 24pt; }
  li { margin: 2pt 0; }

  /* Code styles */
  code { font-family: 'Courier New', monospace; font-size: 10pt; background: #f0f0f0; padding: 1pt 3pt; }
  pre { font-family: 'Courier New', monospace; font-size: 10pt; background: #f5f5f5; padding: 8pt; border: 1px solid #ddd; overflow-x: auto; }

  /* Image and blockquote */
  img { max-width: 100%; height: auto; }
  blockquote { margin: 8pt 0; padding: 4pt 12pt; border-left: 3px solid #ccc; color: #555; }

  /* Preserve any inline alignment from mammoth */
  [style*="text-align: center"] { text-align: center; }
  [style*="text-align: right"] { text-align: right; }
</style>
<script>
// Transform TOC entries into proper dot-leader layout
document.addEventListener('DOMContentLoaded', function() {
  // Process all paragraphs that look like TOC entries (contain a number at the end)
  var paragraphs = document.querySelectorAll('p.toc1, p.toc2, p.toc3, p.MsoToc1, p.MsoToc2, p.MsoToc3');
  paragraphs.forEach(function(p) {
    var text = p.textContent || '';
    // Match: text followed by whitespace and a number at the end (page number)
    var match = text.match(/^(.+?)\\s+(\\d+)$/);
    if (match) {
      var titleText = match[1].trim();
      var pageNum = match[2];
      p.innerHTML = '<span class="toc-title-text">' + escapeHtml(titleText) + '</span>' +
                    '<span class="toc-dots"></span>' +
                    '<span class="toc-page">' + pageNum + '</span>';
      p.className = 'toc-row';
    }
  });

  function escapeHtml(str) {
    return str.replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>').replace(/"/g, '"');
  }
});
</script>
</head>
<body>
${htmlContent}
</body>
</html>`;

      // Create a hidden BrowserWindow to render the HTML to PDF
      const pdfWindow = new BrowserWindow({
        show: false,
        width: 1024,
        height: 768,
        webPreferences: {
          offscreen: true,
          sandbox: false,
          contextIsolation: false,
          nodeIntegration: false,
        },
      });

      // Load the HTML content
      await pdfWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fullHtml));

      // Wait for fonts and images to render
      await new Promise(resolve => setTimeout(resolve, 1000));

      // Generate PDF using Electron's built-in printToPDF
      const pdfBuffer = await pdfWindow.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        landscape: (orientation || 'portrait') === 'landscape',
        pageSize: pageSize || 'A4',
        margins: {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
        },
      });

      // Clean up the hidden window
      pdfWindow.close();

      const defaultName = (fileName || 'output').replace(/\.[^.]+$/, '') + '.pdf';

      return { success: true, data: { base64: pdfBuffer.toString('base64'), fileName: defaultName } };
    } catch (err) {
      console.error('[convert-to] from-docx error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: XLSX/CSV → PDF
  // ============================================================
  ipcMain.handle('convert-to:from-xlsx', async (event, { base64, fileName, pageSize, orientation, margin }) => {
    try {
      const workbook = XLSX.read(Buffer.from(base64, 'base64'), { type: 'buffer' });
      const pdfDoc = await PDFDocument.create();
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

      const size = getPageSize(pageSize || 'A4', orientation || 'portrait');
      const m = margin || 40;
      const fontSize = 9;
      const headerSize = 10;
      const rowHeight = fontSize * 1.8;
      const headerRowH = headerSize * 2;
      const maxW = size[0] - m * 2;
      const tableStartY = size[1] - m - headerRowH - 20;

      let page = pdfDoc.addPage(size);
      let currentY = tableStartY;
      let sheetIdx = 0;

      workbook.SheetNames.forEach((sheetName) => {
        const sheet = workbook.Sheets[sheetName];
        const data = XLSX.utils.sheet_to_json(sheet, { header: 1 });
        if (!data || data.length === 0) return;

        // Sheet title
        if (currentY - rowHeight < m) {
          page = pdfDoc.addPage(size);
          currentY = tableStartY;
        }

        page.drawText(sanitizeText(`Sheet: ${sheetName}`), {
          x: m,
          y: currentY + headerRowH,
          size: 12,
          font: boldFont,
          color: rgb(0.1, 0.1, 0.6),
        });
        currentY -= headerRowH + 10;

        // Calculate column widths
        const colCount = Math.max(...data.map(row => row.length || 0));
        const colWidth = Math.min(maxW / colCount, 120);
        const totalW = colWidth * colCount;
        const startX = m + (maxW - totalW) / 2;

        // Draw header row
        const headerRow = data[0] || [];
        if (currentY - headerRowH < m) {
          page = pdfDoc.addPage(size);
          currentY = tableStartY;
        }

        // Header background
        page.drawRectangle({
          x: startX,
          y: currentY - headerRowH + rowHeight * 0.3,
          width: totalW,
          height: headerRowH,
          color: rgb(0.85, 0.9, 0.95),
        });

        for (let c = 0; c < colCount; c++) {
          const cellText = String(headerRow[c] || '');
          page.drawText(sanitizeText(cellText.substring(0, Math.floor(colWidth / 5))), {
            x: startX + c * colWidth + 3,
            y: currentY - 2,
            size: headerSize,
            font: boldFont,
            color: rgb(0, 0, 0),
          });
        }
        currentY -= headerRowH + 4;

        // Draw data rows
        for (let r = 1; r < data.length; r++) {
          const row = data[r] || [];

          if (currentY - rowHeight < m) {
            page = pdfDoc.addPage(size);
            currentY = tableStartY;
          }

          // Alternating row background
          if (r % 2 === 0) {
            page.drawRectangle({
              x: startX,
              y: currentY - rowHeight + rowHeight * 0.3,
              width: totalW,
              height: rowHeight,
              color: rgb(0.97, 0.97, 0.97),
            });
          }

          for (let c = 0; c < colCount; c++) {
            const cellText = String(row[c] || '');
            page.drawText(sanitizeText(cellText.substring(0, Math.floor(colWidth / 5))), {
              x: startX + c * colWidth + 3,
              y: currentY - 3,
              size: fontSize,
              font: font,
              color: rgb(0, 0, 0),
            });
          }
          currentY -= rowHeight;
        }

        currentY -= 24; // spacing between sheets
        sheetIdx++;
      });

      const pdfBytes = await pdfDoc.save({ useObjectStreams: true });
      const defaultName = (fileName || 'output').replace(/\.[^.]+$/, '') + '.pdf';

      return { success: true, data: { base64: Buffer.from(pdfBytes).toString('base64'), fileName: defaultName } };
    } catch (err) {
      console.error('[convert-to] from-xlsx error:', err);
      return { success: false, error: err.message };
    }
  });

  // ============================================================
  // Convert: HTML → PDF (using Electron printToPDF)
  // ============================================================
  ipcMain.handle('convert-to:from-html', async (event, { base64, fileName, pageSize, orientation, margin }) => {
    try {
      const htmlContent = Buffer.from(base64, 'base64').toString('utf-8');

      // Build a complete HTML document with print-friendly CSS
      const pageSizeCSS = getPageSizeCSS(pageSize || 'A4', orientation || 'portrait');
      const m = margin || 40;

      const fullHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  @page {
    size: ${pageSizeCSS};
    margin: ${m}px;
  }
  body {
    font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif;
    font-size: 11pt;
    line-height: 1.4;
    color: #000;
    margin: 0;
    padding: 0;
  }
  h1 { font-size: 24pt; font-weight: bold; margin: 18pt 0 6pt 0; }
  h2 { font-size: 20pt; font-weight: bold; margin: 16pt 0 6pt 0; }
  h3 { font-size: 16pt; font-weight: bold; margin: 14pt 0 6pt 0; }
  h4 { font-size: 14pt; font-weight: bold; margin: 12pt 0 6pt 0; }
  h5 { font-size: 12pt; font-weight: bold; margin: 10pt 0 6pt 0; }
  h6 { font-size: 11pt; font-weight: bold; margin: 8pt 0 6pt 0; }
  p { margin: 0 0 8pt 0; }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 8pt 0;
    font-size: 9pt;
  }
  table, th, td {
    border: 1px solid #333;
  }
  th, td {
    padding: 4pt 6pt;
    text-align: left;
    vertical-align: top;
  }
  th {
    background-color: #d9e2f0;
    font-weight: bold;
  }
  ul, ol { margin: 4pt 0 8pt 0; padding-left: 24pt; }
  li { margin: 2pt 0; }
  code { font-family: 'Courier New', monospace; font-size: 10pt; background: #f0f0f0; padding: 1pt 3pt; }
  pre { font-family: 'Courier New', monospace; font-size: 10pt; background: #f5f5f5; padding: 8pt; border: 1px solid #ddd; overflow-x: auto; }
  img { max-width: 100%; height: auto; }
  blockquote { margin: 8pt 0; padding: 4pt 12pt; border-left: 3px solid #ccc; color: #555; }
</style>
</head>
<body>
${htmlContent}
</body>
</html>`;

      // Create a hidden BrowserWindow to render the HTML to PDF
      const pdfWindow = new BrowserWindow({
        show: false,
        width: 1024,
        height: 768,
        webPreferences: {
          offscreen: true,
          sandbox: true,
        },
      });

      // Load the HTML content
      await pdfWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fullHtml));

      // Wait for fonts and images to render
      await new Promise(resolve => setTimeout(resolve, 500));

      // Generate PDF using Electron's built-in printToPDF
      const pdfBuffer = await pdfWindow.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        landscape: (orientation || 'portrait') === 'landscape',
        pageSize: pageSize || 'A4',
        margins: {
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
        },
      });

      // Clean up the hidden window
      pdfWindow.close();

      const defaultName = (fileName || 'output').replace(/\.[^.]+$/, '') + '.pdf';

      return { success: true, data: { base64: pdfBuffer.toString('base64'), fileName: defaultName } };
    } catch (err) {
      console.error('[convert-to] from-html error:', err);
      return { success: false, error: err.message };
    }
  });
}

// ============================================================
// Helper: Sanitize text to only include WinAnsi-encodable characters
// Replaces common Unicode characters with ASCII equivalents
// ============================================================
function sanitizeText(text) {
  if (!text) return text;
  // Map common Unicode characters to their ASCII equivalents
  const charMap = {
    '\u2013': '-',   // en dash
    '\u2014': '--',  // em dash
    '\u2015': '--',  // horizontal bar
    '\u2018': "'",   // left single quote
    '\u2019': "'",   // right single quote
    '\u201A': "'",   // single low-9 quote
    '\u201B': "'",   // single high-reversed quote
    '\u201C': '"',   // left double quote
    '\u201D': '"',   // right double quote
    '\u201E': '"',   // double low-9 quote
    '\u2020': '+',   // dagger
    '\u2021': '++',  // double dagger
    '\u2022': '*',   // bullet
    '\u2023': '>',   // triangular bullet
    '\u2024': '.',   // one dot leader
    '\u2025': '..',  // two dot leader
    '\u2026': '...', // ellipsis
    '\u2027': '.',   // hyphenation point
    '\u2032': "'",   // prime
    '\u2033': '"',   // double prime
    '\u2039': '<',   // single left-pointing angle quote
    '\u203A': '>',   // single right-pointing angle quote
    '\u2190': '<-',  // leftwards arrow
    '\u2191': '^',   // upwards arrow
    '\u2192': '->',  // rightwards arrow
    '\u2193': 'v',   // downwards arrow
    '\u2194': '<->', // left right arrow
    '\u21D2': '=>',  // rightwards double arrow
    '\u21D4': '<=>', // left right double arrow
    '\u2260': '!=',  // not equal to
    '\u2264': '<=',  // less-than or equal to
    '\u2265': '>=',  // greater-than or equal to
    '\u2212': '-',   // minus sign
    '\u2219': '*',   // bullet operator
    '\u00AB': '<<',  // left-pointing double angle quote
    '\u00BB': '>>',  // right-pointing double angle quote
    '\u00A0': ' ',   // non-breaking space
    '\u2000': ' ',   // en quad
    '\u2001': ' ',   // em quad
    '\u2002': ' ',   // en space
    '\u2003': ' ',   // em space
    '\u2004': ' ',   // three-per-em space
    '\u2005': ' ',   // four-per-em space
    '\u2006': ' ',   // six-per-em space
    '\u2007': ' ',   // figure space
    '\u2008': ' ',   // punctuation space
    '\u2009': ' ',   // thin space
    '\u200A': ' ',   // hair space
    '\u200B': '',    // zero-width space
    '\u200C': '',    // zero-width non-joiner
    '\u200D': '',    // zero-width joiner
    '\uFEFF': '',    // BOM / zero-width no-break space
  };

  let result = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (charMap[ch] !== undefined) {
      result += charMap[ch];
    } else if (code <= 0x7F || (code >= 0xA0 && code <= 0xFF)) {
      // ASCII (0x00-0x7F) or Latin-1 Supplement (0xA0-0xFF) — WinAnsi encodable
      result += ch;
    } else {
      // Non-encodable character — replace with a space or remove
      result += ' ';
    }
  }
  return result;
}

// ============================================================
// Helper: Get CSS page size string for @page rule
// ============================================================
function getPageSizeCSS(pageSize, orientation) {
  let sizeName;
  switch ((pageSize || 'A4').toUpperCase()) {
    case 'A3': sizeName = 'A3'; break;
    case 'A5': sizeName = 'A5'; break;
    case 'LETTER': sizeName = 'Letter'; break;
    case 'LEGAL': sizeName = 'Legal'; break;
    case 'TABLOID': sizeName = 'Tabloid'; break;
    default: sizeName = 'A4'; break;
  }
  if (orientation === 'landscape') {
    return `${sizeName} landscape`;
  }
  return sizeName;
}

// ============================================================
// Helper: Get page size array from name + orientation
// ============================================================
function getPageSize(pageSize, orientation) {
  let size;
  switch (pageSize.toUpperCase()) {
    case 'A3': size = PageSizes.A3; break;
    case 'A5': size = PageSizes.A5; break;
    case 'LETTER': size = PageSizes.Letter; break;
    case 'LEGAL': size = PageSizes.Legal; break;
    case 'TABLOID': size = PageSizes.Tabloid; break;
    default: size = PageSizes.A4; break;
  }

  if (orientation === 'landscape') {
    return [size[1], size[0]]; // Swap width/height
  }
  return size;
}

// ============================================================
// Helper: Wrap text to fit within line width
// ============================================================
function wrapText(text, charsPerLine) {
  if (charsPerLine <= 0) return [text];
  const lines = [];
  const words = text.split(/(\s+)/);
  let currentLine = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    // Handle newlines in the text
    if (word === '\n' || word === '\r\n') {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = '';
      continue;
    }

    if ((currentLine + word).length > charsPerLine) {
      if (currentLine.trim()) lines.push(currentLine.trim());
      currentLine = word;
    } else {
      currentLine += word;
    }
  }

  if (currentLine.trim()) lines.push(currentLine.trim());
  if (lines.length === 0 && text.trim()) lines.push(text.trim());

  return lines;
}

module.exports = { register };