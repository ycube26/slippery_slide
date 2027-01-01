/**
 * High-performance GPU-accelerated sliding puzzle board renderer
 * and low-latency pointer / hover-to-slide / click / touch controller.
 *
 * Uses persistent DOM tile nodes translated via `translate3d(c*100%, r*100%, 0)`
 * so moving tiles never causes layout thrashing or node recreation.
 */

import { getTileColorStyle, getTileFontFamily } from '../engine/colors.js';
import { formatTileNumber } from '../engine/puzzle.js';

export class BoardView {
  /**
   * @param {HTMLElement} container
   * @param {object} options
   * @param {boolean} [options.interactive=true]
   * @param {(cellIdx: number) => void} [options.onCellSlide]
   * @param {(dir: string) => void} [options.onDirMove]
   * @param {() => void} [options.onFirstTouch]
   */
  constructor(container, options = {}) {
    this.container = container;
    this.interactive = options.interactive !== false;
    this.onCellSlide = options.onCellSlide || (() => {});
    this.onDirMove = options.onDirMove || (() => {});

    this.cols = 4;
    this.rows = 4;
    this.board = [];
    this.colorScheme = 'fringe';
    this.inputMode = 'hover';
    this.multiTile = true;
    this.slideMs = 0;
    this.showNumbers = true;
    this.customImageDataUrl = null;
    this.customScheme = null;
    this.nextCustomScheme = null;
    this.activeLayerIndex = 0;
    this.shadedBlocks = null;
    this.shadingBlockLayer = null;
    this.shadedTiles = new Set();
    this.shadeOpacity = 0.65;
    this.customFonts = [];
    this.tileFont = 'sans';
    this.tileFontSize = 100;
    this.tileFontBold = true;
    this.tileFontItalic = false;
    this.tileFontUnderline = false;
    this.boardSize = null;
    this.numberBase = 10;
    this.borderWidth = 1;
    this.secBarBorderWidth = 1;
    this.drillHighlight = null; // null | 'fringe' | 'last2rows' | 'last3x3'
    this.hintTile = null;
    this.solved = false;

    // Tile DOM cache keyed by tile value (1 .. N-1)
    this.tileEls = new Map();

    // Pointer / Hover state
    this.lastHoverCell = -1;
    this.hoverArmed = true;
    this.hoveredCell = -1;
    this.shiftHeld = false;
    this.touchStart = null;
    this.touchSwiped = false;

    this._buildDom();
    if (this.interactive) {
      this._bindEvents();
    }
  }

  _buildDom() {
    this.container.innerHTML = '';
    this.frame = document.createElement('div');
    this.frame.className = 'board-frame';
    this.stage = document.createElement('div');
    this.stage.className = 'board-stage';
    this.stage.setAttribute('role', 'grid');
    this.stage.setAttribute('aria-label', 'Sliding puzzle board');
    this.frame.appendChild(this.stage);
    this.container.appendChild(this.frame);
    this._applyBoardSize();
    this._applyTypographyStyles();
    this.stage.style.setProperty('--sec-bar-border-width', `${this.secBarBorderWidth}px`);
  }

  _applyBoardSize() {
    if (Number.isFinite(this.boardSize)) {
      this.frame.style.setProperty('--board-size', `${this.boardSize}px`);
    } else {
      this.frame.style.removeProperty('--board-size');
    }
  }

  _applyTypographyStyles() {
    this.stage.style.setProperty('--tile-font-family', getTileFontFamily(this.tileFont, this.customFonts));
    this.stage.style.setProperty('--tile-font-mult', String(this.tileFontSize / 100));
    this.stage.style.setProperty('--tile-font-weight', this.tileFontBold ? '700' : '400');
    this.stage.style.setProperty('--tile-font-style', this.tileFontItalic ? 'italic' : 'normal');
    this.stage.style.setProperty('--tile-text-decoration', this.tileFontUnderline ? 'underline' : 'none');
  }

