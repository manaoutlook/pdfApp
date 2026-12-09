// ============================================================
// SmartPDF test fixture — tab switching in ContinuousPdfViewer
// ------------------------------------------------------------
// Regression guard for: "when two PDFs are opened, only one is
// visible and switching tabs keeps showing the same PDF".
//
// Root cause was every feature deciding whether to re-render with
// `pdfViewer.getPageWrappers().size === 0`, which stays non-zero
// after the first PDF renders, so the container kept the previous
// PDF's pages forever. The viewer now tracks `renderedTabId`
// (`isRenderedFor(tab)`) and tokens in-flight renders so a stale
// render cannot repopulate the container.
//
// Runs inside an Electron renderer with a fake pdfjs document —
// no real PDF bytes needed. Reports to tests/run-viewer.js.
// ============================================================

const { ipcRenderer } = require('electron');

const results = [];

function check(name, pass, detail) {
  results.push({ name, pass: !!pass, detail: detail || '' });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * Minimal stand-in for a pdfjs PDFDocumentProxy: `getPage` resolves
 * after `delayMs`, and every page reports a viewport + no-op render.
 */
function makeDoc(numPages, delayMs, label) {
  return {
    label,
    numPages,
    getPage() {
      return sleep(delayMs).then(() => ({
        getViewport(opts) {
          return { width: 100 * (opts.scale || 1), height: 200 * (opts.scale || 1) };
        },
        render() { return { promise: Promise.resolve() }; },
      }));
    },
  };
}

/** Minimal stand-in for a PdfTabs tab object. */
function makeTab(id, numPages, delayMs, label) {
  return {
    id,
    filePath: '/' + label + '.pdf',
    fileName: label + '.pdf',
    pdfDoc: makeDoc(numPages, delayMs, label),
    totalPages: numPages,
    currentPage: 1,
    data: {},
    dirty: false,
    disposed: false,
  };
}

(async () => {
  try {
    const container = document.getElementById('container');
    const Viewer = window.SmartPDF.ContinuousPdfViewer;
    const viewer = new Viewer({ scrollContainerEl: container, scale: 1 });

    const tabA = makeTab(1, 3, 0, 'A');
    const tabB = makeTab(2, 2, 0, 'B');

    // ---------- First PDF ----------
    await viewer.renderAllPages(tabA);
    check('renders all 3 pages of the first tab', container.children.length === 3,
      'children=' + container.children.length);
    check('isRenderedFor(first tab) === true', viewer.isRenderedFor(tabA) === true);
    check('isRenderedFor(second tab) === false while the first is shown',
      viewer.isRenderedFor(tabB) === false);

    // ---------- Second PDF opened (becomes the active tab) ----------
    // This mirrors the feature render callback after the fix.
    if (!viewer.isRenderedFor(tabB)) await viewer.renderAllPages(tabB);
    check('switching tabs re-renders the viewer (2 pages, not 3)',
      container.children.length === 2, 'children=' + container.children.length);
    check('isRenderedFor(second tab) === true after switch', viewer.isRenderedFor(tabB) === true);
    check('isRenderedFor(first tab) === false after switch', viewer.isRenderedFor(tabA) === false);
    check('page wrapper map matches the visible tab', viewer.pageWrappers.size === 2,
      'map=' + viewer.pageWrappers.size);
    check('per-tab page position is preserved across switches', tabA.currentPage === 1);

    // ---------- Switch back (PdfTabs lazily reloads the disposed doc) ----------
    tabA.pdfDoc = makeDoc(3, 0, 'A-reloaded');
    await viewer.renderAllPages(tabA);
    check('switching back shows the first tab again (3 pages)',
      container.children.length === 3, 'children=' + container.children.length);
    check('isRenderedFor(first tab) === true after switching back',
      viewer.isRenderedFor(tabA) === true);

    // ---------- Rapid switch: a slow render must not hijack the container ----------
    const slowTab = makeTab(3, 5, 25, 'Slow');
    const fastTab = makeTab(4, 2, 1, 'Fast');
    const slowRender = viewer.renderAllPages(slowTab);
    await sleep(40);                            // slow render is mid-way
    const fastRender = viewer.renderAllPages(fastTab);
    await Promise.all([slowRender, fastRender]);
    await sleep(120);                           // let stray async work settle
    check('superseded render does not take over renderedTabId',
      viewer.renderedTabId === fastTab.id,
      'renderedTabId=' + viewer.renderedTabId + ' expected=' + fastTab.id);
    check('superseded render leaks no pages into the container',
      container.children.length === 2, 'children=' + container.children.length);
    check('page wrapper map belongs to the newest render',
      viewer.pageWrappers.size === 2, 'map=' + viewer.pageWrappers.size);

    // ---------- clearAllPages resets state ----------
    viewer.clearAllPages();
    check('clearAllPages empties the container', container.children.length === 0);
    check('clearAllPages resets renderedTabId', viewer.renderedTabId === null);
    check('isRenderedFor(null) === false', viewer.isRenderedFor(null) === false);

    // ---------- Lazily loading tab: viewer must not keep the old PDF visible ----------
    const loadingTab = { id: 99, pdfDoc: null, totalPages: 0, currentPage: 1, disposed: false };
    if (!loadingTab.pdfDoc) viewer.clearAllPages();
    check('a lazily loading tab leaves an empty viewer (no stale pages)',
      container.children.length === 0);

    // ============================================================
    // Page-view modes — Single Page View / Two Page View / Scrolling
    // (status-bar buttons added to Preview)
    // ============================================================
    const visiblePages = () => Array.from(container.children)
      .filter(el => window.getComputedStyle(el).display !== 'none')
      .map(el => Number(el.dataset.page));

    const viewTab = makeTab(7, 5, 0, 'ViewMode');
    viewTab.currentPage = 1;
    const fakeTabs = { getActiveTab: () => viewTab };
    const pageChanges = [];
    const vmViewer = new Viewer({
      scrollContainerEl: container,
      pdfTabs: fakeTabs,
      scale: 1,
      onPageChange: (pageNum) => pageChanges.push(pageNum),
    });
    await vmViewer.renderAllPages(viewTab);

    check('viewer defaults to continuous scrolling',
      vmViewer.getViewMode() === 'continuous' && vmViewer.isScrollingEnabled() === true,
      `mode=${vmViewer.getViewMode()} scrolling=${vmViewer.isScrollingEnabled()}`);
    check('continuous mode keeps all 5 pages visible',
      visiblePages().length === 5, 'visible=' + visiblePages().join(','));

    // ---------- Single Page View ----------
    vmViewer.setViewMode('single');
    await sleep(20);
    check('single page view shows exactly one page',
      visiblePages().length === 1, 'visible=' + visiblePages().join(','));
    check('single page view shows the current page',
      visiblePages()[0] === 1, 'visible=' + visiblePages().join(','));
    check('single page view marks the container',
      container.classList.contains('pdf-view-mode-single'));

    vmViewer.goToPage(4);
    await sleep(20);
    check('single page view follows page navigation',
      visiblePages().length === 1 && visiblePages()[0] === 4,
      'visible=' + visiblePages().join(','));
    check('explicit navigation notifies listeners (status bar / page label)',
      pageChanges[pageChanges.length - 1] === 4,
      'changes=' + pageChanges.join(','));

    // ---------- Two Page View ----------
    vmViewer.setViewMode('two');
    await sleep(20);
    check('two page view marks the container',
      container.classList.contains('pdf-view-mode-two'));
    check('two page view keeps the document scrollable while scrolling is on',
      visiblePages().length === 5, 'visible=' + visiblePages().join(','));

    // ---------- Two Page View + scrolling disabled ----------
    vmViewer.setScrollingEnabled(false);
    viewTab.currentPage = 3;
    vmViewer.scrollToPage(3, false);
    await sleep(20);
    check('two page view with scrolling off shows only the 3-4 spread',
      visiblePages().join(',') === '3,4', 'visible=' + visiblePages().join(','));
    check('disabling scrolling marks the container',
      container.classList.contains('pdf-no-scroll'));
    const rectOf = (p) => container
      .querySelector(`.pdf-page-wrapper[data-page="${p}"]`).getBoundingClientRect();
    const r3 = rectOf(3);
    const r4 = rectOf(4);
    check('the spread is laid out side by side (not stacked)',
      Math.abs(r3.top - r4.top) <= 1 && r3.left !== r4.left,
      `p3=${Math.round(r3.left)},${Math.round(r3.top)} p4=${Math.round(r4.left)},${Math.round(r4.top)}`);

    viewTab.currentPage = 1;
    vmViewer.scrollToPage(1, false);
    await sleep(20);
    check('the first page is paired with page 2 (no lone cover page)',
      visiblePages().join(',') === '1,2', 'visible=' + visiblePages().join(','));
    check('the first spread is not marked as a lone page',
      !container.classList.contains('pdf-single-visible'));
    check('the first spread is laid out side by side too',
      Math.abs(rectOf(1).top - rectOf(2).top) <= 1 && rectOf(1).left !== rectOf(2).left,
      `p1=${Math.round(rectOf(1).left)},${Math.round(rectOf(1).top)} p2=${Math.round(rectOf(2).left)},${Math.round(rectOf(2).top)}`);

    viewTab.currentPage = 5;
    vmViewer.scrollToPage(5, false);
    await sleep(20);
    check('an odd page count leaves only the last page in its row',
      visiblePages().join(',') === '5', 'visible=' + visiblePages().join(','));
    check('that lone last page spans the spread grid so it stays centred',
      container.classList.contains('pdf-single-visible'));

    // ---------- Spread-by-spread navigation ----------
    viewTab.currentPage = 1;
    vmViewer.scrollToPage(1, false);
    await sleep(20);
    vmViewer.nextPage();
    await sleep(20);
    check('next page advances a full spread in two page view',
      viewTab.currentPage === 3, 'currentPage=' + viewTab.currentPage);
    check('the next spread hides the previous pages',
      visiblePages().join(',') === '3,4', 'visible=' + visiblePages().join(','));
    vmViewer.prevPage();
    await sleep(20);
    check('previous page steps back a full spread',
      viewTab.currentPage === 1, 'currentPage=' + viewTab.currentPage);
    check('stepping back shows the first pair again',
      visiblePages().join(',') === '1,2', 'visible=' + visiblePages().join(','));

    // ---------- Back to continuous scrolling ----------
    vmViewer.setViewMode('continuous');
    vmViewer.setScrollingEnabled(true);
    await sleep(20);
    check('returning to continuous mode restores all pages',
      visiblePages().length === 5, 'visible=' + visiblePages().join(','));
    check('container classes are cleared in continuous mode',
      !container.classList.contains('pdf-view-mode-single')
      && !container.classList.contains('pdf-view-mode-two')
      && !container.classList.contains('pdf-no-scroll'));

    vmViewer.destroy();

    // ============================================================
    // DocumentControls — the shared status-bar behaviour used by every
    // viewer feature (Preview, eSign, Compress, Merge, Split, Convert).
    // Drives the real StatusBar so the whole button chain is covered.
    // ============================================================
    const DC = window.SmartPDF.DocumentControls;
    check('DocumentControls module is loaded', typeof DC === 'function');

    const PREFS = ['smartpdf-view-mode', 'smartpdf-scrolling', 'smartpdf-view-scale',
      'smartpdf-zoom-mode', 'smartpdf-preview-view-mode', 'smartpdf-preview-scrolling'];
    PREFS.forEach((k) => localStorage.removeItem(k));

    const featureMain = document.getElementById('featureMain');
    const statusBar = new window.SmartPDF.StatusBar();
    const barEl = document.getElementById('globalStatusBar');

    const dcPane = document.createElement('div');
    dcPane.className = 'pdf-pages-scroll';
    dcPane.style.height = '400px';
    featureMain.appendChild(dcPane);

    const dcTab = makeTab(11, 4, 0, 'Controls');
    let activeTab = dcTab;
    const dcViewer = new Viewer({
      scrollContainerEl: dcPane,
      pdfTabs: { getActiveTab: () => activeTab },
      scale: 1,
    });
    await dcViewer.renderAllPages(dcTab);

    const dc = new DC({
      viewer: dcViewer,
      statusBar: statusBar,
      getTab: () => activeTab,
      featureMain: featureMain,
      initialScale: 1,
    });

    // Exactly the wiring main.js does
    statusBar.onZoomChange = (scale, mode) => window.SmartPDF.onGlobalZoomChange(scale, mode);
    statusBar.onViewModeChange = (mode) => window.SmartPDF.onGlobalViewModeChange(mode);
    statusBar.onScrollToggle = (enabled) => window.SmartPDF.onGlobalScrollToggle(enabled);

    dc.syncStatusBar();
    check('with a tab open the status bar is visible', !barEl.classList.contains('hidden'));
    check('page counter reflects the active tab',
      document.getElementById('statusPageInfo').textContent === 'Page 1 / 4',
      'text=' + document.getElementById('statusPageInfo').textContent);
    check('zoom / fit / page-view controls are enabled',
      !document.getElementById('statusBtnZoomIn').disabled
      && !document.getElementById('statusBtnFitPage').disabled
      && !document.getElementById('statusBtnTwoPage').disabled
      && !document.getElementById('statusBtnScrollToggle').disabled);
    check('the global handlers are registered by the module',
      typeof window.SmartPDF.onGlobalZoomChange === 'function'
      && typeof window.SmartPDF.onGlobalViewModeChange === 'function'
      && typeof window.SmartPDF.onGlobalScrollToggle === 'function'
      && typeof window.SmartPDF.onGlobalPageStep === 'function');

    // ---------- Zoom ----------
    document.getElementById('statusBtnZoomIn').click();      // 100 % → 125 %
    await sleep(10);
    check('the status-bar + button zooms the viewer',
      Math.round(dcViewer.scale * 100) === 125, 'scale=' + dcViewer.scale);
    check('the zoom label follows the viewer', dc.getState().scale === 1.25);
    check('zoom is persisted for the next feature / session',
      localStorage.getItem('smartpdf-view-scale') === '1.25'
      && localStorage.getItem('smartpdf-zoom-mode') === 'custom',
      'scale=' + localStorage.getItem('smartpdf-view-scale'));

    document.getElementById('statusBtnZoomOut').click();     // back to 100 %
    await sleep(10);
    check('the status-bar - button zooms back out',
      Math.round(dcViewer.scale * 100) === 100, 'scale=' + dcViewer.scale);

    // Ctrl/Cmd + wheel on the feature pane (same handler in every feature)
    featureMain.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, ctrlKey: true, bubbles: true, cancelable: true }));
    await sleep(10);
    check('Ctrl/Cmd + wheel zooms in', Math.round(dcViewer.scale * 100) === 125,
      'scale=' + dcViewer.scale);

    // ---------- Fit ----------
    dc.applyViewMode('continuous');
    await dc.applyFit('fitWidth');
    const fitWidthContinuous = dc.getState().scale;
    await dc.applyFit('fitPage');
    check('Fit Width fills the pane wider than Fit Page',
      fitWidthContinuous > dc.getState().scale,
      `fitWidth=${fitWidthContinuous.toFixed(3)} fitPage=${dc.getState().scale.toFixed(3)}`);

    dc.applyViewMode('two');
    await dc.applyFit('fitWidth');
    const fitWidthTwoPage = dc.getState().scale;
    check('Fit Width halves each page in Two Page View',
      fitWidthTwoPage < fitWidthContinuous * 0.6 && fitWidthTwoPage > fitWidthContinuous * 0.4,
      `two=${fitWidthTwoPage.toFixed(3)} continuous=${fitWidthContinuous.toFixed(3)}`);
    check('the two-page fit mode is persisted as a fit (not a custom scale)',
      localStorage.getItem('smartpdf-zoom-mode') === 'fitWidth',
      'mode=' + localStorage.getItem('smartpdf-zoom-mode'));

    await dc.applyFit('actual');
    check('Actual Size is 100 %', Math.round(dcViewer.scale * 100) === 100,
      'scale=' + dcViewer.scale);

    // ---------- Page-view mode + scrolling ----------
    dc.applyViewMode('two');
    check('Two Page View is applied to the viewer', dcViewer.getViewMode() === 'two');
    check('Two Page View is reflected and persisted',
      statusBar.getViewMode() === 'two' && localStorage.getItem('smartpdf-view-mode') === 'two');

    dc.applyScrollingEnabled(false);
    await sleep(20);
    check('Disable Scrolling is applied to the viewer',
      dcViewer.isScrollingEnabled() === false && dcPane.classList.contains('pdf-no-scroll'));
    check('Disable Scrolling is reflected and persisted',
      statusBar.isScrollingEnabled() === false && localStorage.getItem('smartpdf-scrolling') === 'false');

    // ---------- Spread-aware page stepping ----------
    dcViewer.scrollToPage(1, false);
    await sleep(20);
    check('the global page step is spread-aware',
      window.SmartPDF.onGlobalPageStep('next') === true && dcTab.currentPage === 3,
      'currentPage=' + dcTab.currentPage);
    check('the status bar counter follows a page step',
      document.getElementById('statusPageInfo').textContent === 'Page 3 / 4',
      'text=' + document.getElementById('statusPageInfo').textContent);
    check('stepping back returns to the first spread',
      window.SmartPDF.onGlobalPageStep('prev') === true && dcTab.currentPage === 1,
      'currentPage=' + dcTab.currentPage);

    document.getElementById('statusBtnNextPage').click();
    await sleep(20);
    check('the status-bar next button steps a spread',
      dcTab.currentPage === 3, 'currentPage=' + dcTab.currentPage);

    // ---------- Empty state (no document → no stale counter) ----------
    activeTab = null;
    dc.refreshForTab(null);
    check('without a document the status bar is hidden', barEl.classList.contains('hidden'));
    check('without a document the counter is cleared, not stale',
      document.getElementById('statusPageInfo').textContent === 'Page — / —',
      'text=' + document.getElementById('statusPageInfo').textContent);
    check('without a document every control is disabled',
      document.getElementById('statusBtnZoomIn').disabled
      && document.getElementById('statusBtnFitPage').disabled
      && document.getElementById('statusBtnTwoPage').disabled
      && document.getElementById('statusBtnScrollToggle').disabled);

    // ---------- Preferences restored by a fresh instance (new feature) ----------
    localStorage.setItem('smartpdf-view-scale', '1.5');
    localStorage.setItem('smartpdf-zoom-mode', 'custom');
    localStorage.setItem('smartpdf-view-mode', 'single');
    localStorage.setItem('smartpdf-scrolling', 'false');
    const otherPane = document.createElement('div');
    otherPane.className = 'pdf-pages-scroll';
    featureMain.appendChild(otherPane);
    const otherViewer = new Viewer({ scrollContainerEl: otherPane, pdfTabs: { getActiveTab: () => null }, scale: 1 });
    const otherStatusBar = new window.SmartPDF.StatusBar();
    const other = new DC({ viewer: otherViewer, statusBar: otherStatusBar, getTab: () => null, featureMain, initialScale: 1 });
    const restored = other.getState();
    check('a new feature instance restores the persisted zoom / view mode / scrolling',
      restored.scale === 1.5 && restored.viewMode === 'single' && restored.scrollingEnabled === false,
      JSON.stringify(restored));
    check('a new instance takes over the global handlers',
      window.SmartPDF.onGlobalZoomChange === other._zoomHandler);

    // Legacy Preview-only keys still seed the shared preferences
    PREFS.forEach((k) => localStorage.removeItem(k));
    localStorage.setItem('smartpdf-preview-view-mode', 'two');
    localStorage.setItem('smartpdf-preview-scrolling', 'false');
    const legacy = new DC({ viewer: null, statusBar: null, getTab: () => null, featureMain: null });
    const legacyState = legacy.getState();
    check('legacy smartpdf-preview-* preferences are honoured as a fallback',
      legacyState.viewMode === 'two' && legacyState.scrollingEnabled === false,
      JSON.stringify(legacyState));

    legacy.destroy();
    other.destroy();
    check('destroy() unregisters the global handlers',
      window.SmartPDF.onGlobalZoomChange === null
      && window.SmartPDF.onGlobalViewModeChange === null
      && window.SmartPDF.onGlobalScrollToggle === null
      && window.SmartPDF.onGlobalPageStep === null
      && window.SmartPDF.documentControls === null);
    otherViewer.destroy();
    dc.destroy();
    dcViewer.destroy();
    PREFS.forEach((k) => localStorage.removeItem(k));

    ipcRenderer.send('viewer-results', results);
  } catch (err) {
    ipcRenderer.send('viewer-results', [{
      name: 'harness crashed',
      pass: false,
      detail: String((err && err.stack) || err),
    }]);
  }
})();
