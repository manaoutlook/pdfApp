// ============================================================
// SmartPDF - Shared Status Bar
// Provides pagination, zoom, and fit controls.
// Persists across all features; managed by main.js.
// ============================================================

(function() {
  'use strict';

  const ZOOM_STEPS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0];
  const DEFAULT_SCALE = 1.0;

  /** Page-view modes understood by the shared ContinuousPdfViewer. */
  const VIEW_MODE = {
    CONTINUOUS: 'continuous',
    SINGLE: 'single',
    TWO: 'two',
  };

  /**
   * StatusBar — a global bottom toolbar for pagination / zoom / fit.
   *
   * Usage (from main.js):
   *   statusBar = new StatusBar();
   *   statusBar.onPrevPage = () => { … };
   *   statusBar.onNextPage = () => { … };
   *   statusBar.onZoomChange = (scale, mode) => { … };
   *   statusBar.onViewModeChange = (mode) => { … };      // 'single' | 'two' | 'continuous'
   *   statusBar.onScrollToggle = (scrollingEnabled) => { … };
   */
  class StatusBar {
    constructor() {
      this.scale = DEFAULT_SCALE;
      this.totalPages = 0;
      this.currentPage = 1;
      this.viewMode = VIEW_MODE.CONTINUOUS;
      this.scrollingEnabled = true;

      // Callbacks set by main.js or feature modules
      this.onPrevPage = null;
      this.onNextPage = null;
      this.onZoomChange = null; // (scale, mode) => void
      this.onViewModeChange = null; // (mode) => void
      this.onScrollToggle = null; // (scrollingEnabled) => void

      this._cacheDom();
      this._bindEvents();
      this.setViewControlsEnabled(false);
    }

    _cacheDom() {
      this.bar = document.getElementById('globalStatusBar');
      this.btnPrevPage = document.getElementById('statusBtnPrevPage');
      this.btnNextPage = document.getElementById('statusBtnNextPage');
      this.pageInfo = document.getElementById('statusPageInfo');
      this.btnZoomOut = document.getElementById('statusBtnZoomOut');
      this.btnZoomIn = document.getElementById('statusBtnZoomIn');
      this.zoomLabel = document.getElementById('statusZoomLabel');
      this.btnFitPage = document.getElementById('statusBtnFitPage');
      this.btnFitHeight = document.getElementById('statusBtnFitHeight');
      this.btnFitWidth = document.getElementById('statusBtnFitWidth');
      this.btnActualSize = document.getElementById('statusBtnActualSize');
      // Page-view mode controls (right side)
      this.viewGroup = document.querySelector('.status-bar-right');
      this.btnSinglePage = document.getElementById('statusBtnSinglePage');
      this.btnTwoPage = document.getElementById('statusBtnTwoPage');
      this.btnScrollToggle = document.getElementById('statusBtnScrollToggle');
    }

    _bindEvents() {
      this.btnPrevPage.addEventListener('click', () => {
        if (typeof this.onPrevPage === 'function') this.onPrevPage();
      });
      this.btnNextPage.addEventListener('click', () => {
        if (typeof this.onNextPage === 'function') this.onNextPage();
      });
      this.btnZoomOut.addEventListener('click', () => this._changeZoom(-1));
      this.btnZoomIn.addEventListener('click', () => this._changeZoom(1));
      this.btnFitPage.addEventListener('click', () => this._fireFitChange('fitPage'));
      this.btnFitHeight.addEventListener('click', () => this._fireFitChange('fitHeight'));
      this.btnFitWidth.addEventListener('click', () => this._fireFitChange('fitWidth'));
      this.btnActualSize.addEventListener('click', () => this._fireFitChange('actual'));

      // View-mode buttons (Single Page / Two Page / Scrolling)
      if (this.btnSinglePage) {
        this.btnSinglePage.addEventListener('click', () => this._toggleViewMode(VIEW_MODE.SINGLE));
      }
      if (this.btnTwoPage) {
        this.btnTwoPage.addEventListener('click', () => this._toggleViewMode(VIEW_MODE.TWO));
      }
      if (this.btnScrollToggle) {
        this.btnScrollToggle.addEventListener('click', () => this._toggleScrolling());
      }
    }

    // ============================================================
    // Public API — called by main.js / features
    // ============================================================

    /** Show the status bar */
    show() {
      this.bar.classList.remove('hidden');
    }

    /** Hide the status bar */
    hide() {
      this.bar.classList.add('hidden');
    }

    /** Update page info display */
    setPage(currentPage, totalPages) {
      this.currentPage = currentPage || 1;
      this.totalPages = totalPages || 0;
      this.pageInfo.textContent = totalPages > 0
        ? `Page ${this.currentPage} / ${this.totalPages}`
        : 'Page — / —';
      this.btnPrevPage.disabled = this.currentPage <= 1;
      this.btnNextPage.disabled = this.currentPage >= this.totalPages || this.totalPages === 0;
    }

    /** Update zoom label and button states */
    setZoom(scale) {
      this.scale = scale;
      const pct = Math.round(scale * 100);
      this.zoomLabel.textContent = pct + '%';
    }

    /** Update zoom button disabled states */
    updateZoomButtons(scale) {
      this.btnZoomOut.disabled = scale <= ZOOM_STEPS[0];
      this.btnZoomIn.disabled = scale >= ZOOM_STEPS[ZOOM_STEPS.length - 1];
    }

    /** Enable/disable all fit buttons */
    setFitEnabled(enabled) {
      this.btnFitPage.disabled = !enabled;
      this.btnFitHeight.disabled = !enabled;
      this.btnFitWidth.disabled = !enabled;
      this.btnActualSize.disabled = !enabled;
    }

    /**
     * Enable/disable the zoom buttons. Features without a document disable
     * them; with a document the step limits decide.
     */
    setZoomEnabled(enabled) {
      if (!enabled) {
        this.btnZoomOut.disabled = true;
        this.btnZoomIn.disabled = true;
        return;
      }
      this.updateZoomButtons(this.scale);
    }

    /**
     * Enable/disable the page-view controls (Single / Two page, scrolling).
     * Features without a ContinuousPdfViewer keep them disabled.
     */
    setViewControlsEnabled(enabled) {
      const on = !!enabled;
      if (this.btnSinglePage) this.btnSinglePage.disabled = !on;
      if (this.btnTwoPage) this.btnTwoPage.disabled = !on;
      if (this.btnScrollToggle) this.btnScrollToggle.disabled = !on;
    }

    /** Reflect the viewer's page-view mode on the status bar buttons. */
    setViewMode(mode) {
      this.viewMode = mode === VIEW_MODE.SINGLE || mode === VIEW_MODE.TWO
        ? mode
        : VIEW_MODE.CONTINUOUS;
      this._syncViewButtons();
    }

    /** Reflect the viewer's scrolling state on the status bar button. */
    setScrollingEnabled(enabled) {
      this.scrollingEnabled = !!enabled;
      this._syncViewButtons();
    }

    /** Current page-view mode as shown by the status bar. */
    getViewMode() {
      return this.viewMode;
    }

    /** Current scrolling state as shown by the status bar. */
    isScrollingEnabled() {
      return this.scrollingEnabled;
    }

    // ============================================================
    // Public drivers (used by the app shell for keyboard shortcuts,
    // so every feature gets identical zoom behaviour)
    // ============================================================

    zoomIn() {
      this._changeZoom(1);
    }

    zoomOut() {
      this._changeZoom(-1);
    }

    fitPage() {
      this._fireFitChange('fitPage');
    }

    fitHeight() {
      this._fireFitChange('fitHeight');
    }

    fitWidth() {
      this._fireFitChange('fitWidth');
    }

    actualSize() {
      this._fireFitChange('actual');
    }

    /** Last zoom level the status bar was told about. */
    getScale() {
      return this.scale;
    }

    /** Get the next stepped zoom level */
    static getNextZoomStep(currentScale, direction) {
      const currentPct = Math.round(currentScale * 100);
      if (direction > 0) {
        for (const step of ZOOM_STEPS) {
          if (Math.round(step * 100) > currentPct) return step;
        }
        return ZOOM_STEPS[ZOOM_STEPS.length - 1];
      } else {
        for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
          if (Math.round(ZOOM_STEPS[i] * 100) < currentPct) return ZOOM_STEPS[i];
        }
        return ZOOM_STEPS[0];
      }
    }

    // ============================================================
    // Private
    // ============================================================
    _changeZoom(direction) {
      const newScale = StatusBar.getNextZoomStep(this.scale, direction);
      this.scale = newScale;
      this.setZoom(newScale);
      this.updateZoomButtons(newScale);
      if (typeof this.onZoomChange === 'function') {
        this.onZoomChange(newScale, 'custom');
      }
    }

    _fireFitChange(mode) {
      if (typeof this.onZoomChange === 'function') {
        this.onZoomChange(this.scale, mode);
      }
    }

    /**
     * Single / Two page buttons behave like radio buttons; clicking the
     * active one goes back to continuous (normal) scrolling.
     */
    _toggleViewMode(mode) {
      const next = this.viewMode === mode ? VIEW_MODE.CONTINUOUS : mode;
      this.setViewMode(next);
      if (typeof this.onViewModeChange === 'function') {
        this.onViewModeChange(next);
      }
    }

    _toggleScrolling() {
      const next = !this.scrollingEnabled;
      this.setScrollingEnabled(next);
      if (typeof this.onScrollToggle === 'function') {
        this.onScrollToggle(next);
      }
    }

    /** Keep the icon buttons' visual state (active class + tooltips) in sync. */
    _syncViewButtons() {
      const isSingle = this.viewMode === VIEW_MODE.SINGLE;
      const isTwo = this.viewMode === VIEW_MODE.TWO;

      if (this.btnSinglePage) {
        this.btnSinglePage.classList.toggle('active', isSingle);
        this.btnSinglePage.setAttribute('aria-pressed', String(isSingle));
      }
      if (this.btnTwoPage) {
        this.btnTwoPage.classList.toggle('active', isTwo);
        this.btnTwoPage.setAttribute('aria-pressed', String(isTwo));
      }
      if (this.btnScrollToggle) {
        const scrolling = this.scrollingEnabled;
        this.btnScrollToggle.classList.toggle('active', !scrolling);
        this.btnScrollToggle.setAttribute('aria-pressed', String(!scrolling));
        this.btnScrollToggle.title = scrolling ? 'Disable Scrolling' : 'Enable Scrolling';
      }
    }
  }

  // Export to window
  if (!window.SmartPDF) window.SmartPDF = {};
  window.SmartPDF.StatusBar = StatusBar;

  console.log('Shared StatusBar module loaded');
})();