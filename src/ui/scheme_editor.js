/**
 * SlidySim-style Custom Color Scheme & Grids Layer Editor modal controller.
 * Supports multi-layer hierarchies (Row Grids, Col Grids, Fringe, Rows, Columns,
 * Diagonal, Mono, Custom Paint), secondary lookahead indicator bars, live
 * preview with layer switcher, interactive tile painting, and JSON import/export.
 */

import {
  SLIDY_SWATCHES,
  buildFringeTileColorMap,
  createLayerDefaults,
  createSchemeTemplate,
  describeLayer,
  getCustomSchemeTileStyle,
  getEnabledLayerIndices,
  getLayerBandColors,
  getLayerBlockGrid,
  getTileFontFamily,
  hexToRgb,
  rgbToHex,
  validateCustomScheme,
} from '../engine/colors.js';
import { createSolvedBoard, formatTileNumber } from '../engine/puzzle.js';

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function parseUserHex(str) {
  if (typeof str !== 'string') return null;
  let s = str.trim();
  if (!s) return null;
  if (!s.startsWith('#')) s = `#${s}`;
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s)) return null;
  return rgbToHex(hexToRgb(s));
}

export class SchemeEditor {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.dialog
   * @param {() => Array<object>} opts.getSchemes
   * @param {() => { cols: number, rows: number, colorScheme: string }} opts.getContext
   * @param {(schemes: Array<object>, activateId?: string | null) => void} opts.onSave
   * @param {(msg: string) => void} opts.onToast
   */
  constructor(opts) {
    this.dialog = opts.dialog;
    this.getSchemes = opts.getSchemes;
    this.getContext = opts.getContext;
    this.onSave = opts.onSave;
    this.onToast = opts.onToast;

    this.schemes = [];
    this.draft = null;
    this.selectedLayerIdx = 0;
    this.paintColor = SLIDY_SWATCHES[0];
    this.isPainting = false;
    this.dragFromIdx = -1;

    this._cacheEls();
    this._bindEvents();
  }

  _cacheEls() {
    const q = (id) => this.dialog.querySelector(`#${id}`);
    this.els = {
      closeBtn: q('scheme-close-btn'),
      cancelBtn: q('scheme-cancel-btn'),
      deleteBtn: q('scheme-delete-btn'),
      saveBtn: q('scheme-save-btn'),
      saveActivateBtn: q('scheme-save-activate-btn'),

      puzzleBadge: q('scheme-puzzle-badge'),
      savedHeading: q('scheme-saved-heading'),
      savedList: q('scheme-saved-list'),
      btnNewBlank: q('scheme-new-blank'),
      btnTplAuto: q('scheme-tpl-auto'),
      btnTpl2Way: q('scheme-tpl-2way'),
      btnTplBlockFringe: q('scheme-tpl-block-fringe'),
      btnTplPaint: q('scheme-tpl-paint'),
      btnExport: q('scheme-export-json'),
      inputImport: q('scheme-import-json'),

      nameInput: q('scheme-name-input'),
      layerNextBarCheck: q('layer-next-bar-check'),
      layerStack: q('scheme-layer-stack'),
      btnAddLayer: q('scheme-add-layer'),
      btnRemoveLayer: q('scheme-remove-layer'),
      btnMoveUp: q('scheme-move-up'),
      btnMoveDown: q('scheme-move-down'),

      layerType: q('layer-type-select'),
      layerPaletteWrap: q('layer-palette-wrap'),
      layerPalette: q('layer-palette-select'),
      blockSizeWrap: q('layer-blocksize-wrap'),
      blockW: q('layer-block-w'),
      blockH: q('layer-block-h'),
      blockSchemeWrap: q('layer-blockscheme-wrap'),
      blockSchemeSelect: q('layer-blockscheme-select'),
      colorsWrap: q('layer-colors-wrap'),
      color1: q('layer-color-1'),
      color1Hex: q('layer-color-1-hex'),
      color2Wrap: q('layer-color-2-wrap'),
      color2: q('layer-color-2'),
      color2Hex: q('layer-color-2-hex'),
      customListWrap: q('layer-custom-list-wrap'),
      customPickers: q('layer-custom-pickers'),
      btnCustomAdd: q('layer-custom-add'),
      btnCustomMatch: q('layer-custom-match'),
      customListInput: q('layer-custom-list-input'),
      shadeWrap: q('layer-shade-wrap'),
      shadeGrid: q('layer-shade-grid'),
      shadeClearBtn: q('layer-shade-clear'),
      shadeInvertBtn: q('layer-shade-invert'),
      paintWrap: q('layer-paint-wrap'),
      paintSwatches: q('layer-paint-swatches'),
      paintCustomPicker: q('layer-paint-picker'),
      paintHex: q('layer-paint-hex'),
      btnFillFringe: q('layer-fill-fringe'),

      previewLayers: q('scheme-preview-layers'),
      previewGrid: q('scheme-preview-grid'),
      previewHint: q('scheme-preview-hint'),
    };
  }

