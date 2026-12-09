// ============================================================
// SmartPDF - Preview PDF Feature
// Uses the shared PdfTabs singleton and ContinuousPdfViewer.
// PDFs persist across features via the global tab bar.
// ============================================================

(function () {
  'use strict';

  const { ipcRenderer } = require('electron');

  // ============================================================
  // Zoom / page-view state
  // The behaviour lives in the shared DocumentControls module; Preview
  // keeps a copy of the scale only for its own sidebar label.
  // ============================================================
  const DEFAULT_SCALE = 1.0;

  const RECENT_FILES_STORAGE_KEY = 'smartpdf-preview-recent-files';
  const MAX_RECENT_FILES = 20;

  // ============================================================
  // State
  // ============================================================
  let pdfTabs = null;      // Shared singleton from window.SmartPDF.sharedPdfTabs
  let pdfViewer = null;    // ContinuousPdfViewer instance
  let recentFiles = [];
  let scale = DEFAULT_SCALE;
  let statusBar = null;    // Shared singleton from window.SmartPDF.sharedStatusBar
  let docControls = null;  // window.SmartPDF.DocumentControls (status bar behaviour)
  // True while a document tab is open — the Recent Files list is only a
  // helper for the empty state, so it is hidden as soon as a PDF is shown.
  let hasOpenTab = false;

  function getStatusBar() {
    return window.SmartPDF && window.SmartPDF.sharedStatusBar ? window.SmartPDF.sharedStatusBar : null;
  }

  // ============================================================
  // DOM References
  // ============================================================
  let dom = {};

  function cacheDom() {
    dom = {
      pdfDropArea:       document.getElementById('preview-pdfDropArea'),
      pdfPageContainer:  document.getElementById('preview-pdfPageContainer'),
      pdfPagesScroll:    document.getElementById('preview-pdfPagesScroll'),
      pageInfoBottom:    document.getElementById('preview-pageInfoBottom'),
      fileName:          document.getElementById('preview-fileName'),
      openPdfBtn:        document.getElementById('preview-openPdfBtn'),
      // Recent files
      recentSection:     document.getElementById('preview-recentSection'),
      recentList:        document.getElementById('preview-recentList'),
      recentClear:       document.getElementById('preview-recentClear'),
      // Sidebar info
      infoFileName:      document.getElementById('preview-infoFileName'),
      infoPages:         document.getElementById('preview-infoPages'),
      infoCurrentPage:   document.getElementById('preview-infoCurrentPage'),
      infoZoom:          document.getElementById('preview-infoZoom'),
    };
  }

  // ============================================================
  // Shared PdfTabs — use the global singleton
  // ============================================================
  function getPdfTabs() {
    return window.SmartPDF && window.SmartPDF.sharedPdfTabs ? window.SmartPDF.sharedPdfTabs : null;
  }

  function getActiveTab() {
    return pdfTabs ? pdfTabs.getActiveTab() : null;
  }

  // ============================================================
  // Continuous Pdf Viewer
  // ============================================================
  function initPdfViewer() {
    if (!window.SmartPDF || !window.SmartPDF.ContinuousPdfViewer) return;
    const ContinuousPdfViewer = window.SmartPDF.ContinuousPdfViewer;
    pdfViewer = new ContinuousPdfViewer({
      scrollContainerEl: dom.pdfPagesScroll,
      pdfTabs: pdfTabs,
      scale: scale,
      onPageChange: onPageChanged,
    });
  }

  function onPageChanged(pageNum, tab) {
    updateTabInfo(tab);
    updateSidebarInfo(tab);
    if (typeof window.SmartPDF.updatePageNavSidebar === 'function') {
      window.SmartPDF.updatePageNavSidebar();
    }
  }

  function updateTabInfo(tab) {
    dom.pageInfoBottom.textContent = `Page ${tab.currentPage} / ${tab.totalPages}`;
    dom.fileName.textContent = `📄 ${tab.fileName}`;
    // Reflection onto the shared status bar is handled by DocumentControls.
    if (docControls) docControls.syncStatusBar();
  }

  // ============================================================
  // Status bar / page-view controls — shared DocumentControls module
  // (zoom, fit, single/two page, scrolling, persistence)
  // ============================================================
  function createDocumentControls() {
    if (!window.SmartPDF || typeof window.SmartPDF.DocumentControls !== 'function') {
      console.warn('[preview] DocumentControls module unavailable — status bar stays disabled');
      return;
    }

    docControls = new window.SmartPDF.DocumentControls({
      viewer: pdfViewer,
      statusBar: statusBar,
      getTab: getActiveTab,
      featureMain: document.querySelector('.feature-main'),
      initialScale: DEFAULT_SCALE,
      onScaleChange: (newScale) => {
        scale = newScale;
        updateZoomLabel();
      },
      onPageChange: (tab) => {
        if (tab) updateSidebarInfo(tab);
        if (typeof window.SmartPDF.updatePageNavSidebar === 'function') {
          window.SmartPDF.updatePageNavSidebar();
        }
      },
    });

    // The module may restore a persisted scale (or a fit) — mirror it locally
    scale = docControls.getState().scale;
    updateZoomLabel();
  }

  // ============================================================
  // Recent Files
  // ============================================================
  function loadRecentFiles() {
    try {
      const raw = localStorage.getItem(RECENT_FILES_STORAGE_KEY);
      recentFiles = raw ? JSON.parse(raw) : [];
    } catch (e) { recentFiles = []; }
  }

  function saveRecentFiles() {
    try { localStorage.setItem(RECENT_FILES_STORAGE_KEY, JSON.stringify(recentFiles)); } catch (e) {}
  }

  function addRecentFile(filePath) {
    recentFiles = recentFiles.filter(f => f.filePath !== filePath);
    const fileName = filePath.split(/[/\\]/).pop();
    recentFiles.unshift({ filePath, fileName, openedAt: new Date().toISOString() });
    if (recentFiles.length > MAX_RECENT_FILES) recentFiles = recentFiles.slice(0, MAX_RECENT_FILES);
    saveRecentFiles();
    renderRecentFiles();
  }

  function clearRecentFiles() {
    recentFiles = [];
    localStorage.removeItem(RECENT_FILES_STORAGE_KEY);
    renderRecentFiles();
  }

  function renderRecentFiles() {
    if (!dom.recentList || !dom.recentSection) return;
    dom.recentList.innerHTML = '';
    // The list belongs to the empty state only
    if (recentFiles.length === 0 || hasOpenTab) { dom.recentSection.style.display = 'none'; return; }
    dom.recentSection.style.display = '';
    recentFiles.forEach((file) => {
      const item = document.createElement('div');
      item.className = 'preview-recent-item';
      item.title = file.filePath;
      const icon = document.createElement('span');
      icon.className = 'preview-recent-item-icon';
      icon.textContent = '📄';
      item.appendChild(icon);
      const info = document.createElement('div');
      info.className = 'preview-recent-item-info';
      const name = document.createElement('div');
      name.className = 'preview-recent-item-name';
      name.textContent = file.fileName;
      info.appendChild(name);
      const path = document.createElement('div');
      path.className = 'preview-recent-item-path';
      path.textContent = file.filePath;
      info.appendChild(path);
      item.appendChild(info);
      const time = document.createElement('span');
      time.className = 'preview-recent-item-time';
      time.textContent = formatTimeAgo(file.openedAt);
      item.appendChild(time);
      item.addEventListener('click', () => reopenRecentFile(file.filePath));
      dom.recentList.appendChild(item);
    });
  }

  function formatTimeAgo(isoString) {
    const now = Date.now();
    const then = new Date(isoString).getTime();
    const diffMin = Math.floor((now - then) / 60000);
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return diffMin + 'm ago';
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + 'h ago';
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return diffDay + 'd ago';
    const diffWeek = Math.floor(diffDay / 7);
    if (diffWeek < 4) return diffWeek + 'w ago';
    return new Date(isoString).toLocaleDateString();
  }

  async function reopenRecentFile(filePath) {
    if (!pdfTabs) return;
    if (pdfTabs.isFileOpen(filePath)) return;
    const result = await ipcRenderer.invoke('preview:read-file-by-path', filePath);
    if (!result) {
      alert('File not found: ' + filePath + '\nIt may have been moved or deleted.');
      recentFiles = recentFiles.filter(f => f.filePath !== filePath);
      saveRecentFiles();
      renderRecentFiles();
      return;
    }
    pdfTabs.openFiles([{ filePath: result.filePath, data: result.data }]);
  }

  // ============================================================
  // PDF Loading
  // ============================================================
  // Opens the multi-select dialog; every chosen PDF becomes its own tab.
  // Delegates to the shared app-shell opener so the menu, the tab-bar
  // “＋” button and this toolbar button all behave identically.
  async function openPdfDialog() {
    if (typeof window.SmartPDF.openPdfFilesFromDialog === 'function') {
      await window.SmartPDF.openPdfFilesFromDialog();
      return;
    }
    const result = await ipcRenderer.invoke('preview:open-pdf');
    if (!result || !pdfTabs) return;
    if (!Array.isArray(result)) {
      pdfTabs.openFiles([{ filePath: result.filePath, data: result.data }]);
      return;
    }
    pdfTabs.openFiles(result);
  }

  // Call this when a new tab is loaded (from any source)
  function onTabLoaded(tab) {
    hasOpenTab = true;
    dom.pdfPageContainer.classList.remove('hidden');
    dom.pdfDropArea.classList.add('hidden');
    renderRecentFiles(); // hide the Recent Files list while a PDF is open
    updateTabInfo(tab);
    updateSidebarInfo(tab);
    if (tab.filePath) addRecentFile(tab.filePath);
    pdfViewer.renderAllPages(tab);
    if (docControls) docControls.refreshForTab(tab);
    if (typeof window.SmartPDF.updatePageNavSidebar === 'function') {
      window.SmartPDF.updatePageNavSidebar();
    }
  }

  // Called by main.js when global tab bar switches/closes/loads
  function renderCurrentTab() {
    if (!pdfViewer) return;
    const tab = getActiveTab();
    if (!tab) {
      hasOpenTab = false;
      pdfViewer.clearAllPages();
      dom.pdfPageContainer.classList.add('hidden');
      dom.pdfDropArea.classList.remove('hidden');
      resetSidebarInfo();
      renderRecentFiles();
      if (docControls) docControls.refreshForTab(null);
      else if (statusBar) { statusBar.hide(); statusBar.setFitEnabled(false); }
      return;
    }
    onTabLoaded(tab);
  }

  // ============================================================
  // Zoom label (zoom itself lives in DocumentControls)
  // ============================================================
  function updateZoomLabel() {
    const pct = Math.round(scale * 100);
    dom.infoZoom.textContent = pct + '%';
    if (statusBar) {
      statusBar.setZoom(scale);
      statusBar.updateZoomButtons(scale);
    }
  }

  // ============================================================
  // Page Navigation Sidebar — uses shared thumbnail renderer
  // ============================================================
  function renderThumbnails(container) {
    if (typeof window.SmartPDF.renderThumbnails === 'function') {
      window.SmartPDF.renderThumbnails(pdfTabs, container);
    }
  }

  // ============================================================
  // Status Bar — uses shared StatusBar singleton
  // ============================================================
  function updateSidebarInfo(tab) {
    if (!tab) return;
    dom.infoFileName.textContent = tab.fileName;
    dom.infoPages.textContent = tab.totalPages;
    dom.infoCurrentPage.textContent = tab.currentPage + ' / ' + tab.totalPages;
    updateZoomLabel();
  }

  function resetSidebarInfo() {
    dom.infoFileName.textContent = '—'; dom.infoPages.textContent = '—';
    dom.infoCurrentPage.textContent = '—'; dom.infoZoom.textContent = '—';
    if (statusBar) { statusBar.hide(); statusBar.setFitEnabled(false); }
  }

  // ============================================================
  // Event Binding
  // ============================================================
  function bindEvents() {
    const featureMain = document.querySelector('.feature-main');
    featureMain.addEventListener('dragover', (e) => e.preventDefault());
    featureMain.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = e.dataTransfer.files;
      if (files.length > 0 && pdfTabs) {
        for (const file of files) {
          if (file.name.endsWith('.pdf')) {
            if (pdfTabs.getTabCount() >= window.SmartPDF.MAX_TABS) { alert(`Maximum of ${window.SmartPDF.MAX_TABS} PDFs.`); break; }
            pdfTabs.openFileFromDrop(file);
          }
        }
      }
    });
    dom.pdfDropArea.addEventListener('click', openPdfDialog);
    dom.openPdfBtn.addEventListener('click', openPdfDialog);
    dom.recentClear.addEventListener('click', clearRecentFiles);

    // Feature sidebar toggle
    const sidebarToggle = document.querySelector('.feature-sidebar-toggle');
    if (sidebarToggle) {
      sidebarToggle.addEventListener('click', () => {
        if (typeof window.SmartPDF.toggleFeatureSidebar === 'function') {
          window.SmartPDF.toggleFeatureSidebar();
        }
      });
    }
    window.addEventListener('resize', () => {
      if (docControls) docControls.handleResize();
    });
  }

  // ============================================================
  // Init
  // ============================================================
  function init() {
    cacheDom();
    if (!dom.pdfPagesScroll) return;

    // Get shared PdfTabs singleton (created by main.js)
    pdfTabs = getPdfTabs();
    if (!pdfTabs) {
      console.error('[preview] Shared PdfTabs not available — retrying in 100ms');
      setTimeout(init, 100);
      return;
    }

    // Get shared StatusBar singleton
    statusBar = getStatusBar();

    loadRecentFiles();
    initPdfViewer();
    createDocumentControls();
    bindEvents();
    resetSidebarInfo();
    renderRecentFiles();

    // Override sharedPdfTabs.goToPage to delegate to pdfViewer
    const originalGoToPage = pdfTabs.goToPage.bind(pdfTabs);
    pdfTabs.goToPage = function(pageNum) {
      if (pdfViewer) return pdfViewer.goToPage(pageNum);
      return originalGoToPage(pageNum);
    };

    // Zoom, fit and page-view (Single / Two page / scrolling) handlers are
    // owned by the shared DocumentControls module created above.

    // Register render callback with main.js
    if (typeof window.SmartPDF.setPageNav === 'function') {
      window.SmartPDF.setPageNav(() => {
        const tab = getActiveTab();
        if (!tab || !pdfViewer) return;

        // Tab switched and its document is still being opened (lazy load) —
        // drop the previous PDF's pages so they are never shown for this tab.
        if (!tab.pdfDoc) {
          pdfViewer.clearAllPages();
          return;
        }

        if (!pdfViewer.isRenderedFor(tab)) {
          // Active tab changed: the container still holds the previous PDF
          onTabLoaded(tab);
        } else {
          pdfViewer.scrollToPage(tab.currentPage, true);
          updateSidebarInfo(tab);
        }
      }, renderThumbnails);
    }

    // If a tab is already open from a previous feature, render it immediately
    const existingTab = getActiveTab();
    if (existingTab && existingTab.pdfDoc) {
      onTabLoaded(existingTab);
    }

    console.log('[preview] Initialized with shared PdfTabs singleton');
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') { init(); }
  else { document.addEventListener('DOMContentLoaded', init); }
})();