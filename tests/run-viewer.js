// ============================================================
// SmartPDF Test Harness — Renderer viewer/tab-switch tests
// ------------------------------------------------------------
// Run with:  npm run test:viewer   (or: npx electron tests/run-viewer.js)
//
// Covers the shared ContinuousPdfViewer used by Preview, eSign,
// Compress, Convert, Merge and Split:
//   - a second PDF replaces the first one's pages in the viewer
//   - switching tabs re-renders the newly active tab
//   - a render superseded by a tab switch cannot repopulate the container
//   - clearAllPages / lazy-load paths leave no stale pages behind
//   - the page-view modes (single / two page / scrolling off) show the
//     right pages
//
// Writes tests/reports/viewer-report.{json,md} and exits non-zero
// on failure so it can gate CI.
// ============================================================

const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const REPORTS = path.join(__dirname, 'reports');

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  setTimeout(() => app.exit(code), 50);
}

function writeReports(results) {
  const failed = results.filter(r => !r.pass).length;
  const summary = { total: results.length, failed, passed: results.length - failed, results };

  try {
    fs.mkdirSync(REPORTS, { recursive: true });
    fs.writeFileSync(path.join(REPORTS, 'viewer-report.json'), JSON.stringify(summary, null, 2));

    const lines = [
      '# SmartPDF — Viewer / Tab-Switch Report',
      '',
      `**${summary.passed}/${summary.total} PASS**` + (failed ? ` · **${failed} FAIL**` : ''),
      '',
      '| Result | Check | Detail |',
      '|--------|-------|--------|',
    ];
    for (const r of results) {
      lines.push(`| ${r.pass ? 'PASS' : 'FAIL'} | ${r.name} | ${r.detail || ''} |`);
    }
    fs.writeFileSync(path.join(REPORTS, 'viewer-report.md'), lines.join('\n') + '\n');
  } catch (err) {
    console.warn('Could not write viewer report:', err.message);
  }
  return failed;
}

ipcMain.on('viewer-results', (_event, results) => {
  for (const r of results) {
    console.log(`[${r.pass ? 'PASS' : 'FAIL'}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  }
  const failed = writeReports(results);
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  finish(failed === 0 ? 0 : 1);
});

app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    // Surface page errors only (the fixture itself is quiet)
    if (level >= 2) console.log('[renderer]', message);
  });
  win.loadFile(path.join(__dirname, 'fixtures', 'viewer-tabs.html'));
  setTimeout(() => {
    console.log('[FAIL] viewer harness timed out');
    writeReports([{ name: 'harness timeout', pass: false, detail: '' }]);
    finish(1);
  }, 30000);
});
