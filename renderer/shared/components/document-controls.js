// ============================================================
// SmartPDF - Shared Document Controls
// One owner for the status-bar behaviour of ANY feature that
// hosts a ContinuousPdfViewer:
//   - page zoom (+ / -, Fit Page / Height / Width, Actual Size)
//   - page-view mode (continuous / single page / two page)
//   - free scrolling on / off
//   - page stepping (prev / next, spread-aware in Two Page View)
//   - keeping the shared status bar in sync (page counter, zoom
//     label, button states, enabled / disabled, shown / hidden)
//
// Before this module every feature duplicated the zoom + fit math
// and only Preview registered the global handlers, so the status
// bar's zoom / fit / view buttons were dead everywhere else (and
// silently drove Preview's detached viewer).
//
// Usage (from a feature's init, after creating its viewer):
//   docControls = new window.SmartPDF.DocumentControls({
//     viewer: pdfViewer,
//     statusBar: window.SmartPDF.sharedStatusBar,
//     getTab: getActiveTab,
//     featureMain: document.querySelector('.feature-main'),
//     initialScale: 1.5,
//     onScaleChange: (scale, mode) => { scale = scale; updateLabel(); },
//     onPageChange: (tab) => updateTabInfo(tab),
//   });
// ============================================================

(function() {
  'use strict';

  const ZOOM_MODE = {
    CUSTOM: 'custom',
    FIT_PAGE: 'fitPage',
    FIT_HEIGHT: 'fitHeight',
    FIT_WIDTH: 'fitWidth',
    ACTUAL: 'actual',
  };

  const VIEW_MODE = {
    CONTINUOUS: 'continuous',
    SINGLE: 'single',
    TWO: 'two',
  };

  const DEFAULT_SCALE = 1.0;

  // App-wide preferences (shared by every viewer feature, persisted).
  const VIEW_STORAGE_KEY = 'smartpdf-view-mode';
  const SCROLL_STORAGE_KEY = 'smartpdf-scrolling';
  const SCALE_STORAGE_KEY = 'smartpdf-view-scale';
  const ZOOM_MODE_STORAGE_KEY = 'smartpdf-zoom-mode';

  // Keys used before the controls became app-wide (Preview only).
  const LEGACY_VIEW_STORAGE_KEY = 'smartpdf-preview-view-mode';
  const LEGACY_SCROLL_STORAGE_KEY = 'smartpdf-preview-scrolling';

  function readStored(key, legacyKey) {
    try {
      const value = localStorage.getItem(key);
      if (value !== null) return value;
      return legacyKey ? localStorage.getItem(legacyKey) : null;
    } catch (e) {
      return null;
    }
  }

  function writeStored(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (e) {}
  }

  /**
   * DocumentControls — status-bar behaviour for one mounted feature.
   */
  class DocumentControls {
    constructor(options) {
      options = options || {};

      this.viewer = options.viewer || null;
      this.statusBar = options.statusBar || null;
      this.getTab = typeof options.getTab === 'function'
        ? options.getTab
        : () => (this.viewer ? this.viewer.getActiveTab() : null);
      this.featureMain = options.featureMain || document.querySelector('.feature-main');
      this.onScaleChange = typeof options.onScaleChange === 'function' ? options.onScaleChange : null;
      this.onPageChange = typeof options.onPageChange === 'function' ? options.onPageChange : null;
      // Called after a layout-only change (view mode / scrolling), where the
      // page box changes size without a re-render.
      this.onLayoutChange = typeof options.onLayoutChange === 'function' ? options.onLayoutChange : null;

      // Persisted preferences
      const storedScale = parseFloat(readStored(SCALE_STORAGE_KEY));
      this.scale = Number.isFinite(storedScale) && storedScale > 0
        ? storedScale
        : (options.initialScale || DEFAULT_SCALE);
      this.zoomMode = this._normalizeZoomMode(readStored(ZOOM_MODE_STORAGE_KEY)) || ZOOM_MODE.CUSTOM;

      const storedMode = readStored(VIEW_STORAGE_KEY, LEGACY_VIEW_STORAGE_KEY);
      this.viewMode = storedMode === VIEW_MODE.SINGLE || storedMode === VIEW_MODE.TWO
        ? storedMode
        : VIEW_MODE.CONTINUOUS;

      const storedScroll = readStored(SCROLL_STORAGE_KEY, LEGACY_SCROLL_STORAGE_KEY);
      this.scrollingEnabled = storedScroll !== 'false';

      this._boundWheel = this._onWheel.bind(this);

      this._initViewer();
      this._wrapViewerPageChange();
      this._bindGlobalHandlers();
      this._bindStatusBar();
      this._bindShortcuts();

      // Expose for the app shell / diagnostics
      window.SmartPDF.documentControls = this;
    }

    // ============================================================
    // Setup
    // ============================================================

    _initViewer() {
      const viewer = this.viewer;
      if (!viewer) return;
      viewer.scale = this.scale;
      if (typeof viewer.setViewMode === 'function') viewer.setViewMode(this.viewMode);
      if (typeof viewer.setScrollingEnabled === 'function') {
        viewer.setScrollingEnabled(this.scrollingEnabled);
      }
    }

    /**
     * Every page change (scroll, thumbnail, wheel paging, zoom re-render)
     * must refresh the status bar — features only update their own labels.
     */
    _wrapViewerPageChange() {
      const viewer = this.viewer;
      if (!viewer) return;
      const original = viewer.onPageChange;
      viewer.onPageChange = (pageNum, tab) => {
        if (typeof original === 'function') original(pageNum, tab);
        if (typeof this.onPageChange === 'function') this.onPageChange(tab);
        this.syncStatusBar();
      };
    }

    _bindGlobalHandlers() {
      if (!window.SmartPDF) window.SmartPDF = {};

      this._zoomHandler = (scale, mode) => {
        if (mode === ZOOM_MODE.CUSTOM) this.applyZoom(scale);
        else this.applyFit(mode);
      };
      this._viewModeHandler = (mode) => this.applyViewMode(mode);
      this._scrollHandler = (enabled) => this.applyScrollingEnabled(enabled);
      this._stepHandler = (direction) => this.stepPage(direction);

      window.SmartPDF.onGlobalZoomChange = this._zoomHandler;
      window.SmartPDF.onGlobalViewModeChange = this._viewModeHandler;
      window.SmartPDF.onGlobalScrollToggle = this._scrollHandler;
      window.SmartPDF.onGlobalPageStep = this._stepHandler;
    }

    _bindStatusBar() {
      if (!this.statusBar) return;
      this.statusBar.onPrevPage = () => this.stepPage('prev');
      this.statusBar.onNextPage = () => this.stepPage('next');
    }

    /** Ctrl/Cmd + wheel zooms, exactly like Preview always did. */
    _bindShortcuts() {
      if (!this.featureMain) return;
      this.featureMain.addEventListener('wheel', this._boundWheel, { passive: false });
    }

    // ============================================================
    // Public API
    // ============================================================

    /** Apply an absolute render scale (the + / - buttons). */
    applyZoom(scale) {
      const next = this._normalizeScale(scale);
      if (!next) return;
      this.scale = next;
      this.zoomMode = ZOOM_MODE.CUSTOM;
      this._persist();
      this._applyScaleToViewer();
      this._notifyScale();
      this.syncStatusBar();
    }

    zoomIn() {
      this.applyZoom(DocumentControls.getNextZoomStep(this.scale, 1));
    }

    zoomOut() {
      this.applyZoom(DocumentControls.getNextZoomStep(this.scale, -1));
    }

    /** Fit Page / Fit Height / Fit Width / Actual Size. */
    async applyFit(mode) {
      const normalized = this._normalizeZoomMode(mode) || ZOOM_MODE.FIT_PAGE;
      const tab = this.getTab();

      if (!tab || !tab.pdfDoc) {
        // Nothing to measure yet — remember the choice, apply it on load.
        this.zoomMode = normalized;
        this._persist();
        return;
      }

      const next = await this._computeFitScale(tab, normalized);
      if (!this._normalizeScale(next)) return;
      this.scale = next;
      this.zoomMode = normalized;
      this._persist();
      this._applyScaleToViewer();
      this._notifyScale();
      this.syncStatusBar();
    }

    /** Continuous / Single Page / Two Page. */
    applyViewMode(mode) {
      this.viewMode = mode === VIEW_MODE.SINGLE || mode === VIEW_MODE.TWO
        ? mode
        : VIEW_MODE.CONTINUOUS;
      if (this.viewer) this.viewer.setViewMode(this.viewMode);
      writeStored(VIEW_STORAGE_KEY, this.viewMode);
      this.syncStatusBar();
      this._notifyLayoutChange();
    }

    /** Free scrolling on / off (wheel then turns pages). */
    applyScrollingEnabled(enabled) {
      this.scrollingEnabled = enabled !== false;
      if (this.viewer) this.viewer.setScrollingEnabled(this.scrollingEnabled);
      writeStored(SCROLL_STORAGE_KEY, this.scrollingEnabled);
      this.syncStatusBar();
      this._notifyLayoutChange();
    }

    /**
     * Step to the next / previous page (a whole spread in Two Page View).
     * @param {'next'|'prev'} direction
     * @returns {boolean} whether the page actually changed
     */
    stepPage(direction) {
      const viewer = this.viewer;
      if (!viewer) return false;
      const changed = direction === 'prev' ? viewer.prevPage() : viewer.nextPage();
      if (changed) this.syncStatusBar();
      return changed;
    }

    /** Re-apply an active fit mode after the pane changed size. */
    handleResize() {
      if (this.zoomMode === ZOOM_MODE.CUSTOM) return;
      const tab = this.getTab();
      if (!tab || !tab.pdfDoc) return;
      this.applyFit(this.zoomMode);
    }

    /**
     * Reflect the given tab (or the empty state) on the status bar.
     * Call after a tab is loaded / closed.
     */
    refreshForTab(tab) {
      const active = tab === undefined ? this.getTab() : tab;
      if (!active) {
        this._showEmptyState();
        return;
      }
      this.syncStatusBar();
    }

    /** Push the full current state to the shared status bar. */
    syncStatusBar() {
      const sb = this.statusBar;
      if (!sb) return;

      const tab = this.getTab();
      if (!tab) {
        this._showEmptyState();
        return;
      }

      sb.setPage(tab.currentPage, tab.totalPages);
      sb.setZoom(this.scale);
      sb.setZoomEnabled(true);
      sb.updateZoomButtons(this.scale);
      sb.setFitEnabled(true);
      sb.setViewControlsEnabled(true);
      sb.setViewMode(this.viewMode);
      sb.setScrollingEnabled(this.scrollingEnabled);
      sb.show();
    }

    /** Current state (mostly for tests / diagnostics). */
    getState() {
      return {
        scale: this.scale,
        zoomMode: this.zoomMode,
        viewMode: this.viewMode,
        scrollingEnabled: this.scrollingEnabled,
      };
    }

    /** Detach listeners and drop this instance's global handlers. */
    destroy() {
      if (this.featureMain) {
        this.featureMain.removeEventListener('wheel', this._boundWheel);
      }
      const api = window.SmartPDF || {};
      if (api.onGlobalZoomChange === this._zoomHandler) api.onGlobalZoomChange = null;
      if (api.onGlobalViewModeChange === this._viewModeHandler) api.onGlobalViewModeChange = null;
      if (api.onGlobalScrollToggle === this._scrollHandler) api.onGlobalScrollToggle = null;
      if (api.onGlobalPageStep === this._stepHandler) api.onGlobalPageStep = null;
      if (api.documentControls === this) api.documentControls = null;
    }

    // ============================================================
    // Zoom helpers
    // ============================================================

    /** Bar the status bar when the feature has no open document. */
    _showEmptyState() {
      const sb = this.statusBar;
      if (!sb) return;
      sb.setPage(1, 0);
      sb.setZoomEnabled(false);
      sb.setFitEnabled(false);
      sb.setViewControlsEnabled(false);
      sb.hide();
    }

    /** Next stepped zoom level (same steps as the status bar). */
    static getNextZoomStep(currentScale, direction) {
      const steps = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0];
      const currentPct = Math.round((currentScale || 1) * 100);
      if (direction > 0) {
        for (const step of steps) {
          if (Math.round(step * 100) > currentPct) return step;
        }
        return steps[steps.length - 1];
      }
      for (let i = steps.length - 1; i >= 0; i--) {
        if (Math.round(steps[i] * 100) < currentPct) return steps[i];
      }
      return steps[0];
    }

    _normalizeScale(scale) {
      const value = typeof scale === 'number' ? scale : parseFloat(scale);
      if (!Number.isFinite(value) || value <= 0) return null;
      // Keep the label sane (10 % … 1000 %)
      return Math.min(Math.max(value, 0.1), 10);
    }

    _normalizeZoomMode(mode) {
      switch (mode) {
        case ZOOM_MODE.CUSTOM:
        case ZOOM_MODE.FIT_PAGE:
        case ZOOM_MODE.FIT_HEIGHT:
        case ZOOM_MODE.FIT_WIDTH:
        case ZOOM_MODE.ACTUAL:
          return mode;
        default:
          return null;
      }
    }

    /**
     * Fit maths, measured against the feature pane (`.feature-main`), which is
     * the element the pages are laid out in for every feature.
     * In Two Page View each page only gets half of the available width.
     */
    async _computeFitScale(tab, mode) {
      const pane = this.featureMain || document.querySelector('.feature-main');
      if (!pane) return this.scale;

      const page = await tab.pdfDoc.getPage(tab.currentPage);
      const baseViewport = page.getViewport({ scale: 1 });

      const style = window.getComputedStyle(pane);
      const paddingH = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const paddingV = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);

      let availableWidth = pane.clientWidth - paddingH - 40;
      const availableHeight = pane.clientHeight - paddingV - 80;

      if (this.viewMode === VIEW_MODE.TWO) {
        // Two columns plus the grid gap (.pdf-view-mode-two { gap: 16px })
        availableWidth = (availableWidth - 16) / 2;
      }

      if (availableWidth <= 0 || availableHeight <= 0) return this.scale;

      switch (mode) {
        case ZOOM_MODE.FIT_PAGE:
          return Math.min(availableWidth / baseViewport.width, availableHeight / baseViewport.height);
        case ZOOM_MODE.FIT_HEIGHT:
          return availableHeight / baseViewport.height;
        case ZOOM_MODE.FIT_WIDTH:
          return availableWidth / baseViewport.width;
        case ZOOM_MODE.ACTUAL:
          return 1.0;
        default:
          return this.scale;
      }
    }

    _applyScaleToViewer() {
      const viewer = this.viewer;
      if (!viewer) return;

      viewer.scale = this.scale;
      const tab = this.getTab();
      if (!tab || !tab.pdfDoc) return;

      if (typeof viewer.refreshScale === 'function') {
        viewer.refreshScale(this.scale);
      } else if (typeof viewer.renderAllPages === 'function') {
        viewer.renderAllPages(tab);
      }
    }

    _persist() {
      writeStored(SCALE_STORAGE_KEY, this.scale);
      writeStored(ZOOM_MODE_STORAGE_KEY, this.zoomMode);
    }

    _notifyScale() {
      if (typeof this.onScaleChange === 'function') {
        this.onScaleChange(this.scale, this.zoomMode);
      }
    }

    _notifyLayoutChange() {
      if (typeof this.onLayoutChange === 'function') {
        this.onLayoutChange(this.getState());
      }
    }

    _onWheel(e) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY < 0) this.zoomIn();
      else if (e.deltaY > 0) this.zoomOut();
    }
  }

  if (!window.SmartPDF) window.SmartPDF = {};
  window.SmartPDF.DocumentControls = DocumentControls;

  console.log('Shared DocumentControls module loaded');
})();
