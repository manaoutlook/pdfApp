// ============================================================
// SmartPDF Test Harness — End-to-end two-PDF tab switching
// ------------------------------------------------------------
// Run with:  npm run test:tabs   (or: npx electron tests/run-e2e-tabs.js)
//
// Loads the REAL renderer (renderer/index.html), opens TWO generated
// PDFs at once, and clicks the real tab bar — i.e. the exact flow that
// used to leave the first PDF on screen no matter which tab was active.
//
// Asserts, for both PDFs, that:
//   - the viewer's page-wrapper count matches the ACTIVE tab
//   - the title label names the active tab
//   - the tab bar highlight follows the click
//   - switching back through a lazily re-loaded document still works
//   - the “＋” button in the tab strip (right after the last tab) opens a
//     PDF in its own tab, and brings the Preview window forward when
//     clicked from another feature (Preview is also where a PDF can be
//     dropped)
//   - File ▸ Open PDF… and File ▸ Close Tab each add / remove exactly one
//     tab (one PDF per tab)
//   - the status-bar page-view buttons (Single Page / Two Page /
//     Disable Scrolling) change what is on screen and persist the choice
//   - the status bar drives EVERY viewer feature: zoom (+ / −), fit modes,
//     Two Page View, Disable Scrolling and spread-aware page stepping are
//     exercised in eSign → Compress → Merge → Split → Convert, and each
//     feature inherits the zoom / view mode chosen in the previous one
//
// Needs a desktop session (Electron window). No user interaction: the
// open-file dialog and the licence check are stubbed.
// ============================================================

const { app, ipcMain, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const REPORTS = path.join(__dirname, 'reports');
const results = [];

function check(name, pass, detail) { results.push({ name, pass: !!pass, detail: detail || '' }); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Build a small real PDF with `pages` pages, returned as base64. */
async function makePdf(pages, title) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    // Letter size, like a real document: at 100 % zoom a page is 612 px wide,
    // i.e. wider than half of the viewer pane — the case that used to put
    // every page of the Two Page View on its own row.
    const page = doc.addPage([612, 792]);
    page.drawText(`${title} page ${i}`, { x: 60, y: 700, size: 24, font, color: rgb(0, 0, 0) });
  }
  return Buffer.from(await doc.save()).toString('base64');
}

let fixtures = [];
let pendingOpen = null; // what the stubbed open-file dialog returns next
ipcMain.handle('test:fixtures', () => fixtures);
// Stub the licence gate so the app UI mounts without an activation dialog.
ipcMain.handle('license:get-status', () => ({
  status: 'trial', trial: { daysLeft: 20, expiresAt: '2030-01-01' },
}));
// Stub the native open-file dialog — tests decide what it returns.
ipcMain.handle('preview:open-pdf', () => pendingOpen);
ipcMain.handle('preview:read-file-by-path', () => { throw new Error('not stubbed'); });
ipcMain.on('probe', (_e, args) => console.log('[renderer-error]', ...args));

// Snapshot of everything the assertions need, evaluated inside the renderer.
const STATE_JS = `(() => {
  const tabs = window.SmartPDF && window.SmartPDF.sharedPdfTabs;
  if (!tabs) return null;
  const active = tabs.getActiveTab();
  return {
    activeName: active ? active.fileName : null,
    tabCount: tabs.getTabCount(),
    pagesRendered: document.querySelectorAll('#preview-pdfPagesScroll .pdf-page-wrapper').length,
    fileNameLabel: (document.getElementById('preview-fileName') || {}).textContent || '',
    tabLabels: Array.from(document.querySelectorAll('#globalTabScroll .pdf-tab')).map(e => ({
      name: (e.querySelector('.tab-name') || {}).textContent,
      active: e.classList.contains('active'),
    })),
  };
})()`;

function state(win) { return win.webContents.executeJavaScript(STATE_JS, true); }
function evalIn(win, js) { return win.webContents.executeJavaScript(js, true); }

/** Poll the renderer until `js` is truthy or the timeout expires. */
async function waitFor(win, js, label, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if (await evalIn(win, js)) return true; } catch (_e) { /* retry */ }
    await sleep(150);
  }
  console.log(`[FAIL] timed out waiting for ${label}`);
  return false;
}