  _bindEvents() {
    const e = this.els;
    e.closeBtn.addEventListener('click', () => this.dialog.close());
    e.cancelBtn.addEventListener('click', () => this.dialog.close());
    e.deleteBtn.addEventListener('click', () => this._deleteDraftScheme());
    e.saveBtn.addEventListener('click', () => this._commit(false));
    e.saveActivateBtn.addEventListener('click', () => this._commit(true));

    e.btnNewBlank.addEventListener('click', () => this._loadTemplate('blank'));
    e.btnTplAuto.addEventListener('click', () => this._loadTemplate('grids-auto'));
    e.btnTpl2Way.addEventListener('click', () => this._loadTemplate('grids-2way'));
    e.btnTplBlockFringe.addEventListener('click', () => this._loadTemplate('grids-subscheme'));
    e.btnTplPaint.addEventListener('click', () => this._loadTemplate('custom-paint'));

    e.btnExport.addEventListener('click', () => this._exportCurrent());
    e.inputImport.addEventListener('change', (ev) => this._importScheme(ev));

    e.nameInput.addEventListener('input', () => {
      if (!this.draft) return;
      this.draft.name = e.nameInput.value;
      this._syncDraftIntoList();
      this._renderSavedList();
    });
    e.layerNextBarCheck.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.showNextLayerBar = e.layerNextBarCheck.checked;
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.btnAddLayer.addEventListener('click', () => {
      if (!this.draft) return;
      const { cols, rows } = this.getContext();
      this.draft.layers.push(createLayerDefaults('fringe', cols, rows));
      this.selectedLayerIdx = this.draft.layers.length - 1;
      this._syncDraftIntoList();
      this._renderAll();
    });

    e.btnRemoveLayer.addEventListener('click', () => {
      if (!this.draft || this.draft.layers.length <= 1) return;
      this.draft.layers.splice(this.selectedLayerIdx, 1);
      if (this.draft.layers.length > 0 && !this.draft.layers.some((l) => l.enabled !== false)) {
        this.draft.layers[0].enabled = true;
      }
      this.selectedLayerIdx = Math.max(0, this.selectedLayerIdx - 1);
      this._syncDraftIntoList();
      this._renderAll();
    });

    e.btnMoveUp.addEventListener('click', () => {
      if (!this.draft || this.selectedLayerIdx <= 0) return;
      const i = this.selectedLayerIdx;
      const tmp = this.draft.layers[i - 1];
      this.draft.layers[i - 1] = this.draft.layers[i];
      this.draft.layers[i] = tmp;
      this.selectedLayerIdx = i - 1;
      this._renderAll();
    });

    e.btnMoveDown.addEventListener('click', () => {
      if (!this.draft || this.selectedLayerIdx >= this.draft.layers.length - 1) return;
      const i = this.selectedLayerIdx;
      const tmp = this.draft.layers[i + 1];
      this.draft.layers[i + 1] = this.draft.layers[i];
      this.draft.layers[i] = tmp;
      this.selectedLayerIdx = i + 1;
      this._renderAll();
    });

    e.layerType.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const { cols, rows } = this.getContext();
      const newType = e.layerType.value;
      layer.type = newType;
      if (newType === 'custom-grid' && (!layer.tileColors || Object.keys(layer.tileColors).length === 0)) {
        layer.tileColors = buildFringeTileColorMap(cols, rows);
      }
      if (newType === 'row-grids' || newType === 'rows') {
        layer.blockW = cols;
        layer.blockH = Math.max(1, Math.ceil(rows / 2));
      } else if (newType === 'col-grids' || newType === 'columns') {
        layer.blockW = Math.max(1, Math.ceil(cols / 2));
        layer.blockH = rows;
      }
      this._syncDraftIntoList();
      this._renderAll();
    });

    e.layerPalette.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const nextMode = e.layerPalette.value;
      const { cols, rows } = this.getContext();
      if (nextMode === 'custom' && layer.paletteMode !== 'custom') {
        const seeded = getLayerBandColors(layer, cols, rows).colors;
        if (seeded.length > 0) {
          layer.customColors = seeded;
        }
      }
      layer.paletteMode = nextMode;
      this._syncDraftIntoList();
      this._renderLayerControls();
      this._renderLayerStack();
      this._renderPreview();
    });

    e.blockW.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.blockW = Math.max(1, Math.min(10, parseInt(e.blockW.value, 10) || 1));
      this._syncDraftIntoList();
      this._renderLayerStack();
      this._renderPreview();
    });

    e.blockH.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.blockH = Math.max(1, Math.min(10, parseInt(e.blockH.value, 10) || 1));
      this._syncDraftIntoList();
      this._renderLayerStack();
      this._renderPreview();
    });

    e.blockSchemeSelect.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.blockScheme = e.blockSchemeSelect.value;
      this._syncDraftIntoList();
      this._renderLayerStack();
      this._renderPreview();
    });

    e.color1.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.color1 = e.color1.value;
      e.color1Hex.value = e.color1.value;
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.color1Hex.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const hex = parseUserHex(e.color1Hex.value);
      if (!hex) return;
      layer.color1 = hex;
      e.color1.value = hex;
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.color1Hex.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      e.color1Hex.value = rgbToHex(hexToRgb(layer.color1 || '#ff5d5d'));
    });

    e.color2.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.color2 = e.color2.value;
      e.color2Hex.value = e.color2.value;
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.color2Hex.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const hex = parseUserHex(e.color2Hex.value);
      if (!hex) return;
      layer.color2 = hex;
      e.color2.value = hex;
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.color2Hex.addEventListener('change', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      e.color2Hex.value = rgbToHex(hexToRgb(layer.color2 || '#60a5fa'));
    });

    e.btnCustomAdd.addEventListener('click', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const { cols, rows } = this.getContext();
      if (layer.paletteMode !== 'custom') {
        const seeded = getLayerBandColors(layer, cols, rows).colors;
        layer.customColors = seeded.length > 0 ? seeded : SLIDY_SWATCHES.slice(0, 4);
        layer.paletteMode = 'custom';
        this.els.layerPalette.value = 'custom';
        this._renderLayerStack();
      }
      if (!Array.isArray(layer.customColors)) layer.customColors = [];
      if (layer.customColors.length >= 32) {
        this.onToast('Maximum of 32 custom colors per layer.');
        return;
      }
      layer.customColors.push(SLIDY_SWATCHES[layer.customColors.length % SLIDY_SWATCHES.length]);
      this._syncDraftIntoList();
      this._renderCustomColorPickers(layer);
      this._renderPreview();
    });

    e.btnCustomMatch.addEventListener('click', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const { cols, rows } = this.getContext();
      const { total, colors: fallbackColors } = getLayerBandColors(
        { ...layer, paletteMode: 'rainbow-bright' },
        cols,
        rows
      );
      if (total <= 0) return;
      const existing = layer.paletteMode === 'custom' && Array.isArray(layer.customColors)
        ? layer.customColors
        : getLayerBandColors(layer, cols, rows).colors;
      const next = [];
      for (let i = 0; i < total; i++) {
        next.push(
          i < existing.length && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(existing[i])
            ? rgbToHex(hexToRgb(existing[i]))
            : fallbackColors[i]
        );
      }
      layer.customColors = next;
      layer.paletteMode = 'custom';
      this.els.layerPalette.value = 'custom';
      this._syncDraftIntoList();
      this._renderLayerStack();
      this._renderCustomColorPickers(layer);
      this._renderPreview();
    });

    e.customListInput.addEventListener('input', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const parts = e.customListInput.value
        .split(/[\s,]+/)
        .map((s) => parseUserHex(s))
        .filter(Boolean);
      if (parts.length > 0) {
        layer.customColors = parts;
        if (layer.paletteMode !== 'custom') {
          layer.paletteMode = 'custom';
          this.els.layerPalette.value = 'custom';
          this._renderLayerStack();
        }
        this._syncDraftIntoList();
        this._renderCustomColorPickers(layer);
        this._renderPreview();
      }
    });

    e.paintCustomPicker.addEventListener('input', () => {
      this.paintColor = e.paintCustomPicker.value;
      e.paintHex.value = this.paintColor;
      this._renderPaintSwatches();
    });

    e.paintHex.addEventListener('input', () => {
      const hex = parseUserHex(e.paintHex.value);
      if (!hex) return;
      this.paintColor = hex;
      e.paintCustomPicker.value = hex;
      this._renderPaintSwatches();
    });

    e.paintHex.addEventListener('change', () => {
      e.paintHex.value = this.paintColor;
    });

    e.btnFillFringe.addEventListener('click', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const { cols, rows } = this.getContext();
      layer.tileColors = buildFringeTileColorMap(cols, rows);
      this._syncDraftIntoList();
      this._renderPreview();
    });

    e.shadeClearBtn.addEventListener('click', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      layer.shadedBlocks = [];
      this._syncDraftIntoList();
      this._renderLayerControls();
      this._renderPreview();
    });

    e.shadeInvertBtn.addEventListener('click', () => {
      const layer = this._currentLayer();
      if (!layer) return;
      const { cols, rows } = this.getContext();
      const grid = getLayerBlockGrid(layer, cols, rows);
      if (!grid) return;
      const cur = new Set(Array.isArray(layer.shadedBlocks) ? layer.shadedBlocks : []);
      const next = [];
      for (let i = 0; i < grid.blockCount; i++) {
        if (!cur.has(i)) next.push(i);
      }
      layer.shadedBlocks = next;
      this._syncDraftIntoList();
      this._renderLayerControls();
      this._renderPreview();
    });

    window.addEventListener('pointerup', () => {
      this.isPainting = false;
    });
  }

  open(schemeIdToEdit = null) {
    this.schemes = clone(this.getSchemes() || []);
    const ctx = this.getContext();

    let targetId = schemeIdToEdit;
    if (!targetId && typeof ctx.colorScheme === 'string' && ctx.colorScheme.startsWith('custom:')) {
      targetId = ctx.colorScheme.slice('custom:'.length);
    }

    const existing = targetId ? this.schemes.find((s) => s.id === targetId) : null;
    if (existing) {
      this.draft = clone(existing);
    } else if (this.schemes.length > 0) {
      this.draft = clone(this.schemes[0]);
    } else {
      this.draft = createSchemeTemplate('grids-auto', ctx.cols, ctx.rows);
    }

    const fallbackBar = Boolean(this.draft.showNextLayerBar);
    this.draft.layers.forEach((l) => {
      if (typeof l.showNextLayerBar !== 'boolean') {
        l.showNextLayerBar = fallbackBar;
      }
      if (typeof l.enabled !== 'boolean') {
        l.enabled = true;
      }
    });
    if (this.draft.layers.length > 0 && !this.draft.layers.some((l) => l.enabled !== false)) {
      this.draft.layers[0].enabled = true;
    }

    this.selectedLayerIdx = 0;
    this._renderAll();
    this.dialog.showModal();
  }

  _currentLayer() {
    if (!this.draft || !this.draft.layers.length) return null;
    this.selectedLayerIdx = Math.max(0, Math.min(this.draft.layers.length - 1, this.selectedLayerIdx));
    return this.draft.layers[this.selectedLayerIdx];
  }

  _syncDraftIntoList() {
    if (!this.draft) return;
    const idx = this.schemes.findIndex((s) => s.id === this.draft.id);
    if (idx >= 0) {
      this.schemes[idx] = clone(this.draft);
    }
  }

  _loadTemplate(tplId) {
    const { cols, rows } = this.getContext();
    const TEMPLATE_LABELS = {
      'grids-auto': 'Grids (Auto)',
      'grids-2way': '2-Way Grids',
      'grids-subscheme': 'Grids + Block Fringe',
      'custom-paint': 'Paintable Custom',
      blank: 'New Blank',
    };
    const label = TEMPLATE_LABELS[tplId] || tplId;
    if (!window.confirm(`Create a new ${cols}×${rows} color scheme from "${label}"?`)) {
      return;
    }
    const created = createSchemeTemplate(tplId, cols, rows);
    this.schemes.push(clone(created));
    this.draft = clone(created);
    this.selectedLayerIdx = 0;
    this.onSave(clone(this.schemes), null);
    this._renderAll();
  }

  _commit(activate) {
    const clean = validateCustomScheme(this.draft);
    if (!clean) {
      this.onToast('Please enter a valid scheme name and at least one layer.');
      return;
    }

    const idx = this.schemes.findIndex((s) => s.id === clean.id);
    if (idx >= 0) {
      this.schemes[idx] = clean;
    } else {
      this.schemes.push(clean);
    }

    this.draft = clone(clean);
    this.onSave(clone(this.schemes), activate ? clean.id : null);
    if (activate) {
      this.dialog.close();
    } else {
      this._renderAll();
      this.onToast(`Saved scheme "${clean.name}".`);
    }
  }

  _exportCurrent() {
    const clean = validateCustomScheme(this.draft);
    if (!clean) {
      this.onToast('Nothing valid to export.');
      return;
    }
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${clean.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'scheme'}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this.onToast('Scheme exported as JSON.');
  }

  _importScheme(ev) {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const clean = validateCustomScheme(parsed);
        if (!clean) {
          this.onToast('Invalid color scheme JSON format.');
          return;
        }
        // Assign fresh ID on collision so import doesn't silently clobber
        if (this.schemes.some((s) => s.id === clean.id)) {
          clean.id = `scheme-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        }
        this.schemes.push(clean);
        this.draft = clone(clean);
        this.selectedLayerIdx = 0;
        this._renderAll();
        this.onToast(`Imported scheme "${clean.name}".`);
      } catch {
        this.onToast('Could not parse JSON file.');
      }
    };
    reader.readAsText(file);
    ev.target.value = '';
  }

  _renderAll() {
    const { cols, rows } = this.getContext();
    if (this.els.puzzleBadge) {
      this.els.puzzleBadge.textContent = `${cols}×${rows}`;
    }
    if (this.els.savedHeading) {
      this.els.savedHeading.textContent = `Saved Schemes (${cols}×${rows})`;
    }
    this._renderSavedList();
    if (this.draft) {
      this.els.nameInput.value = this.draft.name;
    }
    this._renderLayerStack();
    this._renderLayerControls();
    this._renderPreview();
  }

  _deleteDraftScheme() {
    if (!this.draft) return;
    this._deleteSchemeById(this.draft.id);
  }

  _deleteSchemeById(schemeId) {
    const target = this.schemes.find((x) => x.id === schemeId);
    if (!target) return;
    this.schemes = this.schemes.filter((x) => x.id !== schemeId);
    this.onSave(clone(this.schemes), null);
    this.onToast(`Deleted scheme "${target.name}".`);
    if (this.draft && this.draft.id === schemeId) {
      const { cols, rows } = this.getContext();
      this.draft = this.schemes.length
        ? clone(this.schemes[0])
        : createSchemeTemplate('grids-auto', cols, rows);
      this.selectedLayerIdx = 0;
    }
    this._renderAll();
  }

  _renderSavedList() {
    const list = this.els.savedList;
    list.innerHTML = '';

    const isDraftSaved = Boolean(this.draft && this.schemes.some((x) => x.id === this.draft.id));
    if (this.els.deleteBtn) {
      this.els.deleteBtn.disabled = !isDraftSaved;
    }

    if (this.schemes.length === 0) {
      const { cols, rows } = this.getContext();
      list.innerHTML = `<p class="muted-text small-text">No saved schemes for ${cols}×${rows} yet. Pick a template below to start!</p>`;
      return;
    }

    this.schemes.forEach((s, idx) => {
      const row = document.createElement('div');
      row.className = `saved-scheme-row${this.draft && this.draft.id === s.id ? ' active' : ''}`;
      row.draggable = true;
      row.dataset.index = String(idx);

      const handle = document.createElement('span');
      handle.className = 'drag-handle';
      handle.textContent = '⋮⋮';
      handle.title = 'Drag to reorder';
      handle.setAttribute('aria-hidden', 'true');

      row.addEventListener('dragstart', (ev) => {
        this.dragFromIdx = idx;
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', String(idx));
        }
        row.classList.add('is-dragging');
      });

      row.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        if (this.dragFromIdx === -1 || this.dragFromIdx === idx) return;
        const rect = row.getBoundingClientRect();
        const before = ev.clientY < rect.top + rect.height / 2;
        row.classList.toggle('drop-before', before);
        row.classList.toggle('drop-after', !before);
      });

      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-before', 'drop-after');
      });

      row.addEventListener('drop', (ev) => {
        ev.preventDefault();
        const rect = row.getBoundingClientRect();
        const before = ev.clientY < rect.top + rect.height / 2;
        row.classList.remove('drop-before', 'drop-after');

        const fromIdx = this.dragFromIdx !== -1
          ? this.dragFromIdx
          : parseInt(ev.dataTransfer?.getData('text/plain') || '-1', 10);
        this.dragFromIdx = -1;
        if (fromIdx < 0 || fromIdx >= this.schemes.length || fromIdx === idx) return;

        let insertIdx = before ? idx : idx + 1;
        const [moved] = this.schemes.splice(fromIdx, 1);
        if (fromIdx < insertIdx) insertIdx--;
        this.schemes.splice(insertIdx, 0, moved);

        this.onSave(clone(this.schemes), null);
        this._renderSavedList();
        this._renderPreview();
      });

      row.addEventListener('dragend', () => {
        this.dragFromIdx = -1;
        list.querySelectorAll('.saved-scheme-row').forEach((r) => {
          r.classList.remove('is-dragging', 'drop-before', 'drop-after');
        });
      });

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'saved-scheme-select';
      selectBtn.innerHTML = `<strong class="saved-scheme-name">${s.name}</strong><span class="muted-text mono small-text">${s.layers.length}L</span>`;
      selectBtn.addEventListener('click', () => {
        this.draft = clone(s);
        this.selectedLayerIdx = 0;
        this._renderAll();
      });

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn btn-sm';
      upBtn.textContent = '↑';
      upBtn.title = `Move ${s.name} up`;
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => {
        const tmp = this.schemes[idx - 1];
        this.schemes[idx - 1] = this.schemes[idx];
        this.schemes[idx] = tmp;
        this.onSave(clone(this.schemes), null);
        this._renderSavedList();
        this._renderPreview();
      });

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'btn btn-sm';
      downBtn.textContent = '↓';
      downBtn.title = `Move ${s.name} down`;
      downBtn.disabled = idx === this.schemes.length - 1;
      downBtn.addEventListener('click', () => {
        const tmp = this.schemes[idx + 1];
        this.schemes[idx + 1] = this.schemes[idx];
        this.schemes[idx] = tmp;
        this.onSave(clone(this.schemes), null);
        this._renderSavedList();
        this._renderPreview();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm btn-danger';
      delBtn.textContent = '✕';
      delBtn.title = `Delete ${s.name}`;
      delBtn.addEventListener('click', () => this._deleteSchemeById(s.id));

      row.appendChild(handle);
      row.appendChild(selectBtn);
      row.appendChild(upBtn);
      row.appendChild(downBtn);
      row.appendChild(delBtn);
      list.appendChild(row);
    });
  }

  _renderLayerStack() {
    const stack = this.els.layerStack;
    stack.innerHTML = '';
    if (!this.draft) return;

    const enabledCount = this.draft.layers.filter((l) => l.enabled !== false).length;

    this.draft.layers.forEach((layer, idx) => {
      const isEnabled = layer.enabled !== false;
      const isLastActive = isEnabled && enabledCount <= 1;

      const row = document.createElement('div');
      row.className = `layer-row${idx === this.selectedLayerIdx ? ' active' : ''}${isEnabled ? '' : ' is-disabled'}`;
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      const tag = document.createElement('span');
      tag.className = 'mono layer-tag';
      tag.textContent = `L${idx + 1}`;

      const desc = document.createElement('span');
      desc.className = 'layer-desc';
      desc.textContent = describeLayer(layer);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'layer-toggle-btn';
      toggleBtn.setAttribute('aria-pressed', String(isEnabled));
      toggleBtn.textContent = isEnabled ? 'On' : 'Off';
      toggleBtn.disabled = isLastActive;
      toggleBtn.title = isLastActive
        ? 'At least one layer must stay active'
        : isEnabled
          ? 'Deactivate layer'
          : 'Activate layer';
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const curEnabled = layer.enabled !== false;
        const curCount = this.draft.layers.filter((l) => l.enabled !== false).length;
        if (curEnabled && curCount <= 1) {
          this.onToast('At least one layer must stay active.');
          return;
        }
        layer.enabled = !curEnabled;
        this._syncDraftIntoList();
        this._renderLayerStack();
        this._renderPreview();
      });

      const selectLayer = () => {
        this.selectedLayerIdx = idx;
        this._renderLayerStack();
        this._renderLayerControls();
        this._renderPreview();
      };

      row.addEventListener('click', selectLayer);
      row.addEventListener('keydown', (ev) => {
        if (ev.target === row && (ev.key === 'Enter' || ev.key === ' ')) {
          ev.preventDefault();
          selectLayer();
        }
      });

      row.appendChild(tag);
      row.appendChild(desc);
      row.appendChild(toggleBtn);
      stack.appendChild(row);
    });

    this.els.btnRemoveLayer.disabled = this.draft.layers.length <= 1;
    this.els.btnMoveUp.disabled = this.selectedLayerIdx <= 0;
    this.els.btnMoveDown.disabled = this.selectedLayerIdx >= this.draft.layers.length - 1;
  }

  _renderLayerControls() {
    const layer = this._currentLayer();
    if (!layer) return;
    const e = this.els;

    e.layerType.value = layer.type;
    e.layerPalette.value = layer.paletteMode || 'rainbow-bright';
    e.layerNextBarCheck.checked =
      typeof layer.showNextLayerBar === 'boolean'
        ? layer.showNextLayerBar
        : Boolean(this.draft && this.draft.showNextLayerBar);

    const showPalette = layer.type !== 'mono' && layer.type !== 'custom-grid';
    const showBlock = layer.type === 'row-grids' || layer.type === 'col-grids' || layer.type === 'rows' || layer.type === 'columns';
    const showBlockScheme = layer.type === 'row-grids' || layer.type === 'col-grids';
    const showColor1 = layer.type === 'mono' || (showPalette && (layer.paletteMode === 'alternating' || layer.paletteMode === 'gradient'));
    const showColor2 = showPalette && (layer.paletteMode === 'alternating' || layer.paletteMode === 'gradient');
    const showCustomList = showPalette && layer.paletteMode !== 'alternating' && layer.paletteMode !== 'gradient';
    const showPaint = layer.type === 'custom-grid';

    e.layerPaletteWrap.classList.toggle('hidden', !showPalette);
    e.blockSizeWrap.classList.toggle('hidden', !showBlock);
    e.blockSchemeWrap.classList.toggle('hidden', !showBlockScheme);
    e.colorsWrap.classList.toggle('hidden', !showColor1);
    e.color2Wrap.classList.toggle('hidden', !showColor2);
    e.customListWrap.classList.toggle('hidden', !showCustomList);
    e.paintWrap.classList.toggle('hidden', !showPaint);

    e.blockW.value = String(layer.blockW || 4);
    e.blockH.value = String(layer.blockH || 4);
    e.blockSchemeSelect.value = layer.blockScheme || 'solid';
    const c1Hex = rgbToHex(hexToRgb(layer.color1 || '#ff5d5d'));
    const c2Hex = rgbToHex(hexToRgb(layer.color2 || '#60a5fa'));
    e.color1.value = c1Hex;
    e.color1Hex.value = c1Hex;
    e.color2.value = c2Hex;
    e.color2Hex.value = c2Hex;
    if (showCustomList) {
      this._renderCustomColorPickers(layer);
    }

    if (showPaint) {
      e.paintCustomPicker.value = rgbToHex(hexToRgb(this.paintColor));
      e.paintHex.value = rgbToHex(hexToRgb(this.paintColor));
      this._renderPaintSwatches();
    }

    const { cols, rows } = this.getContext();
    const blockGrid = getLayerBlockGrid(layer, cols, rows);
    e.shadeWrap.classList.toggle('hidden', !blockGrid);
    if (blockGrid) {
      this._renderShadeGrid(layer, blockGrid);
    }
  }

  _renderShadeGrid(layer, blockGrid) {
    const gridEl = this.els.shadeGrid;
    gridEl.innerHTML = '';
    gridEl.style.gridTemplateColumns = `repeat(${blockGrid.numBC}, 1fr)`;
    const shaded = new Set(Array.isArray(layer.shadedBlocks) ? layer.shadedBlocks : []);

    for (let br = 0; br < blockGrid.numBR; br++) {
      for (let bc = 0; bc < blockGrid.numBC; bc++) {
        const blockIdx = layer.type === 'col-grids'
          ? bc * blockGrid.numBR + br
          : br * blockGrid.numBC + bc;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `shade-block-btn${shaded.has(blockIdx) ? ' is-shaded' : ''}`;
        btn.textContent = shaded.has(blockIdx) ? `B${blockIdx + 1} (Dim)` : `B${blockIdx + 1}`;
        btn.title = `Toggle shading for block B${blockIdx + 1}`;
        btn.addEventListener('click', () => {
          const next = new Set(Array.isArray(layer.shadedBlocks) ? layer.shadedBlocks : []);
          if (next.has(blockIdx)) next.delete(blockIdx);
          else next.add(blockIdx);
          layer.shadedBlocks = Array.from(next).sort((a, b) => a - b);
          this._syncDraftIntoList();
          this._renderShadeGrid(layer, blockGrid);
          this._renderPreview();
        });
        gridEl.appendChild(btn);
      }
    }
  }

  _renderCustomColorPickers(layer) {
    const wrap = this.els.customPickers;
    if (!wrap) return;
    const { cols, rows } = this.getContext();
    const isCustom = layer.paletteMode === 'custom';
    let list;
    if (isCustom) {
      const rawList = Array.isArray(layer.customColors) && layer.customColors.length > 0
        ? layer.customColors
        : SLIDY_SWATCHES.slice(0, 4);
      list = rawList.map((c) => rgbToHex(hexToRgb(c)));
      layer.customColors = list;
    } else {
      const resolved = getLayerBandColors(layer, cols, rows).colors;
      list = resolved.length > 0 ? resolved : SLIDY_SWATCHES.slice(0, 4);
    }

    const promoteToCustom = () => {
      if (layer.paletteMode !== 'custom') {
        layer.customColors = list.slice();
        layer.paletteMode = 'custom';
        this.els.layerPalette.value = 'custom';
        this._renderLayerStack();
      }
    };

    if (document.activeElement !== this.els.customListInput) {
      this.els.customListInput.value = list.join(', ');
    }

    wrap.innerHTML = '';
    list.forEach((hex, idx) => {
      const chip = document.createElement('span');
      chip.className = 'custom-color-chip';

      const tag = document.createElement('span');
      tag.className = 'mono muted-text';
      tag.textContent = String(idx + 1);

      const picker = document.createElement('input');
      picker.type = 'color';
      picker.value = hex;
      picker.title = `Band ${idx + 1} color (${hex})`;
      picker.setAttribute('aria-label', `Custom color ${idx + 1}`);

      const hexField = document.createElement('input');
      hexField.type = 'text';
      hexField.className = 'hex-input mono';
      hexField.maxLength = 7;
      hexField.value = hex;
      hexField.setAttribute('aria-label', `Custom color ${idx + 1} hex`);

      picker.addEventListener('input', () => {
        promoteToCustom();
        layer.customColors[idx] = picker.value;
        list[idx] = picker.value;
        picker.title = `Band ${idx + 1} color (${picker.value})`;
        hexField.value = picker.value;
        this.els.customListInput.value = layer.customColors.join(', ');
        this._syncDraftIntoList();
        this._renderPreview();
      });

      hexField.addEventListener('input', () => {
        const parsed = parseUserHex(hexField.value);
        if (!parsed) return;
        promoteToCustom();
        layer.customColors[idx] = parsed;
        list[idx] = parsed;
        picker.value = parsed;
        picker.title = `Band ${idx + 1} color (${parsed})`;
        this.els.customListInput.value = layer.customColors.join(', ');
        this._syncDraftIntoList();
        this._renderPreview();
      });

      hexField.addEventListener('change', () => {
        const cur = layer.paletteMode === 'custom' ? layer.customColors[idx] : list[idx];
        hexField.value = rgbToHex(hexToRgb(cur || hex));
      });

      chip.appendChild(tag);
      chip.appendChild(picker);
      chip.appendChild(hexField);

      if (list.length > 1) {
        const rem = document.createElement('button');
        rem.type = 'button';
        rem.className = 'custom-color-remove';
        rem.textContent = '✕';
        rem.title = `Remove color ${idx + 1}`;
        rem.setAttribute('aria-label', `Remove color ${idx + 1}`);
        rem.addEventListener('click', () => {
          promoteToCustom();
          layer.customColors.splice(idx, 1);
          this._syncDraftIntoList();
          this._renderCustomColorPickers(layer);
          this._renderPreview();
        });
        chip.appendChild(rem);
      }

      wrap.appendChild(chip);
    });
  }

  _renderPaintSwatches() {
    const wrap = this.els.paintSwatches;
    wrap.innerHTML = '';
    for (const hex of SLIDY_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `paint-swatch${this.paintColor.toLowerCase() === hex.toLowerCase() ? ' active' : ''}`;
      btn.style.backgroundColor = hex;
      btn.title = hex;
      btn.addEventListener('click', () => {
        this.paintColor = hex;
        this.els.paintCustomPicker.value = hex;
        this.els.paintHex.value = hex;
        this._renderPaintSwatches();
      });
      wrap.appendChild(btn);
    }
  }

  _renderPreview() {
    if (!this.draft) return;
    const {
      cols,
      rows,
      shadeOpacity,
      customFonts,
      tileFont,
      tileFontSize,
      tileFontBold,
      tileFontItalic,
      tileFontUnderline,
      numberBase,
      borderWidth,
      secBarBorderWidth,
    } = this.getContext();
    const layer = this._currentLayer();
    const layerButtons = this.els.previewLayers;
    layerButtons.innerHTML = '';

    this.draft.layers.forEach((l, idx) => {
      const isEnabled = l.enabled !== false;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `chip-btn${idx === this.selectedLayerIdx ? ' active' : ''}${isEnabled ? '' : ' is-disabled'}`;
      b.textContent = isEnabled ? `L${idx + 1}` : `L${idx + 1} (Off)`;
      b.addEventListener('click', () => {
        this.selectedLayerIdx = idx;
        this._renderLayerStack();
        this._renderLayerControls();
        this._renderPreview();
      });
      layerButtons.appendChild(b);
    });

    const isPaint = layer && layer.type === 'custom-grid';
    const isDisabledLayer = Boolean(layer && layer.enabled === false);
    this.els.previewHint.textContent = isPaint
      ? isDisabledLayer
        ? 'Deactivated layer (skipped in play) — click or drag tiles below to paint individual colors.'
        : 'Click or drag tiles below to paint individual colors.'
      : isDisabledLayer
        ? `Deactivated layer (skipped in play) — Previewing ${cols}×${rows} — ${describeLayer(layer)}`
        : `Previewing ${cols}×${rows} — ${describeLayer(layer)}`;

    const grid = this.els.previewGrid;
    grid.innerHTML = '';
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    grid.style.aspectRatio = `${cols} / ${rows}`;
    const fontsList = Array.isArray(customFonts) ? customFonts : [];
    const isBold = tileFontBold !== undefined ? Boolean(tileFontBold) : true;
    const isItalic = Boolean(tileFontItalic);
    const isUnderline = Boolean(tileFontUnderline);

    grid.style.setProperty('--cols', String(cols));
    grid.style.setProperty('--rows', String(rows));
    grid.style.setProperty('--shade-opacity', String(shadeOpacity ?? 0.65));
    grid.style.setProperty('--tile-font-family', getTileFontFamily(tileFont || 'sans', fontsList));
    const fs = Number(tileFontSize);
    grid.style.setProperty('--tile-font-mult', String((Number.isFinite(fs) ? Math.max(50, Math.min(150, Math.round(fs))) : 100) / 100));
    grid.style.setProperty('--tile-font-weight', isBold ? '700' : '400');
    grid.style.setProperty('--tile-font-style', isItalic ? 'italic' : 'normal');
    grid.style.setProperty('--tile-text-decoration', isUnderline ? 'underline' : 'none');
    const bw = Number(borderWidth);
    grid.style.setProperty('--tile-border-width', `${Number.isFinite(bw) ? Math.max(0, Math.min(6, Math.round(bw))) : 1}px`);
    const sbw = secBarBorderWidth === null || secBarBorderWidth === undefined || secBarBorderWidth === ''
      ? NaN
      : Number(secBarBorderWidth);
    grid.style.setProperty('--sec-bar-border-width', `${Number.isFinite(sbw) ? Math.max(0, Math.min(4, Math.round(sbw))) : 1}px`);

    const curSchemeIdx = this.schemes.findIndex((x) => x.id === this.draft.id);
    let nextSchemeObj = null;
    if (curSchemeIdx >= 0 && curSchemeIdx + 1 < this.schemes.length) {
      nextSchemeObj = this.schemes[curSchemeIdx + 1];
    } else if (curSchemeIdx === 0 && this.schemes.length === 1) {
      const enabledIndices = getEnabledLayerIndices(this.draft);
      const lastL = this.draft.layers[enabledIndices[enabledIndices.length - 1]];
      if (lastL && lastL.type !== 'fringe') {
        nextSchemeObj = { layers: [createLayerDefaults('fringe', cols, rows)] };
      }
    }

    const previewScheme = isDisabledLayer
      ? {
          ...this.draft,
          layers: this.draft.layers.map((l, idx) =>
            idx === this.selectedLayerIdx ? { ...l, enabled: true } : l
          ),
        }
      : this.draft;

    const solved = createSolvedBoard(cols, rows);
    for (let i = 0; i < solved.length; i++) {
      const tileVal = solved[i];
      const cell = document.createElement('div');
      cell.className = 'scheme-preview-cell';

      if (tileVal === 0) {
        cell.classList.add('is-blank');
        grid.appendChild(cell);
        continue;
      }

      const style = getCustomSchemeTileStyle(
        previewScheme,
        this.selectedLayerIdx,
        tileVal,
        cols,
        rows,
        nextSchemeObj
      );
      cell.style.backgroundColor = style.bg;
      cell.style.color = style.text;
      cell.classList.toggle('is-shaded', Boolean(style.shaded));

      const label = document.createElement('span');
      label.className = `scheme-preview-label${style.secondaryBarColor ? ' has-sec-bar' : ''}`;
      label.textContent = formatTileNumber(tileVal, numberBase || 10);
      cell.appendChild(label);

      if (style.secondaryBarColor) {
        const bar = document.createElement('span');
        bar.className = 'tile-sec-bar';
        bar.style.backgroundColor = style.secondaryBarColor;
        cell.appendChild(bar);
      }

      if (isPaint) {
        cell.classList.add('is-paintable');
        const paintThis = () => {
          if (!layer.tileColors) layer.tileColors = {};
          layer.tileColors[String(tileVal)] = this.paintColor;
          cell.style.backgroundColor = this.paintColor;
          this._syncDraftIntoList();
        };
        cell.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          this.isPainting = true;
          paintThis();
        });
        cell.addEventListener('pointerenter', () => {
          if (this.isPainting) paintThis();
        });
      }

      grid.appendChild(cell);
    }
  }
}