  _bindEvents() {
    this.stage.addEventListener('pointermove', (e) => this._handlePointerMove(e));
    this.stage.addEventListener('pointerdown', (e) => this._handlePointerDown(e));
    this.stage.addEventListener('pointerup', (e) => this._handlePointerUp(e));
    this.stage.addEventListener('pointerleave', () => this._handlePointerLeave());
    this.stage.addEventListener('pointercancel', () => {
      this.touchStart = null;
      this.touchSwiped = false;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Shift') {
        this.shiftHeld = true;
        this._syncHoverPausedUI();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') {
        this.shiftHeld = false;
        this.lastHoverCell = this.hoveredCell;
        this._syncHoverPausedUI();
      }
    });
    window.addEventListener('blur', () => {
      if (this.shiftHeld) {
        this.shiftHeld = false;
        this._syncHoverPausedUI();
      }
    });
  }

  _isHoverPaused(e = null) {
    return this.inputMode === 'hover' && (this.shiftHeld || Boolean(e && e.shiftKey));
  }

  _syncHoverPausedUI() {
    this.frame.classList.toggle('is-hover-paused', this.inputMode === 'hover' && this.shiftHeld);
  }

  _cellFromClientXY(clientX, clientY) {
    const rect = this.stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return -1;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return -1;
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((x / rect.width) * this.cols)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((y / rect.height) * this.rows)));
    return r * this.cols + c;
  }

  _handlePointerMove(e) {
    // Touch swipe detection
    if (e.pointerType === 'touch' && this.touchStart && !this.touchSwiped) {
      const dx = e.clientX - this.touchStart.x;
      const dy = e.clientY - this.touchStart.y;
      const threshold = 22;
      if (Math.abs(dx) >= threshold || Math.abs(dy) >= threshold) {
        this.touchSwiped = true;
        if (Math.abs(dx) > Math.abs(dy)) {
          this.onDirMove(dx > 0 ? 'R' : 'L');
        } else {
          this.onDirMove(dy > 0 ? 'D' : 'U');
        }
      }
      return;
    }

    const cellIdx = this._cellFromClientXY(e.clientX, e.clientY);
    if (cellIdx !== this.hoveredCell) {
      this.hoveredCell = cellIdx;
      this._updateMovableHighlights();
    }

    // Hover-to-slide strictly for mouse pointer in hover mode
    if (this.inputMode !== 'hover' || e.pointerType !== 'mouse') return;
    if (cellIdx === -1) return;

    if (e.shiftKey !== this.shiftHeld) {
      this.shiftHeld = e.shiftKey;
      this._syncHoverPausedUI();
    }
    if (this._isHoverPaused(e)) {
      this.lastHoverCell = cellIdx;
      return;
    }

    if (!this.hoverArmed) {
      // Wait until the mouse moves into a different cell after scramble/reset
      if (this.lastHoverCell === -1) {
        this.lastHoverCell = cellIdx;
        return;
      }
      if (cellIdx === this.lastHoverCell) return;
      this.hoverArmed = true;
    }

    if (cellIdx !== this.lastHoverCell) {
      this.lastHoverCell = cellIdx;
      if (this._isCellMovable(cellIdx)) {
        this.onCellSlide(cellIdx);
      }
    }
  }

  _handlePointerDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;

    const cellIdx = this._cellFromClientXY(e.clientX, e.clientY);
    if (cellIdx === -1) return;

    if (e.pointerType === 'touch') {
      this.touchStart = { x: e.clientX, y: e.clientY, cellIdx };
      this.touchSwiped = false;
      return;
    }

    // Mouse / pen click triggers immediately on pointerdown (zero release latency)
    if (this.inputMode === 'click' || this.inputMode === 'hover') {
      if (this._isHoverPaused(e)) {
        this.lastHoverCell = cellIdx;
        return;
      }
      this.hoverArmed = true;
      this.lastHoverCell = cellIdx;
      if (this._isCellMovable(cellIdx)) {
        this.onCellSlide(cellIdx);
      }
    }
  }

  _handlePointerUp(e) {
    if (e.pointerType === 'touch' && this.touchStart) {
      if (!this.touchSwiped && this.touchStart.cellIdx !== -1) {
        if (this._isCellMovable(this.touchStart.cellIdx)) {
          this.onCellSlide(this.touchStart.cellIdx);
        }
      }
      this.touchStart = null;
      this.touchSwiped = false;
    }
  }

  _handlePointerLeave() {
    this.hoveredCell = -1;
    this.lastHoverCell = -1;
    this.hoverArmed = true;
    this._updateMovableHighlights();
  }

  _isCellMovable(cellIdx) {
    if (cellIdx < 0 || !this.board.length) return false;
    const blankIdx = this.board.indexOf(0);
    if (blankIdx === -1 || cellIdx === blankIdx) return false;
    const br = Math.floor(blankIdx / this.cols);
    const bc = blankIdx % this.cols;
    const cr = Math.floor(cellIdx / this.cols);
    const cc = cellIdx % this.cols;
    if (br !== cr && bc !== cc) return false;
    const dist = Math.abs(br - cr) + Math.abs(bc - cc);
    if (!(this.multiTile ? dist >= 1 : dist === 1)) return false;

    if (this.shadedTiles.size > 0) {
      const stepR = Math.sign(cr - br);
      const stepC = Math.sign(cc - bc);
      for (let k = 1; k <= dist; k++) {
        const idx = (br + stepR * k) * this.cols + (bc + stepC * k);
        if (this.shadedTiles.has(this.board[idx])) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Disarm hover-to-slide briefly after a scramble/reset so the resting cursor
   * does not trigger a phantom move on the very next pixel jitter.
   */
  disarmHover() {
    this.hoverArmed = false;
    this.lastHoverCell = this.hoveredCell;
  }

  /**
   * Update visual configuration options.
   */
  configure(opts = {}) {
    let needRestyle = false;
    if (opts.colorScheme !== undefined && opts.colorScheme !== this.colorScheme) {
      this.colorScheme = opts.colorScheme;
      needRestyle = true;
    }
    if (opts.customImageDataUrl !== undefined && opts.customImageDataUrl !== this.customImageDataUrl) {
      this.customImageDataUrl = opts.customImageDataUrl;
      needRestyle = true;
    }
    if (opts.showNumbers !== undefined && opts.showNumbers !== this.showNumbers) {
      this.showNumbers = Boolean(opts.showNumbers);
      needRestyle = true;
    }
    if (opts.customScheme !== undefined) {
      this.customScheme = opts.customScheme;
      needRestyle = true;
    }
    if (opts.nextCustomScheme !== undefined) {
      this.nextCustomScheme = opts.nextCustomScheme;
      needRestyle = true;
    }
    if (opts.activeLayerIndex !== undefined && opts.activeLayerIndex !== this.activeLayerIndex) {
      this.activeLayerIndex = Math.max(0, Number(opts.activeLayerIndex) || 0);
      needRestyle = true;
    }
    if (opts.shadedBlocks !== undefined) {
      this.shadedBlocks = opts.shadedBlocks;
      needRestyle = true;
    }
    if (opts.shadingBlockLayer !== undefined) {
      const prev = this.shadingBlockLayer;
      const next = opts.shadingBlockLayer || null;
      const changed =
        (prev === null) !== (next === null) ||
        (prev !== null &&
          next !== null &&
          (prev.type !== next.type || prev.blockW !== next.blockW || prev.blockH !== next.blockH));
      this.shadingBlockLayer = next;
      if (changed) {
        needRestyle = true;
      }
    }
    if (opts.shadeOpacity !== undefined) {
      const so = Number(opts.shadeOpacity);
      this.shadeOpacity = Number.isFinite(so) ? Math.max(0, Math.min(0.95, so)) : 0.65;
      this.stage.style.setProperty('--shade-opacity', String(this.shadeOpacity));
    }
    let fontFamilyChanged = false;
    if (opts.customFonts !== undefined) {
      this.customFonts = Array.isArray(opts.customFonts) ? opts.customFonts : [];
      fontFamilyChanged = true;
    }
    if (opts.tileFont !== undefined) {
      this.tileFont = opts.tileFont || 'sans';
      fontFamilyChanged = true;
    }
    if (fontFamilyChanged) {
      this.stage.style.setProperty('--tile-font-family', getTileFontFamily(this.tileFont, this.customFonts));
    }
    if (opts.tileFontSize !== undefined) {
      const fs = Number(opts.tileFontSize);
      this.tileFontSize = Number.isFinite(fs) ? Math.max(50, Math.min(150, Math.round(fs))) : 100;
      this.stage.style.setProperty('--tile-font-mult', String(this.tileFontSize / 100));
    }
    if (opts.tileFontBold !== undefined) {
      this.tileFontBold = Boolean(opts.tileFontBold);
      this.stage.style.setProperty('--tile-font-weight', this.tileFontBold ? '700' : '400');
    }
    if (opts.tileFontItalic !== undefined) {
      this.tileFontItalic = Boolean(opts.tileFontItalic);
      this.stage.style.setProperty('--tile-font-style', this.tileFontItalic ? 'italic' : 'normal');
    }
    if (opts.tileFontUnderline !== undefined) {
      this.tileFontUnderline = Boolean(opts.tileFontUnderline);
      this.stage.style.setProperty('--tile-text-decoration', this.tileFontUnderline ? 'underline' : 'none');
    }
    if (opts.boardSize !== undefined) {
      if (opts.boardSize === null || opts.boardSize === '') {
        this.boardSize = null;
      } else {
        const bs = Number(opts.boardSize);
        this.boardSize = Number.isFinite(bs) ? Math.max(240, Math.min(840, Math.round(bs))) : null;
      }
      this._applyBoardSize();
    }
    if (opts.numberBase !== undefined) {
      const nb = Number(opts.numberBase);
      const nextBase = Number.isFinite(nb) ? Math.max(2, Math.min(36, Math.round(nb))) : 10;
      if (nextBase !== this.numberBase) {
        this.numberBase = nextBase;
        if (this.tileEls.size > 0) {
          this._updateTileLabels();
        }
      }
    }
    if (opts.borderWidth !== undefined) {
      const bw = Number(opts.borderWidth);
      this.borderWidth = Number.isFinite(bw) ? Math.max(0, Math.min(6, Math.round(bw))) : 1;
      this.frame.style.setProperty('--tile-border-width', `${this.borderWidth}px`);
      this.stage.style.setProperty('--tile-border-width', `${this.borderWidth}px`);
    }
    if (opts.secBarBorderWidth !== undefined) {
      const sbw = opts.secBarBorderWidth === null || opts.secBarBorderWidth === ''
        ? NaN
        : Number(opts.secBarBorderWidth);
      this.secBarBorderWidth = Number.isFinite(sbw) ? Math.max(0, Math.min(4, Math.round(sbw))) : 1;
      this.stage.style.setProperty('--sec-bar-border-width', `${this.secBarBorderWidth}px`);
    }
    if (opts.inputMode !== undefined) this.inputMode = opts.inputMode;
    if (opts.multiTile !== undefined) this.multiTile = Boolean(opts.multiTile);
    if (opts.drillHighlight !== undefined) this.drillHighlight = opts.drillHighlight;
    if (opts.slideMs !== undefined) {
      this.slideMs = Math.max(0, Number(opts.slideMs) || 0);
      this.stage.style.setProperty('--slide-ms', `${this.slideMs}ms`);
    }
    if (needRestyle && this.board.length > 0) {
      this._applyTileStyles();
    }
    this._syncHoverPausedUI();
    this._updateMovableHighlights();
  }

  setSolvedState(solved) {
    this.solved = Boolean(solved);
    this.frame.classList.toggle('is-solved', this.solved);
    this._syncHoverPausedUI();
    this._updateMovableHighlights();
  }

  setHintTile(tileVal) {
    this.hintTile = tileVal || null;
    for (const [val, el] of this.tileEls.entries()) {
      el.classList.toggle('is-hint', val === this.hintTile);
    }
  }

  /**
   * Rebuild tile DOM elements when dimensions change.
   */
  _rebuildTiles(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.tileEls.clear();
    this.stage.innerHTML = '';

    this.frame.style.aspectRatio = `${cols} / ${rows}`;
    this.frame.style.setProperty('--cols', String(cols));
    this.frame.style.setProperty('--rows', String(rows));
    this.frame.style.setProperty('--tile-border-width', `${this.borderWidth}px`);
    this._applyBoardSize();
    this.stage.style.setProperty('--cols', String(cols));
    this.stage.style.setProperty('--rows', String(rows));
    this.stage.style.setProperty('--slide-ms', `${this.slideMs}ms`);
    this.stage.style.setProperty('--shade-opacity', String(this.shadeOpacity));
    this._applyTypographyStyles();
    this.stage.style.setProperty('--tile-border-width', `${this.borderWidth}px`);
    this.stage.style.setProperty('--sec-bar-border-width', `${this.secBarBorderWidth}px`);

    this._applyFontScale();

    const frag = document.createDocumentFragment();
    const wPct = 100 / cols;
    const hPct = 100 / rows;
    const n = cols * rows;

    for (let tileVal = 1; tileVal < n; tileVal++) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.dataset.tile = String(tileVal);
      tile.style.width = `${wPct}%`;
      tile.style.height = `${hPct}%`;

      const face = document.createElement('div');
      face.className = 'tile-face';
      const label = document.createElement('span');
      label.className = 'tile-label';
      label.textContent = formatTileNumber(tileVal, this.numberBase);
      face.appendChild(label);
      const secBar = document.createElement('span');
      secBar.className = 'tile-sec-bar hidden';
      secBar.setAttribute('aria-hidden', 'true');
      face.appendChild(secBar);
      tile.appendChild(face);

      this.tileEls.set(tileVal, tile);
      frag.appendChild(tile);
    }

    this.stage.appendChild(frag);
    this._applyTileStyles();
  }

  _applyFontScale() {
    const maxDim = Math.max(this.cols, this.rows);
    let fontScale = maxDim <= 4 ? 0.48 : maxDim <= 6 ? 0.44 : maxDim <= 8 ? 0.38 : 0.33;
    const maxChars = formatTileNumber(Math.max(1, this.cols * this.rows - 1), this.numberBase).length;
    if (maxChars >= 3) {
      fontScale = Math.min(fontScale, 1.32 / maxChars);
    }
    this.stage.style.setProperty('--tile-font-scale', String(fontScale));
  }

  _updateTileLabels() {
    for (const [tileVal, el] of this.tileEls.entries()) {
      const label = el.querySelector('.tile-label');
      if (label) {
        label.textContent = formatTileNumber(tileVal, this.numberBase);
      }
    }
    this._applyFontScale();
  }

  _applyTileStyles() {
    this.shadedTiles.clear();
    const isImage = this.colorScheme === 'image' && Boolean(this.customImageDataUrl);
    this.stage.classList.toggle('is-image-mode', isImage);
    this.stage.classList.toggle('hide-numbers', !this.showNumbers && isImage);

    for (const [tileVal, el] of this.tileEls.entries()) {
      const face = el.firstElementChild;
      const app = getTileColorStyle(
        tileVal,
        this.cols,
        this.rows,
        this.colorScheme,
        this.customImageDataUrl,
        this.customScheme,
        this.activeLayerIndex,
        this.nextCustomScheme,
        this.shadedBlocks,
        this.shadingBlockLayer
      );
      const isShaded = Boolean(app.shaded);
      if (isShaded) this.shadedTiles.add(tileVal);
      el.classList.toggle('is-shaded', isShaded);
      face.style.backgroundColor = app.bg;
      face.style.setProperty('--tile-border', app.border);
      face.style.color = app.text;
      const secBar = face.querySelector('.tile-sec-bar');
      if (secBar) {
        if (app.secondaryBarColor) {
          secBar.classList.remove('hidden');
          secBar.style.backgroundColor = app.secondaryBarColor;
          face.classList.add('has-sec-bar');
        } else {
          secBar.classList.add('hidden');
          secBar.style.backgroundColor = '';
          face.classList.remove('has-sec-bar');
        }
      }
      if (app.isImage) {
        face.style.backgroundImage = app.bgImage;
        face.style.backgroundSize = app.bgSize;
        face.style.backgroundPosition = app.bgPos;
      } else {
        face.style.backgroundImage = '';
        face.style.backgroundSize = '';
        face.style.backgroundPosition = '';
      }
    }
  }

  /**
   * Render a board state. Passing `instant = true` suppresses CSS transition
   * for this frame (useful for scrambles, resets, and resizes).
   */
  render(board, cols, rows, instant = false) {
    const resized = cols !== this.cols || rows !== this.rows || this.tileEls.size !== cols * rows - 1;
    if (resized) {
      this._rebuildTiles(cols, rows);
    }

    if (instant || resized) {
      this.stage.classList.add('no-anim');
    }

    this.board = board;
    const n = cols * rows;
    for (let i = 0; i < n; i++) {
      const val = board[i];
      if (val === 0) continue;
      const el = this.tileEls.get(val);
      if (!el) continue;
      const r = Math.floor(i / cols);
      const c = i % cols;
      el.style.transform = `translate3d(${c * 100}%, ${r * 100}%, 0)`;

      const inPlace = val === i + 1;
      el.classList.toggle('is-correct', inPlace);
      el.classList.toggle('is-hint', val === this.hintTile);

      let isPinned = false;
      if (this.drillHighlight === 'last2rows' && r < rows - 2 && inPlace) {
        isPinned = true;
      } else if (this.drillHighlight === 'last3x3' && (r < rows - 3 || c < cols - 3) && inPlace) {
        isPinned = true;
      }
      el.classList.toggle('is-pinned', isPinned);
    }

    this._updateMovableHighlights();

    if (instant || resized) {
      // Force reflow so subsequent slides animate normally
      void this.stage.offsetWidth;
      this.stage.classList.remove('no-anim');
    }
  }

  _updateMovableHighlights() {
    if (!this.interactive || !this.board.length) {
      for (const el of this.tileEls.values()) {
        el.classList.remove('is-movable', 'is-hover-target');
      }
      return;
    }

    const blankIdx = this.board.indexOf(0);
    const br = Math.floor(blankIdx / this.cols);
    const bc = blankIdx % this.cols;
    const showHover = this.inputMode === 'click' && this.hoveredCell !== -1 && this._isCellMovable(this.hoveredCell);
    const hr = showHover ? Math.floor(this.hoveredCell / this.cols) : -1;
    const hc = showHover ? this.hoveredCell % this.cols : -1;

    for (let i = 0; i < this.board.length; i++) {
      const val = this.board[i];
      if (val === 0) continue;
      const el = this.tileEls.get(val);
      if (!el) continue;

      const r = Math.floor(i / this.cols);
      const c = i % this.cols;
      const movable = this._isCellMovable(i);
      el.classList.toggle('is-movable', movable);

      let isTarget = false;
      if (showHover) {
        if (r === br && hr === br) {
          isTarget = (hc > bc && c > bc && c <= hc) || (hc < bc && c < bc && c >= hc);
        } else if (c === bc && hc === bc) {
          isTarget = (hr > br && r > br && r <= hr) || (hr < br && r < br && r >= hr);
        }
      }
      el.classList.toggle('is-hover-target', isTarget);
    }
  }
}