/** Wait until the active tab is `name` AND it has rendered `pages` pages. */
function waitForTab(win, name, pages, label) {
  return waitFor(win, `(() => {
    const s = ${STATE_JS};
    return !!s && s.activeName === ${JSON.stringify(name)} && s.pagesRendered === ${pages};
  })()`, label);
}

function clickTab(win, name) {
  return evalIn(win, `(() => {
    const el = Array.from(document.querySelectorAll('#globalTabScroll .pdf-tab'))
      .find(e => (e.querySelector('.tab-name') || {}).textContent === ${JSON.stringify(name)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
}

function writeReports() {
  const failed = results.filter(r => !r.pass).length;
  try {
    fs.mkdirSync(REPORTS, { recursive: true });
    fs.writeFileSync(path.join(REPORTS, 'tabs-report.json'),
      JSON.stringify({ total: results.length, failed, passed: results.length - failed, results }, null, 2));
    const lines = [
      '# SmartPDF — Two-PDF Tab-Switch Report',
      '',
      `**${results.length - failed}/${results.length} PASS**` + (failed ? ` · **${failed} FAIL**` : ''),
      '',
      '| Result | Check | Detail |',
      '|--------|-------|--------|',
      ...results.map(r => `| ${r.pass ? 'PASS' : 'FAIL'} | ${r.name} | ${r.detail || ''} |`),
    ];
    fs.writeFileSync(path.join(REPORTS, 'tabs-report.md'), lines.join('\n') + '\n');
  } catch (err) {
    console.warn('Could not write tabs report:', err.message);
  }
  return failed;
}

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  setTimeout(() => app.exit(code), 100);
}

app.whenReady().then(async () => {
  fixtures = [
    { filePath: '/tmp/e2e-alpha.pdf', data: await makePdf(2, 'ALPHA'), pages: 2 },
    { filePath: '/tmp/e2e-bravo.pdf', data: await makePdf(3, 'BRAVO'), pages: 3 },
    { filePath: '/tmp/e2e-charlie.pdf', data: await makePdf(1, 'CHARLIE'), pages: 1 },
    { filePath: '/tmp/e2e-delta.pdf', data: await makePdf(4, 'DELTA'), pages: 4 },
    { filePath: '/tmp/e2e-echo.pdf', data: await makePdf(5, 'ECHO'), pages: 5 },
  ];

  const win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('[renderer]', message);
  });

  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Bubble renderer errors up instead of blocking on modal alerts.
  await evalIn(win, `(() => {
    const ipc = require('electron').ipcRenderer;
    const origError = console.error;
    console.error = (...a) => {
      ipc.send('probe', a.map(x => {
        try { return x && x.name ? (x.name + ': ' + x.message) : String(x); }
        catch (e) { return 'unserializable'; }
      }));
      origError.apply(console, a);
    };
    window.alert = (m) => ipc.send('probe', ['ALERT: ' + m]);
    return true;
  })()`);

  const ready = await waitFor(win,
    `!!(window.SmartPDF && window.SmartPDF.sharedPdfTabs) && !!document.getElementById('preview-pdfPagesScroll')`,
    'preview feature to mount');
  if (!ready) {
    check('preview feature mounts', false);
    writeReports();
    finish(1);
    return;
  }
  await sleep(400); // let the feature finish wiring its render callback

  // ---- Open two PDFs at once: the reported scenario ----
  await evalIn(win, `(async () => {
    const fx = await require('electron').ipcRenderer.invoke('test:fixtures');
    window.SmartPDF.sharedPdfTabs.openFiles(fx.slice(0, 2).map(f => ({ filePath: f.filePath, data: f.data })));
    return true;
  })()`);

  await waitForTab(win, 'e2e-bravo.pdf', 3, 'second PDF (3 pages) to render');
  let s = await state(win);
  console.log('after opening two PDFs:', JSON.stringify(s));
  check('two tabs are open in the global tab bar', s && s.tabCount === 2, 'tabCount=' + (s && s.tabCount));
  check('viewer shows the SECOND pdf (3 pages), not the first',
    s && s.pagesRendered === 3, 'pages=' + (s && s.pagesRendered));
  check('title label names the second pdf',
    !!(s && s.fileNameLabel.includes('e2e-bravo.pdf')), s && s.fileNameLabel);

  // ---- Click the first tab (2 pages) ----
  const clickedFirst = await clickTab(win, 'e2e-alpha.pdf');
  check('first tab exists in the tab bar', clickedFirst);
  await waitForTab(win, 'e2e-alpha.pdf', 2, 'first PDF (2 pages) after switching');
  s = await state(win);
  console.log('after switching to the first tab:', JSON.stringify(s));
  check('switching tabs shows the FIRST pdf (2 pages)', s && s.pagesRendered === 2,
    'pages=' + (s && s.pagesRendered));
  check('title label follows the active tab',
    !!(s && s.fileNameLabel.includes('e2e-alpha.pdf')), s && s.fileNameLabel);
  check('active tab highlight follows the click',
    !!(s && s.tabLabels.some(t => t.name === 'e2e-alpha.pdf' && t.active)),
    JSON.stringify(s && s.tabLabels));

  // ---- Switch back (the pdfjs doc was disposed, so this is the lazy-reload path) ----
  const clickedSecond = await clickTab(win, 'e2e-bravo.pdf');
  check('second tab exists in the tab bar', clickedSecond);
  await waitForTab(win, 'e2e-bravo.pdf', 3, 'second PDF after switching back');
  s = await state(win);
  console.log('after switching back:', JSON.stringify(s));
  check('switching back shows the SECOND pdf (3 pages)', s && s.pagesRendered === 3,
    'pages=' + (s && s.pagesRendered));
  check('title label follows back to the second pdf',
    !!(s && s.fileNameLabel.includes('e2e-bravo.pdf')), s && s.fileNameLabel);

  // ---- “＋” button in the tab strip, right after the last tab ----
  const addBtnInfo = await evalIn(win, `(() => {
    const strip = document.getElementById('globalTabScroll');
    const bar = document.getElementById('globalTabBar');
    const btn = strip && strip.querySelector('.tab-add-btn');
    if (!btn || !bar) return null;
    const tabs = Array.from(strip.querySelectorAll('.pdf-tab'));
    const last = tabs[tabs.length - 1];
    return {
      visible: getComputedStyle(bar).display !== 'none' && btn.offsetWidth > 0,
      isLastChild: strip.lastElementChild === btn,
      afterLastTab: !!last &&
        btn.getBoundingClientRect().left >= last.getBoundingClientRect().right - 1,
    };
  })()`);
  check('tab strip shows a ＋ (document) button', !!(addBtnInfo && addBtnInfo.visible),
    JSON.stringify(addBtnInfo));
  check('＋ button sits right after the last tab (not pinned to the far right)',
    !!(addBtnInfo && addBtnInfo.isLastChild && addBtnInfo.afterLastTab),
    JSON.stringify(addBtnInfo));

  const clickAddBtn = `(() => {
    const btn = document.querySelector('#globalTabScroll .tab-add-btn');
    if (!btn) return false;
    btn.click();
    return true;
  })()`;

  pendingOpen = [{ filePath: fixtures[2].filePath, data: fixtures[2].data }];
  await evalIn(win, clickAddBtn);
  await waitForTab(win, 'e2e-charlie.pdf', 1, 'third PDF opened from the ＋ button');
  s = await state(win);
  console.log('after clicking the ＋ button:', JSON.stringify(s));
  check('＋ button opens the chosen PDF in its own tab',
    s && s.tabCount === 3 && s.pagesRendered === 1,
    JSON.stringify({ tabCount: s && s.tabCount, pages: s && s.pagesRendered }));

  // ---- ＋ from ANOTHER feature brings the Preview window forward ----
  await evalIn(win, `document.querySelector('.toolbar-nav-btn[data-feature="merge"]').click(); true`);
  await waitFor(win, `!!document.getElementById('merge-pdfDropArea')`, 'Merge feature to mount');
  const onMerge = await evalIn(win, `!!document.getElementById('merge-pdfDropArea')
    && !document.getElementById('preview-pdfPagesScroll')`);
  check('toolbar switching left the Merge feature mounted', onMerge);

  pendingOpen = [{ filePath: fixtures[3].filePath, data: fixtures[3].data }];
  await evalIn(win, clickAddBtn);
  await waitForTab(win, 'e2e-delta.pdf', 4, 'Delta opened from ＋ while on Merge');
  const backInPreview = await evalIn(win, `(() => {
    const nav = document.querySelector('.toolbar-nav-btn[data-feature="preview"]');
    return !!document.getElementById('preview-pdfPagesScroll')
      && !!nav && nav.classList.contains('active')
      && !document.getElementById('merge-pdfDropArea');
  })()`);
  s = await state(win);
  console.log('after clicking ＋ while on Merge:', JSON.stringify(s));
  check('＋ from another feature switches to the Preview window', backInPreview);
  check('＋ from another feature opens the PDF in a tab',
    s && s.tabCount === 4 && s.pagesRendered === 4,
    JSON.stringify({ tabCount: s && s.tabCount, pages: s && s.pagesRendered }));

  // ============================================================
  // Status-bar page-view buttons (Single / Two page, Scrolling)
  // ============================================================
  const VIEW_JS = (prefix) => `(() => {
    const scroll = document.getElementById(${JSON.stringify(prefix)} + '-pdfPagesScroll');
    const el = id => document.getElementById(id);
    const tab = window.SmartPDF.sharedPdfTabs.getActiveTab();
    const visible = Array.from(scroll.querySelectorAll('.pdf-page-wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none')
      .map(w => Number(w.dataset.page));
    const rects = Array.from(scroll.querySelectorAll('.pdf-page-wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none')
      .map(w => {
        const r = w.getBoundingClientRect();
        return { page: Number(w.dataset.page), top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width) };
      });
    const firstCanvas = scroll.querySelector('.pdf-page-wrapper canvas');
    const main = scroll.closest('.feature-main');
    const box = scroll.getBoundingClientRect();
    return {
      rects,
      rowTops: Array.from(scroll.querySelectorAll('.pdf-page-wrapper'))
        .map(w => Math.round(w.getBoundingClientRect().top - box.top)),
      clientHeight: scroll.clientHeight,
      scrollHeight: scroll.scrollHeight,
      mainOverflow: main ? main.scrollHeight - main.clientHeight : -1,
      pageLabel: (el(${JSON.stringify(prefix)} + '-pageInfoBottom') || {}).textContent || '',
      statusLabel: (el('statusPageInfo') || {}).textContent || '',
      zoomLabel: (el('statusZoomLabel') || {}).textContent || '',
      canvasWidth: firstCanvas ? firstCanvas.width : 0,
      scrollTop: Math.round(scroll.scrollTop),
      barVisible: !document.getElementById('globalStatusBar').classList.contains('hidden'),
      btnCount: document.querySelectorAll('.status-bar-right .status-bar-btn').length,
      disabled: ['statusBtnSinglePage', 'statusBtnTwoPage', 'statusBtnScrollToggle']
        .map(id => (el(id) ? el(id).disabled : null)),
      singleActive: el('statusBtnSinglePage').classList.contains('active'),
      twoActive: el('statusBtnTwoPage').classList.contains('active'),
      scrollActive: el('statusBtnScrollToggle').classList.contains('active'),
      scrollTitle: el('statusBtnScrollToggle').title,
      classes: ['pdf-view-mode-single', 'pdf-view-mode-two', 'pdf-no-scroll']
        .filter(c => scroll.classList.contains(c)),
      visiblePages: visible,
      currentPage: tab ? tab.currentPage : 0,
      totalPages: tab ? tab.totalPages : 0,
      storedMode: localStorage.getItem('smartpdf-view-mode'),
      storedScroll: localStorage.getItem('smartpdf-scrolling'),
      storedScale: localStorage.getItem('smartpdf-view-scale'),
    };
  })()`;
  const viewState = (win, prefix = 'preview') => evalIn(win, VIEW_JS(prefix));
  const clickStatusBtn = (win, id) => evalIn(win,
    `(() => { const b = document.getElementById(${JSON.stringify(id)}); if (!b) return false; b.click(); return true; })()`);

  let v = await viewState(win);
  check('status bar shows the three page-view buttons',
    v.barVisible && v.btnCount === 3,
    JSON.stringify({ barVisible: v.barVisible, buttons: v.btnCount }));
  check('page-view buttons are enabled in Preview',
    v.disabled.every(d => d === false), JSON.stringify(v.disabled));

  // Normalise to the default state (the preference is persisted).
  await evalIn(win, `(() => {
    const b = id => document.getElementById(id);
    if (b('statusBtnScrollToggle').classList.contains('active')) b('statusBtnScrollToggle').click();
    if (b('statusBtnSinglePage').classList.contains('active')) b('statusBtnSinglePage').click();
    if (b('statusBtnTwoPage').classList.contains('active')) b('statusBtnTwoPage').click();
    return true;
  })()`);
  await sleep(250);
  v = await viewState(win);
  check('Preview defaults to continuous scrolling',
    v.classes.length === 0 && v.visiblePages.length === v.totalPages,
    JSON.stringify({ classes: v.classes, visible: v.visiblePages }));
  check('Preview: the page viewer owns the scroll area (not the feature pane)',
    v.clientHeight > 80 && v.scrollHeight > v.clientHeight + 100 && v.mainOverflow <= 1,
    JSON.stringify({ clientH: v.clientHeight, scrollH: v.scrollHeight, mainOverflow: v.mainOverflow }));
  check('Preview: pages are stacked one per row',
    v.rowTops.length === v.totalPages && v.rowTops[1] > v.rowTops[0] + 100,
    JSON.stringify(v.rowTops));

  // ---- Single Page View ----
  await clickStatusBtn(win, 'statusBtnSinglePage');
  await sleep(300);
  v = await viewState(win);
  check('Single Page View shows exactly one page',
    v.singleActive && v.visiblePages.length === 1,
    JSON.stringify({ active: v.singleActive, visible: v.visiblePages }));
  check('Single Page View is remembered for the next launch',
    v.storedMode === 'single', 'stored=' + v.storedMode);

  await evalIn(win, `window.SmartPDF.sharedPdfTabs.goToPage(3); true`);
  await sleep(350);
  v = await viewState(win);
  check('Single Page View follows page navigation',
    v.visiblePages.length === 1 && v.visiblePages[0] === 3,
    JSON.stringify({ visible: v.visiblePages, currentPage: v.currentPage }));
  check('the page label follows navigation in Single Page View',
    v.pageLabel === `Page 3 / ${v.totalPages}` && v.statusLabel === `Page 3 / ${v.totalPages}`,
    JSON.stringify({ pageLabel: v.pageLabel, statusLabel: v.statusLabel }));

  // ---- Two Page View ----
  await clickStatusBtn(win, 'statusBtnTwoPage');
  await sleep(300);
  v = await viewState(win);
  check('Two Page View lays the document out as spreads',
    v.twoActive && v.classes.includes('pdf-view-mode-two'),
    JSON.stringify({ active: v.twoActive, classes: v.classes }));
  const row = (p) => v.rects.find(r => r.page === p) || {};
  check('Two Page View pairs the very first two pages (no lone cover row)',
    Math.abs((row(1).top || 0) - (row(2).top || 0)) <= 1
      && row(1).left !== row(2).left
      && row(1).top !== undefined,
    JSON.stringify(v.rects));
  check('Two Page View starts a new row for the next spread',
    row(3).top > row(1).top && row(4).top === row(3).top,
    JSON.stringify(v.rects));
  check('a spread fits inside the viewer pane (Letter page at 100 % zoom)',
    row(1).width > 0 && row(1).width <= row(2).left - row(1).left,
    JSON.stringify(v.rects));

  // ---- Disable Scrolling (two page view) ----
  await clickStatusBtn(win, 'statusBtnScrollToggle');
  await sleep(300);
  v = await viewState(win);
  check('Disable Scrolling leaves only the current spread on screen',
    v.scrollActive && v.visiblePages.join(',') === '3,4',
    JSON.stringify({ visible: v.visiblePages, active: v.scrollActive }));
  check('the scrolling button flips to “Enable Scrolling”',
    v.scrollTitle === 'Enable Scrolling', 'title=' + v.scrollTitle);
  check('Disable Scrolling stops the Preview pane from scrolling',
    v.mainOverflow <= 1, 'mainOverflow=' + v.mainOverflow);

  // ---- Single Page View with scrolling off ----
  await clickStatusBtn(win, 'statusBtnSinglePage');
  await sleep(200);
  await evalIn(win, `window.SmartPDF.sharedPdfTabs.goToPage(3); true`);
  await sleep(350);
  v = await viewState(win);
  check('Single Page View with scrolling off shows only the current page',
    v.visiblePages.join(',') === '3',
    JSON.stringify({ visible: v.visiblePages, currentPage: v.currentPage }));

  // ---- A zoomed-in page stays reachable with scrolling disabled ----
  await clickStatusBtn(win, 'statusBtnActualSize');
  await sleep(450);
  await clickStatusBtn(win, 'statusBtnZoomIn');
  await sleep(500);
  await clickStatusBtn(win, 'statusBtnZoomIn');
  await sleep(700);
  v = await viewState(win);
  check('a zoomed-in page stays scrollable with scrolling disabled',
    v.scrollActive && v.scrollHeight > v.clientHeight + 20,
    JSON.stringify({ scrollH: v.scrollHeight, clientH: v.clientHeight }));
  await clickStatusBtn(win, 'statusBtnActualSize');
  await sleep(450);

  // ---- Back to normal ----
  await evalIn(win, `(() => {
    const b = id => document.getElementById(id);
    if (b('statusBtnScrollToggle').classList.contains('active')) b('statusBtnScrollToggle').click();
    if (b('statusBtnSinglePage').classList.contains('active')) b('statusBtnSinglePage').click();
    return true;
  })()`);
  await sleep(300);
  v = await viewState(win);
  check('turning the modes off restores the continuous view',
    v.classes.length === 0 && v.visiblePages.length === v.totalPages,
    JSON.stringify({ classes: v.classes, visible: v.visiblePages.length }));
  check('the scrolling state is remembered as enabled',
    v.storedScroll === 'true', 'stored=' + v.storedScroll);

  // ---- File ▸ Open PDF… (menu IPC) adds another tab ----
  pendingOpen = [{ filePath: fixtures[4].filePath, data: fixtures[4].data }];
  win.webContents.send('menu:open-pdf');
  await waitForTab(win, 'e2e-echo.pdf', 5, 'fifth PDF opened from File ▸ Open PDF…');
  s = await state(win);
  console.log('after File ▸ Open PDF…:', JSON.stringify(s));
  check('File ▸ Open PDF… adds a tab for the selected PDF',
    s && s.tabCount === 5 && s.pagesRendered === 5,
    JSON.stringify({ tabCount: s && s.tabCount, pages: s && s.pagesRendered }));

  // ---- File ▸ Close Tab closes only the active tab ----
  win.webContents.send('menu:close-tab');
  await waitFor(win, `(() => {
    const t = window.SmartPDF && window.SmartPDF.sharedPdfTabs;
    return !!t && t.getTabCount() === 4;
  })()`, 'Close Tab to drop the active tab');
  s = await state(win);
  console.log('after File ▸ Close Tab:', JSON.stringify(s));
  check('Close Tab removes the active tab only', s && s.tabCount === 4,
    'tabCount=' + (s && s.tabCount));

  // ---- Re-opening an already-open PDF focuses its tab (no duplicate) ----
  await clickTab(win, 'e2e-charlie.pdf');
  await waitForTab(win, 'e2e-charlie.pdf', 1, 'charlie tab before the dedupe check');
  pendingOpen = [{ filePath: fixtures[0].filePath, data: fixtures[0].data }];
  win.webContents.send('menu:open-pdf');
  await waitForTab(win, 'e2e-alpha.pdf', 2, 'alpha to be focused instead of duplicated');
  s = await state(win);
  console.log('after re-opening an already-open PDF:', JSON.stringify(s));
  check('re-opening an open PDF focuses its tab instead of duplicating it',
    s && s.tabCount === 4 && s.activeName === 'e2e-alpha.pdf',
    JSON.stringify({ tabCount: s && s.tabCount, active: s && s.activeName }));

  // ============================================================
  // The status bar drives EVERY viewer feature
  // (eSign → Compress → Merge → Split → Convert)
  // ============================================================
  await clickTab(win, 'e2e-delta.pdf');
  await waitForTab(win, 'e2e-delta.pdf', 4, 'delta (4 pages) before the cross-feature run');

  const FEATURES = [
    { key: 'esign', label: 'eSign' },
    { key: 'compress', label: 'Compress' },
    { key: 'merge', label: 'Merge' },
    { key: 'split', label: 'Split' },
    { key: 'convert', label: 'Convert' },
  ];

  let previousFeature = null;
  for (const f of FEATURES) {
    await evalIn(win, `document.querySelector('.toolbar-nav-btn[data-feature="${f.key}"]').click(); true`);
    const mounted = await waitFor(win, `!!document.getElementById('${f.key}-pdfPagesScroll')
      && document.querySelectorAll('#${f.key}-pdfPagesScroll .pdf-page-wrapper').length === 4`,
      `${f.label} viewer to render the 4-page document`);
    check(`${f.label}: the shared viewer renders the open document`, mounted);
    if (!mounted) continue;
    await sleep(300);

    // Reset to page 1 so every feature starts from the same place
    await evalIn(win, `window.SmartPDF.sharedPdfTabs.goToPage(1); true`);
    await sleep(250);

    let vs = await viewState(win, f.key);
    check(`${f.label}: the status bar is visible`, vs.barVisible);
    check(`${f.label}: zoom, fit and page-view buttons are enabled`,
      vs.disabled.every(d => d === false), JSON.stringify(vs.disabled));
    check(`${f.label}: the counter shows the open document`,
      vs.statusLabel === `Page ${vs.currentPage} / ${vs.totalPages}` && vs.totalPages === 4,
      JSON.stringify({ status: vs.statusLabel, total: vs.totalPages }));

    if (previousFeature) {
      check(`${f.label}: opens in the page-view mode chosen in ${previousFeature}`,
        vs.twoActive && vs.classes.includes('pdf-view-mode-two') && vs.scrollActive,
        JSON.stringify({ two: vs.twoActive, classes: vs.classes, scroll: vs.scrollActive }));
    }

    // ---- Back to continuous: the page viewer itself must be the scroller ----
    await evalIn(win, `(() => {
      const b = id => document.getElementById(id);
      if (b('statusBtnTwoPage').classList.contains('active')) b('statusBtnTwoPage').click();
      if (b('statusBtnSinglePage').classList.contains('active')) b('statusBtnSinglePage').click();
      if (b('statusBtnScrollToggle').classList.contains('active')) b('statusBtnScrollToggle').click();
      return true;
    })()`);
    await sleep(450);
    const cont = await viewState(win, f.key);
    check(`${f.label}: the page viewer owns the scroll area (not the feature pane)`,
      cont.clientHeight > 80 && cont.scrollHeight > cont.clientHeight + 100 && cont.mainOverflow <= 1,
      JSON.stringify({ clientH: cont.clientHeight, scrollH: cont.scrollHeight, mainOverflow: cont.mainOverflow }));
    check(`${f.label}: pages are stacked one per row`,
      cont.rowTops.length === 4 && cont.rowTops[1] > cont.rowTops[0] + 100,
      JSON.stringify(cont.rowTops));
    vs = cont;

    // ---- Two Page View + Disable Scrolling → one spread on screen ----
    if (!vs.twoActive) { await clickStatusBtn(win, 'statusBtnTwoPage'); await sleep(350); }
    await evalIn(win, `(() => {
      const b = document.getElementById('statusBtnScrollToggle');
      if (!b.classList.contains('active')) b.click();
      return true;
    })()`);
    await sleep(350);
    vs = await viewState(win, f.key);
    check(`${f.label}: Two Page View pairs the first spread side by side`,
      vs.classes.includes('pdf-view-mode-two') && vs.visiblePages.join(',') === '1,2',
      JSON.stringify({ classes: vs.classes, visible: vs.visiblePages }));
    check(`${f.label}: Disable Scrolling leaves only that spread on screen`,
      vs.scrollActive && vs.classes.includes('pdf-no-scroll') && vs.visiblePages.length === 2,
      JSON.stringify({ active: vs.scrollActive, classes: vs.classes }));
    check(`${f.label}: Disable Scrolling stops the feature pane from scrolling`,
      vs.mainOverflow <= 1, 'mainOverflow=' + vs.mainOverflow);

    previousFeature = f.label;

    // ---- Actual Size first, so the zoom steps are deterministic ----
    await clickStatusBtn(win, 'statusBtnActualSize');
    await sleep(450);
    vs = await viewState(win, f.key);
    check(`${f.label}: Actual Size is 100 %`,
      vs.zoomLabel === '100%' && vs.storedScale === '1', 'label=' + vs.zoomLabel);

    // ---- Zoom in place (canvas must actually grow) ----
    const widthBeforeZoom = vs.canvasWidth;
    await clickStatusBtn(win, 'statusBtnZoomIn');
    await sleep(450);
    vs = await viewState(win, f.key);
    check(`${f.label}: the + button zooms to 125 %`,
      vs.zoomLabel === '125%', 'label=' + vs.zoomLabel);
    check(`${f.label}: the rendered page grows with the zoom`,
      vs.canvasWidth > widthBeforeZoom, `${widthBeforeZoom} → ${vs.canvasWidth}`);
    check(`${f.label}: the zoom level is persisted`,
      vs.storedScale === '1.25', 'stored=' + vs.storedScale);

    // ---- Fit Page ----
    await clickStatusBtn(win, 'statusBtnFitPage');
    await sleep(450);
    const fitted = await viewState(win, f.key);
    check(`${f.label}: Fit Page refits the page in the pane`,
      fitted.zoomLabel !== '125%' && fitted.canvasWidth > 0,
      JSON.stringify({ label: fitted.zoomLabel, canvas: fitted.canvasWidth }));

    // ---- Status-bar page stepping is spread-aware ----
    await clickStatusBtn(win, 'statusBtnNextPage');
    await sleep(400);
    vs = await viewState(win, f.key);
    check(`${f.label}: next steps a whole spread (1-2 → 3-4)`,
      vs.currentPage === 3 && vs.statusLabel === 'Page 3 / 4' && vs.visiblePages.join(',') === '3,4',
      JSON.stringify({ page: vs.currentPage, label: vs.statusLabel, visible: vs.visiblePages }));

    await clickStatusBtn(win, 'statusBtnPrevPage');
    await sleep(400);
    vs = await viewState(win, f.key);
    check(`${f.label}: previous steps back to the first spread`,
      vs.currentPage === 1 && vs.visiblePages.join(',') === '1,2',
      JSON.stringify({ page: vs.currentPage, visible: vs.visiblePages }));

    // ---- Persistence is app-wide, not per feature ----
    check(`${f.label}: the page-view mode is stored under the shared key`,
      vs.storedMode === 'two' && vs.storedScroll === 'false',
      JSON.stringify({ mode: vs.storedMode, scroll: vs.storedScroll }));
  }

  // Back to continuous / scrolling for a clean end state
  await evalIn(win, `(() => {
    const b = id => document.getElementById(id);
    if (b('statusBtnScrollToggle').classList.contains('active')) b('statusBtnScrollToggle').click();
    if (b('statusBtnTwoPage').classList.contains('active')) b('statusBtnTwoPage').click();
    return true;
  })()`);
  await sleep(300);
  const endState = await viewState(win, 'convert');
  check('turning the modes off restores the continuous view in the last feature',
    endState.classes.length === 0 && endState.visiblePages.length === 4,
    JSON.stringify({ classes: endState.classes, visible: endState.visiblePages }));

  const failed = writeReports();
  for (const r of results) {
    console.log(`[${r.pass ? 'PASS' : 'FAIL'}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  }
  console.log(`\n${results.length - failed}/${results.length} tab-switch checks passed`);
  finish(failed === 0 ? 0 : 1);
});
