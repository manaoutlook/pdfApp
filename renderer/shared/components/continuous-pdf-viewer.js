// ============================================================
// SmartPDF - Shared Continuous PDF Viewer
// Renders ALL pages of a PDF in a vertically scrollable container
// with IntersectionObserver-based page tracking.
//
// Used by: Preview, eSign, Compress (and any future viewer feature)
// ============================================================

(function() {
  'use strict';

  const pdfjsLib = require('pdfjs-dist');

  /** Page-view modes supported by the viewer (also used by the status bar). */
  const VIEW_MODE = {
    CONTINUOUS: 'continuous', // all pages stacked, free scrolling (default)
    SINGLE: 'single',         // one page on screen at a time
    TWO: 'two',               // pages shown in pairs (spreads)
  };

  const WHEEL_PAGE_TURN_DELAY = 350; // ms — debounce for wheel-driven page turns

  /**
   * ContinuousPdfViewer - renders all pages of a PDF into a scroll container.
   *
   * @param {Object} options
   * @param {HTMLElement} options.scrollContainerEl - The scrollable div where pages go
   * @param {Object} options.pdfTabs - The shared PdfTabs instance (or compatible API)
   * @param {number} [options.scale=1.5] - Render scale (1.0 = 72 DPI)
   * @param {string} [options.viewMode='continuous'] - 'continuous' | 'single' | 'two'
   * @param {boolean} [options.scrollingEnabled=true] - false = page-at-a-time, no scrolling
   * @param {Function} [options.onPageChange] - Called when visible page changes: (pageNum, tab) => void
   * @param {Function} [options.onPageRendered] - Called after each page renders: (pageNum, wrapperEl, canvasEl) => void
   * @param {Function} [options.overlayFactory] - Called to create an overlay element per page: (pageNum) => HTMLElement | null
   */
  class ContinuousPdfViewer {
    constructor(options) {
      this.scrollContainerEl = options.scrollContainerEl;
      this.pdfTabs = options.pdfTabs;
      this.scale = options.scale || 1.5;
      this.onPageChange = options.onPageChange || (() => {});
      this.onPageRendered = options.onPageRendered || (() => {});
      this.overlayFactory = options.overlayFactory || null;

      // Page-view mode + scrolling state (Single / Two page, Disable Scrolling)
      this.viewMode = ContinuousPdfViewer.normalizeViewMode(options.viewMode);
      this.scrollingEnabled = options.scrollingEnabled !== false;

      // pageNum -> { wrapper, canvas, overlay }
      this.pageWrappers = new Map();
      this.intersectionObserver = null;
      this.isScrollingProgrammatically = false;

      // Which tab (by id) the pages currently in the container belong to.
      // Features use isRenderedFor() to decide whether a re-render is needed
      // after the active tab changes.
      this.renderedTabId = null;

      // Monotonic token: bumped by clearAllPages() so an in-flight render can
      // detect it has been superseded (e.g. user switched tabs mid-render)
      // instead of appending stale pages to the container.
      this._renderToken = 0;

      // Bind methods
      this.renderAllPages = this.renderAllPages.bind(this);
      this.clearAllPages = this.clearAllPages.bind(this);
      this.scrollToPage = this.scrollToPage.bind(this);
      this.goToPage = this.goToPage.bind(this);
      this.nextPage = this.nextPage.bind(this);
      this.prevPage = this.prevPage.bind(this);
      this.getActivePage = this.getActivePage.bind(this);
      this.setViewMode = this.setViewMode.bind(this);
      this.setScrollingEnabled = this.setScrollingEnabled.bind(this);
      this._onWheel = this._onWheel.bind(this);

      // Wheel paging for the non-scrolling modes
      if (this.scrollContainerEl) {
        this.scrollContainerEl.addEventListener('wheel', this._onWheel, { passive: false });
      }

      this._applyViewMode();
    }

    /** Coerce any input into a supported view mode. */
    static normalizeViewMode(mode) {
      return mode === VIEW_MODE.SINGLE || mode === VIEW_MODE.TWO ? mode : VIEW_MODE.CONTINUOUS;
    }

    /**
     * Get the currently active tab from pdfTabs.
     */
    getActiveTab() {
      return this.pdfTabs ? this.pdfTabs.getActiveTab() : null;
    }

    /**
     * Get the page number currently considered "active" based on scroll position.
     */
    getActivePage() {
      const tab = this.getActiveTab();
      return tab ? tab.currentPage : 1;
    }

    /**
     * Get the map of page wrappers (for external use, e.g., placing overlays).
     */
    getPageWrappers() {
      return this.pageWrappers;
    }

    /**
     * Check whether the pages currently in the container belong to the given tab.
     * Returns false when the container is empty or holds another tab's pages,
     * which is the signal that the feature must re-render.
     *
     * @param {Object} tab - The PdfTabs tab object
     * @returns {boolean}
     */
    isRenderedFor(tab) {
      return !!tab && this.renderedTabId === tab.id;
    }

    /**
     * Get the wrapper for a specific page.
     */
    getPageWrapper(pageNum) {
      return this.pageWrappers.get(pageNum) || null;
    }

    /**
     * Clear all rendered pages from the container.
     */
    clearAllPages() {
      // Invalidate any render that is still in flight
      this._renderToken++;
      this.renderedTabId = null;
      if (this.scrollContainerEl) {
        this.scrollContainerEl.innerHTML = '';
      }
      this.pageWrappers = new Map();
      if (this.intersectionObserver) {
        this.intersectionObserver.disconnect();
        this.intersectionObserver = null;
      }
    }

    /**
     * Render ALL pages of the given tab into the scroll container.
     * @param {Object} tab - The PdfTabs tab object
     */
    async renderAllPages(tab) {
      if (!tab || !tab.pdfDoc || !this.scrollContainerEl) return;

      this.clearAllPages();

      // Mark which tab these pages belong to and claim a token so that a newer
      // render (e.g. after switching tabs) can safely abandon this one.
      this.renderedTabId = tab.id;
      const token = this._renderToken;
      const pdfDoc = tab.pdfDoc;
      const isStale = () => token !== this._renderToken || tab.disposed || tab.pdfDoc !== pdfDoc;

      const totalPages = tab.totalPages;

      for (let i = 1; i <= totalPages; i++) {
        if (isStale()) return;

        // Create wrapper. Visibility is controlled by CSS
        // (.pdf-page-wrapper is inline-block; the view-mode classes hide
        // pages that are out of view in Single / Two page / no-scroll mode).
        const wrapper = document.createElement('div');
        wrapper.className = 'pdf-page-wrapper';
        wrapper.dataset.page = i;

        // Create canvas
        const canvas = document.createElement('canvas');
        wrapper.appendChild(canvas);

        // Optionally create an overlay
        if (typeof this.overlayFactory === 'function') {
          const overlay = this.overlayFactory(i);
          if (overlay) {
            overlay.className = (overlay.className || '') + ' pdf-page-overlay';
            wrapper.appendChild(overlay);
          }
        }

        this.scrollContainerEl.appendChild(wrapper);

        // Store references
        const entry = { wrapper, canvas };
        this.pageWrappers.set(i, entry);

        // Render the page into the canvas
        try {
          const page = await pdfDoc.getPage(i);
          if (isStale()) return;
          const viewport = page.getViewport({ scale: this.scale });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          const ctx = canvas.getContext('2d');
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (isStale()) return;

          // Notify callback
          this.onPageRendered(i, wrapper, canvas);
        } catch (err) {
          if (isStale()) return;
          console.error(`[ContinuousPdfViewer] Failed to render page ${i}:`, err);
        }
      }

      if (isStale()) return;

      // Apply the current page-view mode (single / two page / no-scroll)
      this._applyViewMode();

      // Set up IntersectionObserver to detect which page is visible
      this._setupIntersectionObserver(tab);

      // Scroll to the current page
      this.scrollToPage(tab.currentPage, false);
    }

    /**
     * Re-render all pages at the current scale (used after zoom changes).
     */
    async refreshScale(newScale) {
      this.scale = newScale;
      const tab = this.getActiveTab();
      if (!tab) return;
      const currentPage = tab.currentPage;
      await this.renderAllPages(tab);
      tab.currentPage = currentPage;
      this.scrollToPage(currentPage, false);
    }

    // ============================================================
    // Page-view modes (status bar: Single Page / Two Page / Scrolling)
    // ============================================================

    /**
     * Switch the page-view mode.
     * @param {string} mode - 'continuous' (default) | 'single' | 'two'
     */
    setViewMode(mode) {
      const next = ContinuousPdfViewer.normalizeViewMode(mode);
      const changed = next !== this.viewMode;
      this.viewMode = next;
      this._applyViewMode();

      // Keep the visible page framed after the layout changes
      const tab = this.getActiveTab();
      if (changed && tab && this.pageWrappers.size > 0) {
        this.scrollToPage(tab.currentPage, false);
      }
    }

    /**
     * Enable or disable free scrolling. When disabled the viewer shows only
     * the current page (or spread) and the wheel turns pages instead.
     * @param {boolean} enabled
     */
    setScrollingEnabled(enabled) {
      const next = enabled !== false;
      const changed = next !== this.scrollingEnabled;
      this.scrollingEnabled = next;
      this._applyViewMode();

      const tab = this.getActiveTab();
      if (changed && tab && this.pageWrappers.size > 0) {
        this.scrollToPage(tab.currentPage, false);
      }
    }

    /** Current page-view mode ('continuous' | 'single' | 'two'). */
    getViewMode() {
      return this.viewMode;
    }

    /** Whether free scrolling is enabled. */
    isScrollingEnabled() {
      return this.scrollingEnabled;
    }

    /**
     * How many pages a single "next page" step advances.
     * Two-page view moves a whole spread at a time.
     */
    _pageStep() {
      return this.viewMode === VIEW_MODE.TWO ? 2 : 1;
    }

    /**
     * Are pages laid out one-per-view (single page view or scrolling off)?
     */
    _isPaged() {
      return this.viewMode === VIEW_MODE.SINGLE || !this.scrollingEnabled;
    }

    /**
     * First page of the spread that contains `page` — spreads are the
     * pairs (1,2), (3,4), (5,6), … so the very first row of the Two Page
     * View already shows two pages (a cover-alone first row looked broken:
     * "page 1 is one page, then 2-3 are two pages").  Returns `page`
     * unchanged in the other view modes.
     */
    _spreadStart(page) {
      if (this.viewMode !== VIEW_MODE.TWO) return page;
      return page % 2 === 0 ? page - 1 : page;
    }

    /**
     * Pages that must stay visible for the given current page.
     * In continuous mode every page is visible (normal scrolling).
     */
    _visiblePageSet(current, total) {
      const visible = new Set();

      if (this.viewMode === VIEW_MODE.CONTINUOUS && this.scrollingEnabled) {
        for (let p = 1; p <= total; p++) visible.add(p);
        return visible;
      }

      if (this.viewMode === VIEW_MODE.TWO) {
        // Spreads are (1,2), (3,4), (5,6), … — an odd total leaves the last
        // page alone on its own row.
        const start = this._spreadStart(current);
        visible.add(start);
        if (start + 1 <= total) visible.add(start + 1);
        return visible;
      }

      visible.add(current);
      return visible;
    }

    /**
     * Apply container classes + per-page visibility for the current mode.
     * Safe to call at any time (no tab required).
     */
    _applyViewMode() {
      const el = this.scrollContainerEl;
      if (!el) return;

      el.classList.toggle('pdf-view-mode-single', this.viewMode === VIEW_MODE.SINGLE);
      el.classList.toggle('pdf-view-mode-two', this.viewMode === VIEW_MODE.TWO);
      el.classList.toggle('pdf-no-scroll', !this.scrollingEnabled);

      const tab = this.getActiveTab();
      const total = tab && tab.totalPages ? tab.totalPages : this.pageWrappers.size;
      const current = tab && tab.currentPage ? tab.currentPage : 1;
      const visible = this._visiblePageSet(current, total);

      // Lets CSS centre a lone visible page (odd page count → last page) in
      // the two-column spread grid.
      el.classList.toggle('pdf-single-visible', visible.size === 1);

      for (const [pageNum, pw] of this.pageWrappers) {
        pw.wrapper.classList.toggle('is-current-page', pageNum === current);
        pw.wrapper.classList.toggle('is-spread-visible', visible.has(pageNum));
      }
    }

    /**
     * In single-page / no-scroll modes the wheel turns pages instead
     * (Ctrl/Cmd+wheel is left to the zoom handlers).
     *
     * A zoomed-in page can be taller than the pane, so the wheel scrolls the
     * page first and only turns it once its edge is reached — otherwise the
     * lower half of the page would be unreachable with scrolling turned off.
     */
    _onWheel(e) {
      if (e.ctrlKey || e.metaKey) return; // zoom gesture — handled by the feature
      if (!this._isPaged()) return;
      if (this.pageWrappers.size === 0) return;

      const delta = e.deltaY;
      if (!delta) return;

      // Let the browser scroll the current page while it still has room.
      if (this._canScrollFurther(delta)) return;

      e.preventDefault();

      const now = Date.now();
      if (now - (this._lastWheelTurn || 0) < WHEEL_PAGE_TURN_DELAY) return;
      this._lastWheelTurn = now;

      if (delta > 0) this.nextPage();
      else this.prevPage();
    }

    /**
     * Can whatever really scrolls the pages still move in this direction?
     * @param {number} delta - wheel deltaY (positive = down)
     */
    _canScrollFurther(delta) {
      const scroller = this._getScrollParent();
      if (!scroller) return false;
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (max <= 1) return false;
      return delta > 0 ? scroller.scrollTop < max - 1 : scroller.scrollTop > 1;
    }

    /**
     * The element that actually scrolls this viewer's pages.
     *
     * Usually the container itself, but some feature panes scroll instead
     * (`.feature-main { overflow: auto }` with an auto-height container), so
     * walk up until we find an ancestor that really overflows. Scrolling or
     * observing the wrong element is why page navigation and page tracking
     * silently did nothing.
     */
    _getScrollParent() {
      const el = this.scrollContainerEl;
      if (!el) return null;
      if (el.scrollHeight > el.clientHeight + 1) return el;
      let node = el.parentElement;
      while (node && node !== document.body) {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
          return node;
        }
        node = node.parentElement;
      }
      return el;
    }

    /**
     * Set up IntersectionObserver to track which page is most visible.
     */
    _setupIntersectionObserver(tab) {
      if (this.intersectionObserver) {
        this.intersectionObserver.disconnect();
      }

      // Threshold map: pageNum -> visible ratio
      const visibilityMap = new Map();
      const self = this;

      this.intersectionObserver = new IntersectionObserver((entries) => {
        // In paged modes navigation is explicit (buttons / wheel / thumbnails),
        // so scroll-position tracking must not override the current page.
        if (self.isScrollingProgrammatically || self._isPaged()) return;

        for (const entry of entries) {
          const pageNum = parseInt(entry.target.dataset.page, 10);
          if (pageNum) {
            visibilityMap.set(pageNum, entry.isIntersecting ? entry.intersectionRatio : 0);
          }
        }

        // Find the page with the highest intersection ratio
        let bestPage = tab.currentPage;
        let bestRatio = 0;
        for (const [pageNum, ratio] of visibilityMap) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = pageNum;
          }
        }

        if (bestRatio > 0 && bestPage !== tab.currentPage) {
          tab.currentPage = bestPage;
          self.onPageChange(bestPage, tab);
        }
      }, {
        root: this._getScrollParent() || this.scrollContainerEl,
        threshold: [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1],
      });

      for (const [pageNum, pw] of this.pageWrappers) {
        this.intersectionObserver.observe(pw.wrapper);
      }
    }

    /**
     * Scroll to a specific page.
     * @param {number} pageNum
     * @param {boolean} smooth - whether to animate smoothly
     */
    scrollToPage(pageNum, smooth) {
      const pw = this.pageWrappers.get(pageNum);
      if (!pw) return;

      const tab = this.getActiveTab();
      if (tab) {
        tab.currentPage = pageNum;
      }

      // Reveal the new page when only one page / spread is on screen
      this._applyViewMode();

      // The IntersectionObserver only reports *changes* against
      // tab.currentPage — and in paged modes it is switched off entirely —
      // so listeners (status bar, page label, thumbnail sidebar) have to be
      // told about every explicit navigation, otherwise they keep showing
      // the page that was current when the document was rendered.
      if (tab) {
        this.onPageChange(pageNum, tab);
      }

      this.isScrollingProgrammatically = true;

      // Scroll whichever element really scrolls the pages (the container in
      // most features, the feature pane in Preview). scrollIntoView is not an
      // option: it also scrolls every ancestor, which yanks the feature
      // toolbar / sidebar out of view.
      const scroller = this._getScrollParent() || this.scrollContainerEl;
      const behavior = smooth !== false ? 'smooth' : 'auto';
      const top = Math.max(
        pw.wrapper.getBoundingClientRect().top
          - scroller.getBoundingClientRect().top
          + scroller.scrollTop,
        0
      );
      if (typeof scroller.scrollTo === 'function') {
        scroller.scrollTo({ top, behavior });
      } else {
        scroller.scrollTop = top;
      }

      // Reset the flag after the scroll animation completes
      clearTimeout(this._scrollTimeout);
      this._scrollTimeout = setTimeout(() => {
        this.isScrollingProgrammatically = false;
      }, 600);
    }

    /**
     * Navigate to a specific page (for sidebar/thumbnails).
     */
    goToPage(pageNum) {
      const tab = this.getActiveTab();
      if (!tab) return false;
      if (pageNum < 1 || pageNum > tab.totalPages) return false;
      this.scrollToPage(pageNum, true);
      return true;
    }

    /**
     * Go to next page (or next spread in two-page view).
     */
    nextPage() {
      const tab = this.getActiveTab();
      if (!tab) return false;
      const step = this._pageStep();
      // Two-page view advances from the start of the current spread, so an
      // even current page (e.g. 2 → spread 1-2) still moves to 3-4, not 2-3.
      const base = this._spreadStart(tab.currentPage);
      const target = Math.min(base + step, tab.totalPages);
      if (target === tab.currentPage) return false;
      this.scrollToPage(target, true);
      return true;
    }

    /**
     * Go to previous page (or previous spread in two-page view).
     */
    prevPage() {
      const tab = this.getActiveTab();
      if (!tab) return false;
      const step = this._pageStep();
      const base = this._spreadStart(tab.currentPage);
      const target = Math.max(base - step, 1);
      if (target === tab.currentPage) return false;
      this.scrollToPage(target, true);
      return true;
    }

    /**
     * Destroy the viewer and clean up.
     */
    destroy() {
      if (this.scrollContainerEl) {
        this.scrollContainerEl.removeEventListener('wheel', this._onWheel);
      }
      clearTimeout(this._scrollTimeout);
      this.clearAllPages();
      if (this.intersectionObserver) {
        this.intersectionObserver.disconnect();
        this.intersectionObserver = null;
      }
    }
  }

  // Export to window for shared access
  if (!window.SmartPDF) window.SmartPDF = {};
  window.SmartPDF.ContinuousPdfViewer = ContinuousPdfViewer;

  console.log('Shared ContinuousPdfViewer module loaded');
})();