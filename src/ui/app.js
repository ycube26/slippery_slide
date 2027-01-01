/**
 * Main application controller for Slippery Slide.
 * Connects puzzle engine, Web Worker solver, GPU board renderer, replay workbench,
 * session stats, localStorage persistence, URL challenge sharing, and Web Audio cues.
 */

import {
  TILE_FONT_OPTIONS,
  buildExclusiveBlockShadeMask,
  createLayerDefaults,
  describeLayer,
  findNextUnsolvedBlock,
  findParentBlockGridLayer,
  getEnabledLayerIndices,
  getLayerBlockGrid,
  isBlockGridLayer,
  isBlockSolved,
  isInnerBlockLayer,
  isTileShaded,
  resolveActiveLayerIndex,
  validateCustomScheme,
} from '../engine/colors.js';
import { AudioCues } from '../engine/audio.js';
import {
  OPPOSITE_DIR,
  applyCellSlide,
  applyMoveSequence,
  applySingleMove,
  countMTM,
  createSolvedBoard,
  fixParity,
  formatCompressedMoves,
  formatScramble,
  formatTileNumber,
  generateDrillBoard,
  generateScramble,
  isDrillSupported,
  isSolved,
  isSolvable,
  parseState,
  serializeState,
  validateDimensions,
} from '../engine/puzzle.js';
import {
  computeSessionStats,
  formatCategoryLabel,
  formatMoves,
  formatStatValue,
  formatTime,
  formatTimestamp,
  formatTPS,
  getCategoryKey,
} from '../engine/stats.js';
import {
  createSessionRecord,
  encodeChallengeURL,
  exportSessionJSON,
  generateRelayStages,
  loadStore,
  parseChallengeParams,
  parseImportJSON,
  sanitizeCustomFonts,
  sanitizeRelayStages,
  saveStore,
} from '../engine/storage.js';
import { BoardView } from './board.js';
import { ReplayController } from './replay.js';
import { SchemeEditor } from './scheme_editor.js';

const STATS_METRIC_META = {
  time: { bestLabel: 'Best Time', meanLabel: 'Mean Time' },
  tps: { bestLabel: 'Best TPS', meanLabel: 'Mean TPS' },
  moves: { bestLabel: 'Best STM', meanLabel: 'Mean STM' },
};

const RELAY_PRESETS = {
  '2-4': [[2, 2], [3, 3], [4, 4]],
  '2-5': [[2, 2], [3, 3], [4, 4], [5, 5]],
  '3-5': [[3, 3], [4, 4], [5, 5]],
};

const KEY_TO_DIR = {
  ArrowUp: 'U',
  ArrowDown: 'D',
  ArrowLeft: 'L',
  ArrowRight: 'R',
  KeyW: 'U',
  KeyS: 'D',
  KeyA: 'L',
  KeyD: 'R',
  KeyI: 'U',
  KeyK: 'D',
  KeyJ: 'L',
  KeyL: 'R',
};

const KEY_TO_SIZE = {
  Digit3: 3, Numpad3: 3,
  Digit4: 4, Numpad4: 4,
  Digit5: 5, Numpad5: 5,
  Digit6: 6, Numpad6: 6,
  Digit7: 7, Numpad7: 7,
  Digit8: 8, Numpad8: 8,
  Digit9: 9, Numpad9: 9,
  Digit0: 10, Numpad0: 10,
};

const MODIFIER_CODES = new Set([
  'ShiftLeft', 'ShiftRight',
  'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight',
  'MetaLeft', 'MetaRight',
]);

function formatKeyCode(code) {
  if (!code) return '?';
  const specials = {
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    Backquote: '`',
    Space: 'Space',
    Tab: 'Tab',
    Enter: 'Enter',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
  };
  if (specials[code]) return specials[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num${code.slice(6)}`;
  return code;
}

const $ = (id) => document.getElementById(id);

class SlidyApp {
  constructor() {
    this.store = loadStore();
    this.settings = this.store.settings;
    this.audio = new AudioCues(this.settings.soundEnabled);

    // Active puzzle state
    this.mode = this.settings.mode || 'standard';
    this.drillType = this.settings.drillType || 'fringe';
    this.marathonCount = this.settings.marathonCount || 5;
    this.relayPreset = this.settings.relayPreset || '2-4';
    this.relayReverse = Boolean(this.settings.relayReverse);
    this.relayNxnRange = this.settings.relayNxnRange || '2-6';
    this.relayHeightRange = this.settings.relayHeightRange || '2-6';
    this.relayHeightFixed = Number.isInteger(this.settings.relayHeightFixed) ? this.settings.relayHeightFixed : 6;
    this.relayWidthRange = this.settings.relayWidthRange || '2-6';
    this.relayWidthFixed = Number.isInteger(this.settings.relayWidthFixed) ? this.settings.relayWidthFixed : 6;
    this.customRelayStages = sanitizeRelayStages(this.settings.customRelayStages);
    this.relayDraftStages = this.customRelayStages.map(([c, r]) => [c, r]);
    this.cols = this.settings.cols || 4;
    this.rows = this.settings.rows || 4;

    this.board = [];
    this.initialBoard = [];
    this.solveState = 'idle'; // 'idle' | 'inspecting' | 'running' | 'solved'
    this.assisted = false;
    this.isRetryAttempt = false;
    this.stmMoves = [];
    this.moveEvents = []; // { dir, count, t }

    // Timer state
    this.timerStartPerf = 0;
    this.elapsedMs = 0;
    this.rafId = null;
    this.inspectionStartPerf = 0;
    this.inspectionRafId = null;

    // Multi-puzzle session progress (Marathon / Relay)
    this.seriesIndex = 0;
    this.seriesStartPerf = 0;
    this.seriesElapsedMs = 0;
    this.seriesSTM = 0;
    this.seriesMTM = 0;
    this.seriesMovesAll = [];

    // Custom scramble editor state
    this.customDraft = [];
    this.customSelectedIdx = -1;

    // Solver Web Worker state
    this.worker = null;
    this.workerJobId = 0;
    this.activeJob = null; // { id, purpose: 'hint' | 'assistant' | 'replay', solveId? }

    // Last toast timeout
    this.toastTimer = null;
    this.recordingBind = null; // null | 'prev' | 'next'
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null; // null = use saved layer mask; Array<number> = live override
    this.runtimeShadedLayer = null; // { type, blockW, blockH } | null when driven by Grids Auto-Focus
    this.lastBlockGridLayer = null; // last visited solid grid filter layer for Auto-Focus
    this.gridsAutoFocusActive = false; // true while Grids Auto-Focus Shading owns active shading
    this.gridsAutoFocusBlock = -1; // currently focused unsolved block index under Auto-Focus
    this._lastEnteredSchemeKey = null; // "<colorScheme>:<layerIndex>"
    this.solveVisualTimeline = []; // per-move visual snapshots recorded during active solve
    this.sessionEditMode = null; // null | 'new' | 'rename'

    this._initViews();
    this._bindEvents();

    // Check URL challenge parameters on boot
    const challenge = parseChallengeParams(window.location.search);
    if (challenge) {
      this.cols = challenge.cols;
      this.rows = challenge.rows;
      this.mode = challenge.mode || 'custom';
      if (challenge.drillType) this.drillType = challenge.drillType;
      this.settings.colorScheme = this._getColorSchemeForSize();
      this._applySettingsToUI();
      this.loadBoard(challenge.board, this.cols, this.rows, true);
      this._showToast(`Loaded shared ${this.cols}×${this.rows} challenge.`);
    } else {
      this._ensureSupportedMode();
      this.settings.colorScheme = this._getColorSchemeForSize();
      this._applySettingsToUI();
      this.newScramble();
    }

    this._syncModeControls();
    this._renderStats();
    this._renderHistory();
  }

  _initViews() {
    this.boardView = new BoardView($('sim-board'), {
      interactive: true,
      onCellSlide: (cellIdx) => this.handleCellSlide(cellIdx),
      onDirMove: (dir) => this.handleDirMove(dir),
    });

    this.replay = new ReplayController({
      boardEl: $('replay-board'),
      els: {
        emptyState: $('replay-empty'),
        content: $('replay-content'),
        metaTitle: $('replay-meta-title'),
        metaSummary: $('replay-meta-summary'),
        schemeBadge: $('replay-scheme-badge'),
        trackUserBtn: $('replay-track-user'),
        trackSolverBtn: $('replay-track-solver'),
        btnFirst: $('rp-first'),
        btnPrev: $('rp-prev'),
        btnPlay: $('rp-play'),
        btnNext: $('rp-next'),
        btnLast: $('rp-last'),
        paceSelect: $('rp-pace'),
        speedSelect: $('rp-speed'),
        scrubber: $('rp-scrubber'),
        stepReadout: $('rp-step-readout'),
        notationToggle: $('rp-notation-toggle'),
        notationStrip: $('rp-notation-strip'),
        btnCopyRecon: $('rp-copy-recon'),
        btnCopyScramble: $('rp-copy-scramble'),
        btnCopyShare: $('rp-copy-share'),
        btnComputeSolver: $('rp-compute-solver'),
        solverStatus: $('rp-solver-status'),
        solverMetrics: $('rp-solver-metrics'),
      },
      onRequestSolver: (solve, mode) => this.requestSolverForReplay(solve, mode),
      onCopyShare: (solve) => this._copyShareURL(solve.cols, solve.rows, solve.initialBoard, solve.mode, solve.drillType),
      getVisualSettings: (cols = this.cols, rows = this.rows) => {
        const activeCustom = this._getActiveCustomScheme(cols, rows);
        const resolvedLayerIndex = activeCustom
          ? resolveActiveLayerIndex(
              activeCustom,
              (cols === this.cols && rows === this.rows) ? (this.settings.activeLayerIndex || 0) : 0
            )
          : 0;
        return {
          ...this.settings,
          colorScheme: this._getColorSchemeForSize(cols, rows),
          activeCustomScheme: activeCustom,
          nextCustomScheme: this._getNextCustomScheme(cols, rows),
          numberBase: this._getNumberBaseForSize(cols, rows),
          activeLayerIndex: resolvedLayerIndex,
          runtimeShadedBlocks: this.runtimeShadedBlocks,
          runtimeShadedLayer: this.runtimeShadedLayer,
          customFonts: Array.isArray(this.settings.customFonts) ? this.settings.customFonts : [],
          tileFontBold: this.settings.tileFontBold !== false,
          tileFontItalic: Boolean(this.settings.tileFontItalic),
          tileFontUnderline: Boolean(this.settings.tileFontUnderline),
          boardSize: this.settings.boardSize ?? 480,
          secBarBorderWidth: this.settings.secBarBorderWidth ?? 1,
        };
      },
      onToast: (msg) => this._showToast(msg),
    });

    this.schemeEditor = new SchemeEditor({
      dialog: $('scheme-dialog'),
      getSchemes: () => this._getCustomSchemesForSize(),
      getContext: () => ({
        cols: this.cols,
        rows: this.rows,
        colorScheme: this._getColorSchemeForSize(),
        shadeOpacity: this.settings.shadeOpacity ?? 0.65,
        tileFont: this.settings.tileFont || 'sans',
        customFonts: Array.isArray(this.settings.customFonts) ? this.settings.customFonts : [],
        tileFontSize: this.settings.tileFontSize ?? 100,
        tileFontBold: this.settings.tileFontBold !== false,
        tileFontItalic: Boolean(this.settings.tileFontItalic),
        tileFontUnderline: Boolean(this.settings.tileFontUnderline),
        numberBase: this._getNumberBaseForSize(),
        borderWidth: this.settings.borderWidth ?? 1,
        secBarBorderWidth: this.settings.secBarBorderWidth ?? 1,
      }),
      onSave: (schemes, activateId) => {
        const prevCtx = this._getCurrentSchemeTransitionContext();
        this._setCustomSchemesForSize(schemes);
        if (activateId) {
          this._setColorSchemeForCurrentSize(`custom:${activateId}`);
          const nextActive = this._getActiveCustomScheme();
          this.settings.activeLayerIndex = nextActive ? resolveActiveLayerIndex(nextActive, 0) : 0;
          this.focusedBlockIdx = -1;
          this.runtimeShadedBlocks = null;
          this.runtimeShadedLayer = null;
          this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
          this._showToast(`Custom color scheme saved and activated for ${this.cols}×${this.rows}.`);
        } else {
          const curScheme = this._getColorSchemeForSize();
          if (typeof curScheme === 'string' && curScheme.startsWith('custom:')) {
            const curId = curScheme.slice('custom:'.length);
            if (!schemes.some((s) => s.id === curId)) {
              this._setColorSchemeForCurrentSize('fringe');
              this.settings.activeLayerIndex = 0;
              this.runtimeShadedBlocks = null;
              this.runtimeShadedLayer = null;
              this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
            } else {
              const curActive = this._getActiveCustomScheme();
              if (curActive) {
                this.settings.activeLayerIndex = resolveActiveLayerIndex(curActive, this.settings.activeLayerIndex || 0);
              }
            }
          } else {
            this.settings.colorScheme = curScheme;
          }
        }
        this._persistAndApplySettings();
        this._recordVisualSnapshot();
      },
      onToast: (msg) => this._showToast(msg),
    });
  }

  _bindEvents() {
    // Tab navigation
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.switchTab(btn.dataset.tab));
    });

    // Topbar quick toggles
    $('quick-input-btn').addEventListener('click', () => {
      this.settings.inputMode = this.settings.inputMode === 'hover' ? 'click' : 'hover';
      this._persistAndApplySettings();
    });
    $('quick-sound-btn').addEventListener('click', () => {
      this.settings.soundEnabled = !this.settings.soundEnabled;
      this._persistAndApplySettings();
    });
    $('quick-theme-btn').addEventListener('click', () => {
      this.settings.theme = this.settings.theme === 'dark' ? 'light' : 'dark';
      this._persistAndApplySettings();
    });

    // Mode selector chips
    $('mode-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      const mode = btn.dataset.mode;
      const drill = btn.dataset.drill || null;
      this.setMode(mode, drill);
    });

    // Size presets
    $('size-presets').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      this.setSize(parseInt(btn.dataset.cols, 10), parseInt(btn.dataset.rows, 10));
    });
    $('btn-apply-size').addEventListener('click', () => {
      try {
        const dims = validateDimensions($('input-cols').value, $('input-rows').value);
        this.setSize(dims.cols, dims.rows);
      } catch (err) {
        this._showToast(err.message);
      }
    });

    // Marathon & Relay sub-selectors
    $('marathon-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      this.marathonCount = parseInt(btn.dataset.count, 10);
      this.settings.marathonCount = this.marathonCount;
      saveStore(this.store);
      this._syncModeControls();
      this.newScramble();
      this._renderStats();
    });
    $('btn-apply-marathon').addEventListener('click', () => this._applyCustomMarathonCount());
    $('input-marathon-count').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._applyCustomMarathonCount();
      }
    });
    $('relay-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      this.relayPreset = btn.dataset.relay;
      this.settings.relayPreset = this.relayPreset;
      if (this.relayPreset === 'custom') {
        this.relayDraftStages = this.customRelayStages.map(([c, r]) => [c, r]);
      }
      saveStore(this.store);
      this._syncModeControls();
      this.newScramble();
      this._renderStats();
    });
    $('btn-relay-reverse').addEventListener('click', () => {
      this.relayReverse = !this.relayReverse;
      this.settings.relayReverse = this.relayReverse;
      saveStore(this.store);
      this._syncModeControls();
      this.newScramble();
      this._renderStats();
      this._showToast(`Relay order: ${this.relayReverse ? 'Reversed' : 'Normal'}.`);
    });
    $('input-relay-nxn-range').addEventListener('input', () => this._renderRelayTabPreviews());
    $('input-relay-nxn-range').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._applyNxnRelay();
      }
    });
    $('btn-relay-nxn-apply').addEventListener('click', () => this._applyNxnRelay());

    ['input-relay-height-range', 'input-relay-height-fixed'].forEach((id) => {
      $(id).addEventListener('input', () => this._renderRelayTabPreviews());
      $(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this._applyHeightRelay();
        }
      });
    });
    $('btn-relay-height-apply').addEventListener('click', () => this._applyHeightRelay());

    ['input-relay-width-range', 'input-relay-width-fixed'].forEach((id) => {
      $(id).addEventListener('input', () => this._renderRelayTabPreviews());
      $(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this._applyWidthRelay();
        }
      });
    });
    $('btn-relay-width-apply').addEventListener('click', () => this._applyWidthRelay());
    $('relay-quick-add').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      if (!btn) return;
      this._addRelayDraftStage(btn.dataset.cols, btn.dataset.rows);
    });
    $('btn-relay-add').addEventListener('click', () => {
      this._addRelayDraftStage($('input-relay-cols').value, $('input-relay-rows').value);
    });
    ['input-relay-cols', 'input-relay-rows'].forEach((id) => {
      $(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this._addRelayDraftStage($('input-relay-cols').value, $('input-relay-rows').value);
        }
      });
    });
    $('btn-relay-clear').addEventListener('click', () => {
      this.relayDraftStages = [];
      this._renderRelayBuilder();
    });
    $('btn-relay-apply').addEventListener('click', () => this._applyCustomRelay());

    // Primary board actions
    $('btn-scramble').addEventListener('click', () => this.newScramble());
    $('btn-retry').addEventListener('click', () => this.retrySameScramble());
    $('btn-hint').addEventListener('click', () => this.requestHint());
    $('btn-schemes-open').addEventListener('click', () => this.schemeEditor.open());
    $('layer-prev-btn').addEventListener('click', () => this.stepLayer(-1));
    $('layer-next-btn').addEventListener('click', () => this.stepLayer(1));
    $('layer-edit-btn').addEventListener('click', () => this.schemeEditor.open());
    $('set-edit-schemes').addEventListener('click', () => this.schemeEditor.open());
    $('btn-undo').addEventListener('click', () => this.undoMove());
    $('btn-custom-open').addEventListener('click', () => this.openCustomDialog());
    $('btn-share').addEventListener('click', () => {
      this._copyShareURL(this.cols, this.rows, this.initialBoard, this.mode, this.drillType);
    });

    // Sidebar Solver Assistant
    $('btn-solve-current').addEventListener('click', () => this.requestAssistantSolve());
    $('btn-solve-cancel').addEventListener('click', () => this.cancelActiveSolver());
    $('btn-open-last-replay').addEventListener('click', () => {
      if (this.store.solves.length > 0) {
        this.openSolveInReplay(this.store.solves[this.store.solves.length - 1]);
      } else {
        this._showToast('No solves recorded yet.');
      }
    });
    $('btn-view-all-history').addEventListener('click', () => this.switchTab('history'));

    // History controls
    $('history-session-filter').addEventListener('change', () => this._renderHistory());
    $('history-filter').addEventListener('change', () => this._renderHistory());
    $('btn-export-json').addEventListener('click', () => this._exportJSON());

    // Session controls
    $('session-select').addEventListener('change', (e) => {
      const nextId = e.target.value;
      const target = this.store.sessions.find((s) => s.id === nextId);
      if (!target) return;
      this.store.activeSessionId = nextId;
      saveStore(this.store);
      this._closeSessionEditor();
      $('history-session-filter').value = nextId;
      this._renderStats();
      this._renderHistory();
      this._showToast(`Switched to "${target.name}".`);
    });
    $('btn-session-new').addEventListener('click', () => this._openSessionEditor('new'));
    $('btn-session-rename').addEventListener('click', () => this._openSessionEditor('rename'));
    $('btn-session-delete').addEventListener('click', () => this._deleteActiveSession());
    $('btn-session-save').addEventListener('click', () => this._saveSessionEditor());
    $('btn-session-cancel').addEventListener('click', () => this._closeSessionEditor());
    $('stats-metric-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-btn');
      const metric = btn?.dataset.metric;
      if (metric && STATS_METRIC_META[metric] && this.settings.statsMetric !== metric) {
        this.settings.statsMetric = metric;
        saveStore(this.store);
        this._renderStats();
      }
    });
    $('session-name-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._saveSessionEditor();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._closeSessionEditor();
      }
    });
    $('input-import-json').addEventListener('change', (e) => this._importJSON(e));
    $('btn-clear-category').addEventListener('click', () => this._clearHistory(false));
    $('btn-clear-all').addEventListener('click', () => this._clearHistory(true));

    // Settings controls
    $('set-input-mode').addEventListener('change', (e) => {
      this.settings.inputMode = e.target.value;
      this._persistAndApplySettings();
    });
    $('set-multi-tile').addEventListener('change', (e) => {
      this.settings.multiTile = e.target.checked;
      this._persistAndApplySettings();
    });
    $('set-key-direction').addEventListener('change', (e) => {
      this.settings.keyDirection = e.target.value;
      saveStore(this.store);
    });
    $('bind-prev-scheme').addEventListener('click', () => this._toggleRecordBind('prev'));
    $('bind-next-scheme').addEventListener('click', () => this._toggleRecordBind('next'));
    $('bind-reset-scheme').addEventListener('click', () => {
      this.recordingBind = null;
      this.settings.keyPrevScheme = 'BracketLeft';
      this.settings.keyNextScheme = 'BracketRight';
      this._persistAndApplySettings();
      this._showToast('Saved scheme keybinds reset to [ and ].');
    });
    $('set-delete-scheme').addEventListener('click', () => this.deleteActiveCustomScheme());
    $('set-inspection').addEventListener('change', (e) => {
      this.settings.inspectionEnabled = e.target.checked;
      saveStore(this.store);
    });
    $('set-sound').addEventListener('change', (e) => {
      this.settings.soundEnabled = e.target.checked;
      this._persistAndApplySettings();
    });
    $('set-theme').addEventListener('change', (e) => {
      this.settings.theme = e.target.value;
      this._persistAndApplySettings();
    });
    $('set-color-scheme').addEventListener('change', (e) => {
      const prevCtx = this._getCurrentSchemeTransitionContext();
      this._setColorSchemeForCurrentSize(e.target.value);
      const nextActive = this._getActiveCustomScheme();
      this.settings.activeLayerIndex = nextActive ? resolveActiveLayerIndex(nextActive, 0) : 0;
      this.focusedBlockIdx = -1;
      this.runtimeShadedBlocks = null;
      this.runtimeShadedLayer = null;
      this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
      this._persistAndApplySettings();
      this._recordVisualSnapshot();
    });
    $('set-tile-font').addEventListener('change', (e) => {
      this.settings.tileFont = e.target.value;
      this._persistAndApplySettings();
    });
    $('set-font-upload').addEventListener('change', (e) => this._handleCustomFontUpload(e));
    $('set-font-bold').addEventListener('click', () => {
      this.settings.tileFontBold = this.settings.tileFontBold === false;
      this._persistAndApplySettings();
    });
    $('set-font-italic').addEventListener('click', () => {
      this.settings.tileFontItalic = !this.settings.tileFontItalic;
      this._persistAndApplySettings();
    });
    $('set-font-underline').addEventListener('click', () => {
      this.settings.tileFontUnderline = !this.settings.tileFontUnderline;
      this._persistAndApplySettings();
    });
    this._bindSliderPair({
      rangeId: 'set-board-size',
      numId: 'set-board-size-num',
      min: 240,
      max: 840,
      getCurrent: () => this.settings.boardSize ?? 480,
      applyValue: (val) => {
        this.settings.boardSize = val;
        this._persistAndApplySettings();
      },
    });
    this._bindSliderPair({
      rangeId: 'set-tile-font-size',
      numId: 'set-tile-font-size-num',
      min: 50,
      max: 150,
      getCurrent: () => this.settings.tileFontSize ?? 100,
      applyValue: (val) => {
        this.settings.tileFontSize = val;
        this._persistAndApplySettings();
      },
    });
    $('set-number-base-num').addEventListener('input', (e) => {
      const raw = e.target.value.trim();
      if (!raw) return;
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      const rounded = Math.round(n);
      if (rounded >= 2 && rounded <= 36) {
        this._setNumberBaseForCurrentSize(rounded);
        this._persistAndApplySettings();
      }
    });
    $('set-number-base-num').addEventListener('change', (e) => {
      const raw = e.target.value.trim();
      const n = raw === '' ? NaN : Number(raw);
      const clamped = Number.isFinite(n)
        ? Math.max(2, Math.min(36, Math.round(n)))
        : this._getNumberBaseForSize();
      e.target.value = String(clamped);
      this._setNumberBaseForCurrentSize(clamped);
      this._persistAndApplySettings();
    });
    $('set-number-base-num').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.target.blur();
      }
    });
    this._bindSliderPair({
      rangeId: 'set-border-width',
      numId: 'set-border-width-num',
      min: 0,
      max: 6,
      getCurrent: () => this.settings.borderWidth ?? 1,
      applyValue: (val) => {
        this.settings.borderWidth = val;
        this._persistAndApplySettings();
      },
    });
    this._bindSliderPair({
      rangeId: 'set-sec-bar-border',
      numId: 'set-sec-bar-border-num',
      min: 0,
      max: 4,
      getCurrent: () => this.settings.secBarBorderWidth ?? 1,
      applyValue: (val) => {
        this.settings.secBarBorderWidth = val;
        this._persistAndApplySettings();
      },
    });
    this._bindSliderPair({
      rangeId: 'set-shade-opacity',
      numId: 'set-shade-opacity-num',
      min: 20,
      max: 85,
      getCurrent: () => Math.round((this.settings.shadeOpacity ?? 0.65) * 100),
      applyValue: (val) => {
        this.settings.shadeOpacity = val / 100;
        this._persistAndApplySettings();
        this._recordVisualSnapshot();
      },
    });
    $('set-grids-autofocus').addEventListener('change', (e) => {
      this.settings.gridsAutoFocus = e.target.checked;
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
      if (!this.settings.gridsAutoFocus) {
        this.runtimeShadedBlocks = null;
        this.runtimeShadedLayer = null;
        this.focusedBlockIdx = -1;
      }
      this._persistAndApplySettings();
      this._recordVisualSnapshot();
    });
    $('set-grids-focus-source').addEventListener('change', (e) => {
      this._setGridsFocusSourceForCurrentSize(e.target.value || 'auto');
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
      this._persistAndApplySettings();
    });
    this._bindSliderPair({
      rangeId: 'set-slide-ms',
      numId: 'set-slide-ms-num',
      min: 0,
      max: 120,
      getCurrent: () => this.settings.slideMs ?? 0,
      applyValue: (val) => {
        this.settings.slideMs = val;
        this._persistAndApplySettings();
      },
    });
    $('set-show-numbers').addEventListener('change', (e) => {
      this.settings.showNumbers = e.target.checked;
      this._persistAndApplySettings();
    });
    $('set-custom-image').addEventListener('change', (e) => this._handleCustomImageUpload(e));
    $('set-clear-image').addEventListener('click', () => {
      this.settings.customImageDataUrl = null;
      if (this.settings.colorSchemeByPuzzle && typeof this.settings.colorSchemeByPuzzle === 'object') {
        for (const [k, v] of Object.entries(this.settings.colorSchemeByPuzzle)) {
          if (v === 'image') this.settings.colorSchemeByPuzzle[k] = 'fringe';
        }
      }
      if (this.settings.colorScheme === 'image') this.settings.colorScheme = 'fringe';
      this._persistAndApplySettings();
      this._recordVisualSnapshot();
      this._showToast('Custom image cleared.');
    });

    // Custom scramble dialog
    $('custom-close-btn').addEventListener('click', () => $('custom-dialog').close());
    $('custom-cancel-btn').addEventListener('click', () => $('custom-dialog').close());
    $('custom-fix-parity').addEventListener('click', () => {
      this.customDraft = fixParity(this.customDraft, this.cols, this.rows);
      this._renderCustomPreview();
    });
    $('custom-reset-solved').addEventListener('click', () => {
      this.customDraft = createSolvedBoard(this.cols, this.rows);
      this.customSelectedIdx = -1;
      this._renderCustomPreview();
    });
    $('custom-apply-state').addEventListener('click', () => {
      const parsed = parseState($('custom-state-input').value, this.cols, this.rows);
      if (!parsed) {
        this._setCustomError(`Expected a permutation of 0..${this.cols * this.rows - 1} (${this.cols * this.rows} numbers).`);
        return;
      }
      this._setCustomError('');
      this.customDraft = parsed;
      this._renderCustomPreview();
    });
    $('custom-apply-moves').addEventListener('click', () => {
      const seq = $('custom-moves-input').value.trim();
      if (!seq) return;
      const base = createSolvedBoard(this.cols, this.rows);
      const res = applyMoveSequence(base, this.cols, this.rows, seq);
      this.customDraft = res.board;
      this._setCustomError(res.invalidCount ? `Note: skipped ${res.invalidCount} out-of-bounds move(s).` : '');
      this._renderCustomPreview();
    });
    $('custom-load-btn').addEventListener('click', () => {
      if (!isSolvable(this.customDraft, this.cols, this.rows)) {
        this._setCustomError('Board is unsolvable. Click "Fix Parity" first.');
        return;
      }
      $('custom-dialog').close();
      this.mode = 'custom';
      this._syncModeControls();
      this.loadBoard(this.customDraft, this.cols, this.rows, true);
      this._showToast('Custom scramble loaded.');
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => this._handleKeyDown(e));
  }

  _bindSliderPair({ rangeId, numId, min, max, getCurrent, applyValue }) {
    const rangeEl = $(rangeId);
    const numEl = $(numId);
    const clamp = (n) => Math.max(min, Math.min(max, Math.round(n)));

    rangeEl.addEventListener('input', () => {
      const n = Number(rangeEl.value);
      const v = Number.isFinite(n) ? clamp(n) : clamp(getCurrent());
      numEl.value = String(v);
      applyValue(v);
    });

    numEl.addEventListener('input', () => {
      const raw = numEl.value.trim();
      if (!raw) return;
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      const rounded = Math.round(n);
      if (rounded >= min && rounded <= max) {
        rangeEl.value = String(rounded);
        applyValue(rounded);
      }
    });

    numEl.addEventListener('change', () => {
      const raw = numEl.value.trim();
      const n = raw === '' ? NaN : Number(raw);
      const v = Number.isFinite(n) ? clamp(n) : clamp(getCurrent());
      numEl.value = String(v);
      rangeEl.value = String(v);
      applyValue(v);
    });

    numEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        numEl.blur();
      }
    });
  }

  _persistAndApplySettings() {
    saveStore(this.store);
    this._applySettingsToUI();
    this.replay.syncVisualSettings();
  }

  _applySettingsToUI() {
    const s = this.settings;
    document.documentElement.dataset.theme = s.theme === 'light' ? 'light' : 'dark';
    this.audio.setEnabled(s.soundEnabled);

    $('quick-input-label').textContent = s.inputMode === 'hover' ? 'Hover' : 'Click';
    $('quick-sound-label').textContent = s.soundEnabled ? 'On' : 'Off';
    $('quick-sound-btn').setAttribute('aria-pressed', String(s.soundEnabled));
    $('quick-theme-label').textContent = s.theme === 'light' ? 'Light' : 'Dark';

    $('set-input-mode').value = s.inputMode;
    $('set-multi-tile').checked = Boolean(s.multiTile);
    $('set-key-direction').value = s.keyDirection;
    $('set-inspection').checked = Boolean(s.inspectionEnabled);
    $('set-sound').checked = Boolean(s.soundEnabled);
    $('set-theme').value = s.theme;
    this._syncColorSchemeSelect();
    this._syncCustomFontsStyle();
    this._syncTileFontSelect();
    this._renderCustomFontList();
    const fontBold = s.tileFontBold !== false;
    const fontItalic = Boolean(s.tileFontItalic);
    const fontUnderline = Boolean(s.tileFontUnderline);
    $('set-font-bold').setAttribute('aria-pressed', String(fontBold));
    $('set-font-italic').setAttribute('aria-pressed', String(fontItalic));
    $('set-font-underline').setAttribute('aria-pressed', String(fontUnderline));
    const rawBoardSize = Number(s.boardSize);
    const boardSize = Number.isFinite(rawBoardSize) ? Math.max(240, Math.min(840, Math.round(rawBoardSize))) : 480;
    $('set-board-size').value = String(boardSize);
    if (document.activeElement !== $('set-board-size-num')) {
      $('set-board-size-num').value = String(boardSize);
    }
    const rawFs = Number(s.tileFontSize);
    const fs = Number.isFinite(rawFs) ? Math.max(50, Math.min(150, Math.round(rawFs))) : 100;
    $('set-tile-font-size').value = String(fs);
    if (document.activeElement !== $('set-tile-font-size-num')) {
      $('set-tile-font-size-num').value = String(fs);
    }
    const base = this._getNumberBaseForSize();
    $('set-base-puzzle-label').textContent = `${this.cols}×${this.rows}`;
    if (document.activeElement !== $('set-number-base-num')) {
      $('set-number-base-num').value = String(base);
    }
    const rawBw = Number(s.borderWidth);
    const bw = Number.isFinite(rawBw) ? Math.max(0, Math.min(6, Math.round(rawBw))) : 1;
    $('set-border-width').value = String(bw);
    if (document.activeElement !== $('set-border-width-num')) {
      $('set-border-width-num').value = String(bw);
    }
    const rawSbw = s.secBarBorderWidth === null || s.secBarBorderWidth === undefined || s.secBarBorderWidth === ''
      ? NaN
      : Number(s.secBarBorderWidth);
    const sbw = Number.isFinite(rawSbw) ? Math.max(0, Math.min(4, Math.round(rawSbw))) : 1;
    $('set-sec-bar-border').value = String(sbw);
    if (document.activeElement !== $('set-sec-bar-border-num')) {
      $('set-sec-bar-border-num').value = String(sbw);
    }
    const shadePct = Math.round((s.shadeOpacity ?? 0.65) * 100);
    $('set-shade-opacity').value = String(shadePct);
    if (document.activeElement !== $('set-shade-opacity-num')) {
      $('set-shade-opacity-num').value = String(shadePct);
    }
    $('set-grids-autofocus').checked = Boolean(s.gridsAutoFocus);
    this._syncGridsFocusSourceSelect();
    const rawMs = Number(s.slideMs);
    const ms = Number.isFinite(rawMs) ? Math.max(0, Math.min(120, Math.round(rawMs))) : 0;
    $('set-slide-ms').value = String(ms);
    if (document.activeElement !== $('set-slide-ms-num')) {
      $('set-slide-ms-num').value = String(ms);
    }
    $('set-show-numbers').checked = Boolean(s.showNumbers);

    const prevLabel = formatKeyCode(s.keyPrevScheme || 'BracketLeft');
    const nextLabel = formatKeyCode(s.keyNextScheme || 'BracketRight');
    const prevBtn = $('bind-prev-scheme');
    const nextBtn = $('bind-next-scheme');
    prevBtn.textContent = this.recordingBind === 'prev' ? 'Press key...' : `Prev: ${prevLabel}`;
    nextBtn.textContent = this.recordingBind === 'next' ? 'Press key...' : `Next: ${nextLabel}`;
    prevBtn.classList.toggle('is-recording', this.recordingBind === 'prev');
    nextBtn.classList.toggle('is-recording', this.recordingBind === 'next');
    $('shortcut-prev-scheme').textContent = prevLabel;
    $('shortcut-next-scheme').textContent = nextLabel;

    const activeScheme = this._getActiveCustomScheme();
    $('set-delete-scheme').classList.toggle('hidden', !activeScheme);
    if (activeScheme) {
      s.activeLayerIndex = resolveActiveLayerIndex(activeScheme, s.activeLayerIndex || 0);
    } else {
      s.activeLayerIndex = 0;
    }

    this.boardView.configure({
      colorScheme: s.colorScheme,
      customImageDataUrl: s.customImageDataUrl,
      customScheme: activeScheme,
      nextCustomScheme: this._getNextCustomScheme(),
      activeLayerIndex: s.activeLayerIndex || 0,
      shadedBlocks: this.runtimeShadedBlocks,
      shadingBlockLayer: this.runtimeShadedLayer,
      shadeOpacity: s.shadeOpacity ?? 0.65,
      tileFont: s.tileFont || 'sans',
      customFonts: Array.isArray(s.customFonts) ? s.customFonts : [],
      tileFontSize: s.tileFontSize ?? 100,
      tileFontBold: fontBold,
      tileFontItalic: fontItalic,
      tileFontUnderline: fontUnderline,
      boardSize,
      numberBase: this._getNumberBaseForSize(),
      borderWidth: s.borderWidth ?? 1,
      secBarBorderWidth: sbw,
      showNumbers: s.showNumbers,
      inputMode: s.inputMode,
      multiTile: s.multiTile,
      slideMs: s.slideMs,
      drillHighlight: this.mode === 'drill' ? this.drillType : null,
    });

    this._renderSchemeBar();
    this._renderLayerBar(activeScheme);
  }

  _sizeKey(cols = this.cols, rows = this.rows) {
    return `${cols}x${rows}`;
  }

  _getNumberBaseForSize(cols = this.cols, rows = this.rows) {
    const map = this.settings.numberBaseByPuzzle && typeof this.settings.numberBaseByPuzzle === 'object'
      ? this.settings.numberBaseByPuzzle
      : {};
    const raw = Number(map[this._sizeKey(cols, rows)]);
    return Number.isFinite(raw) ? Math.max(2, Math.min(36, Math.round(raw))) : 10;
  }

  _setNumberBaseForCurrentSize(base) {
    if (!this.settings.numberBaseByPuzzle || typeof this.settings.numberBaseByPuzzle !== 'object') {
      this.settings.numberBaseByPuzzle = {};
    }
    const clamped = Math.max(2, Math.min(36, Math.round(Number(base) || 10)));
    this.settings.numberBaseByPuzzle[this._sizeKey()] = clamped;
  }

  _getCustomSchemesForSize(cols = this.cols, rows = this.rows) {
    if (!this.settings.customSchemesByPuzzle || typeof this.settings.customSchemesByPuzzle !== 'object') {
      this.settings.customSchemesByPuzzle = {};
    }
    const list = this.settings.customSchemesByPuzzle[this._sizeKey(cols, rows)];
    return Array.isArray(list) ? list : [];
  }

  _setCustomSchemesForSize(schemes, cols = this.cols, rows = this.rows) {
    if (!this.settings.customSchemesByPuzzle || typeof this.settings.customSchemesByPuzzle !== 'object') {
      this.settings.customSchemesByPuzzle = {};
    }
    this.settings.customSchemesByPuzzle[this._sizeKey(cols, rows)] = schemes;
  }

  _getColorSchemeForSize(cols = this.cols, rows = this.rows) {
    const key = this._sizeKey(cols, rows);
    const map = this.settings.colorSchemeByPuzzle && typeof this.settings.colorSchemeByPuzzle === 'object'
      ? this.settings.colorSchemeByPuzzle
      : {};
    const raw = typeof map[key] === 'string' && map[key] ? map[key] : 'fringe';
    if (raw.startsWith('custom:')) {
      const id = raw.slice('custom:'.length);
      if (!this._getCustomSchemesForSize(cols, rows).some((s) => s.id === id)) {
        return 'fringe';
      }
    }
    if (raw === 'image' && !this.settings.customImageDataUrl) {
      return 'fringe';
    }
    return raw;
  }

  _setColorSchemeForCurrentSize(value) {
    if (!this.settings.colorSchemeByPuzzle || typeof this.settings.colorSchemeByPuzzle !== 'object') {
      this.settings.colorSchemeByPuzzle = {};
    }
    this.settings.colorSchemeByPuzzle[this._sizeKey()] = value;
    this.settings.colorScheme = value;
  }

  _syncPuzzleSchemeContext() {
    this.settings.colorScheme = this._getColorSchemeForSize();
    const activeScheme = this._getActiveCustomScheme();
    this.settings.activeLayerIndex = activeScheme ? resolveActiveLayerIndex(activeScheme, 0) : 0;
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    this.runtimeShadedLayer = null;
    this.lastBlockGridLayer = null;
    this.gridsAutoFocusActive = false;
    this.gridsAutoFocusBlock = -1;
    this._lastEnteredSchemeKey = `${this.settings.colorScheme}:${this.settings.activeLayerIndex}`;
    this._applySettingsToUI();
  }

  _getGridsFocusSourceForSize(cols = this.cols, rows = this.rows) {
    const map = this.settings.gridsFocusSourceByPuzzle && typeof this.settings.gridsFocusSourceByPuzzle === 'object'
      ? this.settings.gridsFocusSourceByPuzzle
      : {};
    const raw = typeof map[this._sizeKey(cols, rows)] === 'string' && map[this._sizeKey(cols, rows)]
      ? map[this._sizeKey(cols, rows)]
      : 'auto';
    if (raw === 'auto') return 'auto';
    const sep = raw.lastIndexOf(':');
    if (sep <= 0) return 'auto';
    const schemeId = raw.slice(0, sep);
    const layerIdx = parseInt(raw.slice(sep + 1), 10);
    if (!Number.isInteger(layerIdx) || layerIdx < 0) return 'auto';
    const scheme = this._getCustomSchemesForSize(cols, rows).find((s) => s.id === schemeId);
    const layer = scheme?.layers?.[layerIdx];
    if (!layer || layer.enabled === false || !isBlockGridLayer(layer, cols, rows)) return 'auto';
    return raw;
  }

  _setGridsFocusSourceForCurrentSize(value) {
    if (!this.settings.gridsFocusSourceByPuzzle || typeof this.settings.gridsFocusSourceByPuzzle !== 'object') {
      this.settings.gridsFocusSourceByPuzzle = {};
    }
    this.settings.gridsFocusSourceByPuzzle[this._sizeKey()] = typeof value === 'string' && value ? value : 'auto';
  }

  _resolveSelectedFocusSource(cols = this.cols, rows = this.rows) {
    const val = this._getGridsFocusSourceForSize(cols, rows);
    if (val === 'auto') return null;
    const sep = val.lastIndexOf(':');
    if (sep <= 0) return null;
    const schemeId = val.slice(0, sep);
    const layerIdx = parseInt(val.slice(sep + 1), 10);
    if (!Number.isInteger(layerIdx) || layerIdx < 0) return null;
    const scheme = this._getCustomSchemesForSize(cols, rows).find((s) => s.id === schemeId);
    const layer = scheme?.layers?.[layerIdx];
    if (!layer || layer.enabled === false) return null;
    const grid = getLayerBlockGrid(layer, cols, rows);
    if (!grid) return null;
    return { schemeId, layerIdx, layer, grid };
  }

  _syncGridsFocusSourceSelect() {
    const sel = $('set-grids-focus-source');
    const lbl = $('set-grids-source-puzzle-label');
    if (lbl) lbl.textContent = `${this.cols}×${this.rows}`;
    if (!sel) return;

    sel.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = 'Auto (previous grid with blocks)';
    sel.appendChild(autoOpt);

    const schemes = this._getCustomSchemesForSize();
    for (const scheme of schemes) {
      if (!scheme || !Array.isArray(scheme.layers)) continue;
      scheme.layers.forEach((layer, idx) => {
        if (!layer || layer.enabled === false) return;
        const grid = getLayerBlockGrid(layer, this.cols, this.rows);
        if (!grid) return;
        const opt = document.createElement('option');
        opt.value = `${scheme.id}:${idx}`;
        opt.textContent = `${scheme.name} · L${idx + 1}: ${describeLayer(layer)} (${grid.blockCount} blocks)`;
        sel.appendChild(opt);
      });
    }

    const wanted = this._getGridsFocusSourceForSize();
    sel.value = wanted;
  }

  _getCurrentSchemeTransitionContext() {
    const scheme = this._getColorSchemeForSize();
    const activeCustom = this._getActiveCustomScheme();
    const layerIdx = activeCustom
      ? resolveActiveLayerIndex(activeCustom, this.settings.activeLayerIndex || 0)
      : 0;
    const layer = activeCustom ? activeCustom.layers[layerIdx] : null;
    return {
      schemeKey: `${scheme}:${layerIdx}`,
      layer,
    };
  }

  _handleSchemeOrLayerEntered(prevLayer, prevSchemeKey) {
    if (
      prevLayer &&
      prevLayer.enabled !== false &&
      isBlockGridLayer(prevLayer, this.cols, this.rows) &&
      !isInnerBlockLayer(prevLayer)
    ) {
      this.lastBlockGridLayer = {
        type: prevLayer.type,
        blockW: prevLayer.blockW,
        blockH: prevLayer.blockH,
      };
    }

    const curScheme = this._getColorSchemeForSize();
    const activeCustom = this._getActiveCustomScheme();
    const activeLayerIdx = activeCustom
      ? resolveActiveLayerIndex(activeCustom, this.settings.activeLayerIndex || 0)
      : 0;
    if (activeCustom) {
      this.settings.activeLayerIndex = activeLayerIdx;
    }
    const activeLayer = activeCustom ? activeCustom.layers[activeLayerIdx] : null;
    const newKey = `${curScheme}:${activeLayerIdx}`;

    if (newKey === prevSchemeKey) return;
    this._lastEnteredSchemeKey = newKey;

    if (!this.settings.gridsAutoFocus) {
      this.runtimeShadedLayer = null;
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
      return;
    }

    const selectedSource = this._resolveSelectedFocusSource();
    const innerLayerTypes = new Set(['fringe', 'fringe-layers', 'rows', 'columns', 'diagonal', 'custom-grid']);
    const innerBuiltinSchemes = new Set(['fringe', 'fringe-layers', 'rows', 'columns', 'diagonal']);
    const sameBlockGeometry = (a, b) =>
      Boolean(
        a &&
        b &&
        a.type === b.type &&
        (parseInt(a.blockW, 10) || this.cols) === (parseInt(b.blockW, 10) || this.cols) &&
        (parseInt(a.blockH, 10) || this.rows) === (parseInt(b.blockH, 10) || this.rows)
      );

    let resolved = null;
    if (selectedSource) {
      const isSelectedSourceItself =
        Boolean(activeCustom) &&
        activeCustom.id === selectedSource.schemeId &&
        activeLayerIdx === selectedSource.layerIdx;
      if (!isSelectedSourceItself) {
        let shouldTrigger = Boolean(activeLayer && isInnerBlockLayer(activeLayer));
        if (!shouldTrigger && !activeCustom && innerBuiltinSchemes.has(curScheme)) {
          shouldTrigger = true;
        } else if (!shouldTrigger && activeLayer && innerLayerTypes.has(activeLayer.type)) {
          shouldTrigger = true;
        } else if (!shouldTrigger && activeLayer && isBlockGridLayer(activeLayer, this.cols, this.rows)) {
          const activeGrid = getLayerBlockGrid(activeLayer, this.cols, this.rows);
          if (
            activeGrid &&
            !sameBlockGeometry(activeLayer, selectedSource.layer) &&
            activeGrid.blockCount >= selectedSource.grid.blockCount
          ) {
            shouldTrigger = true;
          }
        }
        if (shouldTrigger) {
          resolved = { layer: selectedSource.layer, grid: selectedSource.grid };
        }
      }
    } else {
      const isEligibleAutoTarget = Boolean(
        activeLayer &&
        (isInnerBlockLayer(activeLayer) ||
          isBlockGridLayer(activeLayer, this.cols, this.rows) ||
          innerLayerTypes.has(activeLayer.type))
      );
      if (isEligibleAutoTarget) {
        const parentResolved = findParentBlockGridLayer(
          this._getCustomSchemesForSize(),
          activeCustom?.id || null,
          activeLayerIdx,
          this.cols,
          this.rows,
          this.lastBlockGridLayer
        );
        if (parentResolved && parentResolved.grid && parentResolved.grid.blockCount > 1) {
          resolved = parentResolved;
        }
      }
    }

    if (resolved && resolved.grid && resolved.grid.blockCount > 1) {
      const nextIdx = findNextUnsolvedBlock(this.board, this.cols, this.rows, resolved.layer);
      if (nextIdx !== -1) {
        const blockCount = resolved.grid.blockCount;
        this.focusedBlockIdx = nextIdx;
        this.runtimeShadedBlocks = buildExclusiveBlockShadeMask(blockCount, nextIdx);
        this.runtimeShadedLayer = {
          type: resolved.layer.type,
          blockW: resolved.layer.blockW,
          blockH: resolved.layer.blockH,
        };
        this.gridsAutoFocusActive = true;
        this.gridsAutoFocusBlock = nextIdx;
        this._showToast(`Grids Auto-Focus: Block ${nextIdx + 1} / ${blockCount}`);
      } else {
        this.runtimeShadedBlocks = null;
        this.runtimeShadedLayer = null;
        this.focusedBlockIdx = -1;
        this.gridsAutoFocusActive = false;
        this.gridsAutoFocusBlock = -1;
      }
    } else {
      this.runtimeShadedBlocks = null;
      this.runtimeShadedLayer = null;
      this.focusedBlockIdx = -1;
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
    }
  }

  _checkGridsAutoFocusProgress() {
    if (
      !this.settings.gridsAutoFocus ||
      !this.gridsAutoFocusActive ||
      !this.runtimeShadedLayer ||
      this.gridsAutoFocusBlock < 0
    ) {
      return;
    }
    if (!isBlockSolved(this.board, this.cols, this.rows, this.runtimeShadedLayer, this.gridsAutoFocusBlock)) {
      return;
    }

    const nextIdx = findNextUnsolvedBlock(this.board, this.cols, this.rows, this.runtimeShadedLayer);
    const grid = getLayerBlockGrid(this.runtimeShadedLayer, this.cols, this.rows);
    if (nextIdx !== -1 && grid && grid.blockCount > 1) {
      this.gridsAutoFocusBlock = nextIdx;
      this.focusedBlockIdx = nextIdx;
      this.runtimeShadedBlocks = buildExclusiveBlockShadeMask(grid.blockCount, nextIdx);
      this.boardView.configure({
        shadedBlocks: this.runtimeShadedBlocks,
        shadingBlockLayer: this.runtimeShadedLayer,
      });
      this._renderLayerBar(this._getActiveCustomScheme());
      this._recordVisualSnapshot();
      this.replay.syncVisualSettings();
      this._showToast(`Grids Auto-Focus: Block ${nextIdx + 1} / ${grid.blockCount}`);
    } else {
      this.runtimeShadedBlocks = null;
      this.runtimeShadedLayer = null;
      this.focusedBlockIdx = -1;
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
      this.boardView.configure({
        shadedBlocks: null,
        shadingBlockLayer: null,
      });
      this._renderLayerBar(this._getActiveCustomScheme());
      this._recordVisualSnapshot();
      this.replay.syncVisualSettings();
    }
  }

  _renderSchemeBar() {
    const chips = $('scheme-chips');
    if (!chips) return;
    chips.innerHTML = '';

    const builtins = [
      { value: 'fringe', label: 'Fringe' },
      { value: 'fringe-layers', label: 'L-Layers' },
      { value: 'rows', label: 'Rows' },
      { value: 'columns', label: 'Columns' },
      { value: 'diagonal', label: 'Diagonal' },
      { value: 'monochrome', label: 'Mono' },
    ];
    if (this.settings.customImageDataUrl) {
      builtins.push({ value: 'image', label: 'Image' });
    }

    const saved = this._getCustomSchemesForSize();
    const curScheme = this._getColorSchemeForSize();
    const customItems = saved.map((s) => ({
      value: `custom:${s.id}`,
      label: s.name,
      isCustom: true,
    }));

    for (const item of builtins.concat(customItems)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `chip-btn${curScheme === item.value ? ' active' : ''}`;
      btn.textContent = item.label;
      if (item.isCustom) {
        btn.title = `Saved ${this.cols}×${this.rows} scheme: ${item.label}`;
      }
      btn.addEventListener('click', () => {
        const prevCtx = this._getCurrentSchemeTransitionContext();
        this._setColorSchemeForCurrentSize(item.value);
        const nextActive = this._getActiveCustomScheme();
        this.settings.activeLayerIndex = nextActive ? resolveActiveLayerIndex(nextActive, 0) : 0;
        this.focusedBlockIdx = -1;
        this.runtimeShadedBlocks = null;
        this.runtimeShadedLayer = null;
        this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
        this._persistAndApplySettings();
        this._recordVisualSnapshot();
      });
      chips.appendChild(btn);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'chip-btn';
    addBtn.textContent = '+ Custom';
    addBtn.title = `Create or edit custom color schemes for ${this.cols}×${this.rows}`;
    addBtn.addEventListener('click', () => this.schemeEditor.open());
    chips.appendChild(addBtn);
  }

  _getActiveCustomScheme(cols = this.cols, rows = this.rows) {
    const scheme = this._getColorSchemeForSize(cols, rows);
    if (typeof scheme !== 'string' || !scheme.startsWith('custom:')) return null;
    const id = scheme.slice('custom:'.length);
    const list = this._getCustomSchemesForSize(cols, rows);
    return list.find((s) => s.id === id) || null;
  }

  _getNextCustomScheme(cols = this.cols, rows = this.rows) {
    const scheme = this._getColorSchemeForSize(cols, rows);
    if (typeof scheme !== 'string' || !scheme.startsWith('custom:')) return null;
    const id = scheme.slice('custom:'.length);
    const saved = this._getCustomSchemesForSize(cols, rows);
    const curIdx = saved.findIndex((s) => s.id === id);
    if (curIdx === -1) return null;
    if (curIdx + 1 < saved.length) {
      return saved[curIdx + 1];
    }
    if (saved.length === 1) {
      const lastLayer = saved[0].layers[saved[0].layers.length - 1];
      if (lastLayer && lastLayer.type !== 'fringe') {
        return {
          id: 'fringe-fallback',
          name: 'Fringe',
          layers: [createLayerDefaults('fringe', cols, rows)],
        };
      }
    }
    return null;
  }

  _syncColorSchemeSelect() {
    const sel = $('set-color-scheme');
    const existingGroup = sel.querySelector('optgroup[data-custom-schemes]');
    if (existingGroup) existingGroup.remove();

    const list = this._getCustomSchemesForSize();
    if (list.length > 0) {
      const group = document.createElement('optgroup');
      group.label = `Custom Schemes (${this.cols}×${this.rows})`;
      group.dataset.customSchemes = '1';
      for (const s of list) {
        const opt = document.createElement('option');
        opt.value = `custom:${s.id}`;
        opt.textContent = s.name;
        group.appendChild(opt);
      }
      sel.appendChild(group);
    }

    const wanted = this._getColorSchemeForSize();
    const hasWanted = Array.from(sel.options).some((o) => o.value === wanted);
    this.settings.colorScheme = hasWanted ? wanted : 'fringe';
    sel.value = this.settings.colorScheme;
  }

  _getCustomFonts() {
    if (!Array.isArray(this.settings.customFonts)) {
      this.settings.customFonts = [];
    }
    return this.settings.customFonts;
  }

  _syncCustomFontsStyle() {
    const fonts = this._getCustomFonts();
    const rules = [];
    for (const f of fonts) {
      if (!f || typeof f.family !== 'string' || typeof f.dataUrl !== 'string') continue;
      const safeFamily = f.family.replace(/["\\\r\n]/g, '');
      const safeUrl = f.dataUrl.replace(/["\\\r\n)]/g, '');
      if (!safeFamily || !safeUrl) continue;
      rules.push(
        `@font-face {\n  font-family: "${safeFamily}";\n  src: url("${safeUrl}");\n  font-display: swap;\n}`
      );
    }
    const cssText = rules.join('\n');
    let styleEl = document.getElementById('custom-fonts-style');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'custom-fonts-style';
      document.head.appendChild(styleEl);
    }
    if (styleEl.textContent !== cssText) {
      styleEl.textContent = cssText;
      if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.load === 'function') {
        for (const f of fonts) {
          if (!f || typeof f.family !== 'string') continue;
          const safeFamily = f.family.replace(/["\\\r\n]/g, '');
          if (safeFamily) {
            document.fonts.load(`16px "${safeFamily}"`).catch(() => {});
          }
        }
      }
    }
  }

  _syncTileFontSelect() {
    const sel = $('set-tile-font');
    if (!sel) return;

    const builtinOptions = Array.isArray(TILE_FONT_OPTIONS) && TILE_FONT_OPTIONS.length > 0
      ? TILE_FONT_OPTIONS
      : Array.from(sel.querySelectorAll(':scope > option')).map((o) => ({
          id: o.value,
          label: o.textContent,
        }));

    sel.innerHTML = '';
    for (const optDef of builtinOptions) {
      const opt = document.createElement('option');
      opt.value = optDef.id;
      opt.textContent = optDef.label;
      sel.appendChild(opt);
    }

    const customFonts = this._getCustomFonts();
    if (customFonts.length > 0) {
      const group = document.createElement('optgroup');
      group.label = 'Uploaded Fonts';
      group.dataset.customFonts = '1';
      for (const f of customFonts) {
        const opt = document.createElement('option');
        opt.value = `custom:${f.id}`;
        opt.textContent = f.name;
        group.appendChild(opt);
      }
      sel.appendChild(group);
    }

    const wanted = typeof this.settings.tileFont === 'string' && this.settings.tileFont
      ? this.settings.tileFont
      : 'sans';
    const hasWanted = Array.from(sel.options).some((o) => o.value === wanted);
    this.settings.tileFont = hasWanted ? wanted : 'sans';
    sel.value = this.settings.tileFont;
  }

  _renderCustomFontList() {
    const listEl = $('custom-font-list');
    if (!listEl) return;
    const fonts = this._getCustomFonts();
    listEl.innerHTML = '';
    if (fonts.length === 0) {
      listEl.classList.add('hidden');
      return;
    }

    listEl.classList.remove('hidden');
    for (const f of fonts) {
      const chip = document.createElement('span');
      const isActive = this.settings.tileFont === `custom:${f.id}`;
      chip.className = `custom-font-chip${isActive ? ' active' : ''}`;

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'custom-font-name';
      nameBtn.textContent = f.name;
      nameBtn.title = `Use font "${f.name}"`;
      nameBtn.addEventListener('click', () => {
        this.settings.tileFont = `custom:${f.id}`;
        this._persistAndApplySettings();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'custom-font-remove';
      delBtn.textContent = '×';
      delBtn.title = `Delete uploaded font "${f.name}"`;
      delBtn.setAttribute('aria-label', `Delete uploaded font ${f.name}`);
      delBtn.addEventListener('click', () => {
        this.settings.customFonts = this._getCustomFonts().filter((x) => x.id !== f.id);
        if (this.settings.tileFont === `custom:${f.id}`) {
          this.settings.tileFont = 'sans';
        }
        this._persistAndApplySettings();
        this._showToast(`Deleted font "${f.name}".`);
      });

      chip.appendChild(nameBtn);
      chip.appendChild(delBtn);
      listEl.appendChild(chip);
    }
  }

  _handleCustomFontUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validExt = /\.(ttf|otf|woff2?)$/i.test(file.name || '');
    const validMime = /^(font\/(ttf|otf|woff2?)|application\/(font-woff2?|x-font-ttf|x-font-otf|vnd\.ms-opentype))$/i.test(file.type || '');
    if (!validExt && !validMime) {
      this._showToast('Unsupported font format. Use .ttf, .otf, .woff, or .woff2.');
      return;
    }

    const maxBytes = 2 * 1024 * 1024;
    if (file.size > maxBytes) {
      this._showToast('Font file exceeds 2 MB limit.');
      return;
    }

    const existing = this._getCustomFonts();
    if (existing.length >= 20) {
      this._showToast('Maximum of 20 uploaded fonts reached. Delete one first.');
      return;
    }

    const extMatch = /\.(ttf|otf|woff2?)$/i.exec(file.name || '');
    const extMimeMap = {
      ttf: 'font/ttf',
      otf: 'font/otf',
      woff: 'font/woff',
      woff2: 'font/woff2',
    };

    const reader = new FileReader();
    reader.onload = () => {
      let dataUrl = String(reader.result || '');
      if (!dataUrl.startsWith('data:') || dataUrl.length > 2_800_000) {
        this._showToast('Could not load font file (invalid or too large).');
        return;
      }

      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx !== -1) {
        const header = dataUrl.slice(0, commaIdx);
        const body = dataUrl.slice(commaIdx + 1);
        if (/;base64$/i.test(header)) {
          const canonicalMime = extMatch ? extMimeMap[extMatch[1].toLowerCase()] : null;
          if (canonicalMime) {
            dataUrl = `data:${canonicalMime};base64,${body}`;
          } else if (!/^data:(?:font\/[a-z0-9.+-]+|application\/(?:(?:x-)?font-[a-z0-9.+-]+|vnd\.ms-fontobject|octet-stream));base64$/i.test(header)) {
            dataUrl = `data:application/octet-stream;base64,${body}`;
          }
        }
      }

      const rawBase = String(file.name || 'Custom Font')
        .replace(/\.(ttf|otf|woff2?)$/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const name = (rawBase || 'Custom Font').slice(0, 40);
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const family = `CustomFont_${id}`;

      const updated = sanitizeCustomFonts([
        ...this._getCustomFonts(),
        { id, name, family, dataUrl },
      ]);
      if (!updated.some((f) => f.id === id)) {
        this._showToast('Could not validate uploaded font file.');
        return;
      }
      this.settings.customFonts = updated;
      this.settings.tileFont = `custom:${id}`;
      this._persistAndApplySettings();
      this._showToast(`Uploaded font "${name}".`);
    };
    reader.onerror = () => {
      this._showToast('Failed to read font file.');
    };
    reader.readAsDataURL(file);
  }

  _captureVisualSnapshot(moveIndex) {
    const scheme = this._getColorSchemeForSize();
    const activeCustom = this._getActiveCustomScheme();
    const nextCustom = this._getNextCustomScheme();
    return {
      moveIndex,
      scheme,
      customScheme: activeCustom ? JSON.parse(JSON.stringify(activeCustom)) : null,
      nextScheme: nextCustom ? JSON.parse(JSON.stringify(nextCustom)) : null,
      layerIndex: activeCustom ? resolveActiveLayerIndex(activeCustom, this.settings.activeLayerIndex || 0) : 0,
      shadedBlocks: Array.isArray(this.runtimeShadedBlocks) ? this.runtimeShadedBlocks.slice() : null,
      shadingBlockLayer: this.runtimeShadedLayer ? { ...this.runtimeShadedLayer } : null,
      shadeOpacity: this.settings.shadeOpacity ?? 0.65,
      customImageDataUrl: scheme === 'image' ? (this.settings.customImageDataUrl || null) : null,
    };
  }

  _resetVisualTimeline() {
    this.solveVisualTimeline = [this._captureVisualSnapshot(0)];
  }

  _recordVisualSnapshot() {
    if (!this.board || this.board.length === 0) return;
    if (this.solveState === 'solved') return;
    const moveIndex = this.stmMoves.length;
    const snap = this._captureVisualSnapshot(moveIndex);
    if (!Array.isArray(this.solveVisualTimeline) || this.solveVisualTimeline.length === 0) {
      this.solveVisualTimeline = [snap];
      return;
    }
    const last = this.solveVisualTimeline[this.solveVisualTimeline.length - 1];
    if (last && last.moveIndex === moveIndex) {
      this.solveVisualTimeline[this.solveVisualTimeline.length - 1] = snap;
    } else {
      this.solveVisualTimeline.push(snap);
    }
  }

  _renderLayerBar(activeScheme) {
    const bar = $('layer-bar');
    const enabledIndices = activeScheme ? getEnabledLayerIndices(activeScheme) : [];
    const idx = activeScheme
      ? resolveActiveLayerIndex(activeScheme, this.settings.activeLayerIndex || 0)
      : 0;
    const enabledPos = Math.max(0, enabledIndices.indexOf(idx));
    const activeLayer = activeScheme ? activeScheme.layers[idx] : null;
    const focusLayer = this.runtimeShadedLayer || activeLayer;
    const blockGrid = focusLayer ? getLayerBlockGrid(focusLayer, this.cols, this.rows) : null;
    const hasMultiLayers = enabledIndices.length >= 2;
    const disabledCount = activeScheme ? Math.max(0, activeScheme.layers.length - enabledIndices.length) : 0;

    if (!hasMultiLayers && !blockGrid) {
      bar.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    if (activeScheme) {
      $('layer-bar-scheme').textContent = activeScheme.name;
      const labelEl = $('layer-bar-label');
      labelEl.textContent = `Layer ${enabledPos + 1}/${enabledIndices.length}`;
      if (disabledCount > 0) {
        labelEl.title = `${disabledCount} layer${disabledCount === 1 ? '' : 's'} deactivated`;
      } else {
        labelEl.removeAttribute('title');
      }
      $('layer-bar-desc').textContent = describeLayer(activeLayer);
      $('layer-prev-btn').disabled = !hasMultiLayers;
      $('layer-next-btn').disabled = !hasMultiLayers;
      $('layer-prev-btn').classList.toggle('hidden', !hasMultiLayers);
      $('layer-next-btn').classList.toggle('hidden', !hasMultiLayers);
      $('layer-edit-btn').classList.remove('hidden');
    } else {
      $('layer-bar-scheme').textContent = 'Grids Auto-Focus';
      $('layer-bar-label').textContent = 'Auto-Focus';
      $('layer-bar-label').removeAttribute('title');
      $('layer-bar-desc').textContent = describeLayer(focusLayer);
      $('layer-prev-btn').disabled = true;
      $('layer-next-btn').disabled = true;
      $('layer-prev-btn').classList.add('hidden');
      $('layer-next-btn').classList.add('hidden');
      $('layer-edit-btn').classList.remove('hidden');
    }

    const focusWrap = $('block-focus-wrap');
    const chipsEl = $('block-focus-chips');
    if (!blockGrid) {
      focusWrap.classList.add('hidden');
      chipsEl.innerHTML = '';
      return;
    }

    focusWrap.classList.remove('hidden');
    chipsEl.innerHTML = '';
    const activeShaded = Array.isArray(this.runtimeShadedBlocks)
      ? this.runtimeShadedBlocks
      : Array.isArray(activeLayer?.shadedBlocks)
        ? activeLayer.shadedBlocks
        : [];
    const shadedSet = new Set(activeShaded);

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `chip-btn${shadedSet.size === 0 ? ' active' : ''}`;
    allBtn.textContent = 'All';
    allBtn.addEventListener('click', () => {
      this.gridsAutoFocusActive = false;
      this.gridsAutoFocusBlock = -1;
      this.focusedBlockIdx = -1;
      this.runtimeShadedBlocks = [];
      this._applySettingsToUI();
      this._recordVisualSnapshot();
      this.replay.syncVisualSettings();
    });
    chipsEl.appendChild(allBtn);

    for (let b = 0; b < blockGrid.blockCount; b++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isShaded = shadedSet.has(b);
      btn.className = `chip-btn block-focus-chip mono${isShaded ? ' is-shaded' : ' active'}`;
      btn.textContent = `B${b + 1}`;
      btn.title = `Click to focus B${b + 1} (shade others); Shift+Click to toggle B${b + 1}`;
      btn.addEventListener('click', (ev) => {
        this.gridsAutoFocusActive = false;
        this.gridsAutoFocusBlock = -1;
        if (ev.shiftKey) {
          const next = new Set(shadedSet);
          if (next.has(b)) next.delete(b);
          else next.add(b);
          this.focusedBlockIdx = -1;
          this.runtimeShadedBlocks = Array.from(next).sort((x, y) => x - y);
        } else {
          const solelyFocused = shadedSet.size === blockGrid.blockCount - 1 && !shadedSet.has(b);
          if (solelyFocused) {
            this.focusedBlockIdx = -1;
            this.runtimeShadedBlocks = [];
          } else {
            this.focusedBlockIdx = b;
            const others = [];
            for (let k = 0; k < blockGrid.blockCount; k++) {
              if (k !== b) others.push(k);
            }
            this.runtimeShadedBlocks = others;
          }
        }
        this._applySettingsToUI();
        this._recordVisualSnapshot();
        this.replay.syncVisualSettings();
      });
      chipsEl.appendChild(btn);
    }
  }

  stepFocusedBlock(delta) {
    const activeScheme = this._getActiveCustomScheme();
    const idx = activeScheme
      ? resolveActiveLayerIndex(activeScheme, this.settings.activeLayerIndex || 0)
      : 0;
    const activeLayer = activeScheme ? activeScheme.layers[idx] : null;
    const focusLayer = this.runtimeShadedLayer || activeLayer;
    const blockGrid = focusLayer ? getLayerBlockGrid(focusLayer, this.cols, this.rows) : null;
    if (!blockGrid) return;

    const totalStates = blockGrid.blockCount + 1; // -1 = All, 0..N-1 = B1..BN
    const curPos = this.focusedBlockIdx + 1; // 0..N
    const nextPos = (curPos + delta + totalStates) % totalStates;
    this.gridsAutoFocusActive = false;
    this.gridsAutoFocusBlock = -1;
    this.focusedBlockIdx = nextPos - 1;
    if (this.focusedBlockIdx === -1) {
      this.runtimeShadedBlocks = [];
    } else {
      this.runtimeShadedBlocks = buildExclusiveBlockShadeMask(blockGrid.blockCount, this.focusedBlockIdx);
    }
    this._applySettingsToUI();
    this._recordVisualSnapshot();
    this.replay.syncVisualSettings();
  }

  stepLayer(delta) {
    const activeScheme = this._getActiveCustomScheme();
    if (!activeScheme) return;
    const enabledIndices = getEnabledLayerIndices(activeScheme);
    if (enabledIndices.length < 2) return;
    const prevCtx = this._getCurrentSchemeTransitionContext();
    const curResolved = resolveActiveLayerIndex(activeScheme, this.settings.activeLayerIndex || 0);
    const curPos = enabledIndices.indexOf(curResolved);
    const nextPos = ((curPos === -1 ? 0 : curPos) + delta + enabledIndices.length) % enabledIndices.length;
    this.settings.activeLayerIndex = enabledIndices[nextPos];
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    this.runtimeShadedLayer = null;
    this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
    this._persistAndApplySettings();
    this._recordVisualSnapshot();
  }

  stepColorScheme(delta) {
    const saved = this._getCustomSchemesForSize();
    if (saved.length === 0) {
      this._showToast(`No saved color schemes for ${this.cols}×${this.rows} yet — click Color Schemes to create one.`);
      return;
    }

    const prevCtx = this._getCurrentSchemeTransitionContext();
    const curScheme = this._getColorSchemeForSize();
    if (saved.length === 1) {
      const targetVal = `custom:${saved[0].id}`;
      const switchingToSaved = curScheme !== targetVal;
      this._setColorSchemeForCurrentSize(switchingToSaved ? targetVal : 'fringe');
      const nextActive = this._getActiveCustomScheme();
      this.settings.activeLayerIndex = nextActive ? resolveActiveLayerIndex(nextActive, 0) : 0;
      this.focusedBlockIdx = -1;
      this.runtimeShadedBlocks = null;
      this.runtimeShadedLayer = null;
      this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
      this._persistAndApplySettings();
      this._recordVisualSnapshot();
      if (!this.runtimeShadedLayer) {
        this._showToast(
          switchingToSaved
            ? `Saved Scheme (${this.cols}×${this.rows}): ${saved[0].name}`
            : 'Color Scheme: Fringe (SlidySim Standard)'
        );
      }
      return;
    }

    const curIdx = saved.findIndex((s) => `custom:${s.id}` === curScheme);
    let nextIdx;
    if (curIdx === -1) {
      nextIdx = delta >= 0 ? 0 : saved.length - 1;
    } else {
      nextIdx = (curIdx + delta + saved.length) % saved.length;
    }

    const next = saved[nextIdx];
    this._setColorSchemeForCurrentSize(`custom:${next.id}`);
    const nextActive = this._getActiveCustomScheme();
    this.settings.activeLayerIndex = nextActive ? resolveActiveLayerIndex(nextActive, 0) : 0;
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    this.runtimeShadedLayer = null;
    this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
    this._persistAndApplySettings();
    this._recordVisualSnapshot();
    if (!this.runtimeShadedLayer) {
      this._showToast(`Saved Scheme ${this.cols}×${this.rows} (${nextIdx + 1}/${saved.length}): ${next.name}`);
    }
  }

  _toggleRecordBind(which) {
    this.recordingBind = this.recordingBind === which ? null : which;
    this._applySettingsToUI();
  }

  deleteActiveCustomScheme() {
    const active = this._getActiveCustomScheme();
    if (!active) return;
    const prevCtx = this._getCurrentSchemeTransitionContext();
    const list = this._getCustomSchemesForSize();
    this._setCustomSchemesForSize(list.filter((s) => s.id !== active.id));
    this._setColorSchemeForCurrentSize('fringe');
    this.settings.activeLayerIndex = 0;
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    this.runtimeShadedLayer = null;
    this._handleSchemeOrLayerEntered(prevCtx.layer, prevCtx.schemeKey);
    this._persistAndApplySettings();
    this._recordVisualSnapshot();
    this._showToast(`Deleted ${this.cols}×${this.rows} scheme "${active.name}".`);
  }

  switchTab(tabName) {
    if (tabName !== 'replay') {
      this.replay.pause();
    }
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
    });
    if (tabName === 'history') {
      this._renderHistory();
    }
    if (tabName === 'replay') {
      this.replay.syncVisualSettings();
    }
  }

  _ensureSupportedMode() {
    if (this.mode === 'drill' && !isDrillSupported(this.cols, this.rows, this.drillType)) {
      this.mode = 'standard';
    }
  }

  setMode(mode, drillType = null) {
    this.mode = mode;
    if (mode === 'drill' && drillType) {
      this.drillType = drillType;
      // Auto-upgrade tiny grids for drill ergonomics
      if ((drillType === 'fringe' || drillType === 'last3x3') && (this.cols < 4 || this.rows < 4)) {
        this.cols = Math.max(4, this.cols);
        this.rows = Math.max(4, this.rows);
      } else if (drillType === 'last2rows' && this.rows < 3) {
        this.rows = 3;
      }
    }
    this.settings.mode = this.mode;
    this.settings.drillType = this.drillType;
    this.settings.cols = this.cols;
    this.settings.rows = this.rows;
    saveStore(this.store);

    this._syncModeControls();
    this._syncPuzzleSchemeContext();
    if (this.mode === 'custom') {
      this.openCustomDialog();
    } else {
      this.newScramble();
    }
    this._renderStats();
  }

  setSize(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.settings.cols = cols;
    this.settings.rows = rows;
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    if (this.mode === 'relay') {
      this.mode = 'standard';
      this.settings.mode = 'standard';
    }
    this._ensureSupportedMode();
    saveStore(this.store);

    this._syncModeControls();
    this._syncPuzzleSchemeContext();
    this.newScramble();
    this._renderStats();
  }

  _syncModeControls() {
    document.querySelectorAll('#mode-chips .chip-btn').forEach((btn) => {
      const match =
        btn.dataset.mode === this.mode &&
        (this.mode !== 'drill' || btn.dataset.drill === this.drillType);
      btn.classList.toggle('active', match);
    });

    document.querySelectorAll('#size-presets .chip-btn').forEach((btn) => {
      const match =
        parseInt(btn.dataset.cols, 10) === this.cols &&
        parseInt(btn.dataset.rows, 10) === this.rows;
      btn.classList.toggle('active', match);
    });

    $('input-cols').value = String(this.cols);
    $('input-rows').value = String(this.rows);

    $('marathon-subrow').classList.toggle('hidden', this.mode !== 'marathon');
    $('relay-subrow').classList.toggle('hidden', this.mode !== 'relay');
    $('input-marathon-count').value = String(this.marathonCount);
    document.querySelectorAll('#marathon-chips .chip-btn').forEach((b) => {
      b.classList.toggle('active', parseInt(b.dataset.count, 10) === this.marathonCount);
    });
    document.querySelectorAll('#relay-chips .chip-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.relay === this.relayPreset);
      const relayKey = b.dataset.relay;
      if (RELAY_PRESETS[relayKey]) {
        const stages = RELAY_PRESETS[relayKey];
        const first = this.relayReverse ? stages[stages.length - 1] : stages[0];
        const last = this.relayReverse ? stages[0] : stages[stages.length - 1];
        b.textContent = `${first[0]}×${first[1]} → ${last[0]}×${last[1]}`;
      }
    });
    const revBtn = $('btn-relay-reverse');
    if (revBtn) {
      revBtn.setAttribute('aria-pressed', String(this.relayReverse));
      revBtn.classList.toggle('active', this.relayReverse);
    }

    const isRelay = this.mode === 'relay';
    const showNxn = isRelay && this.relayPreset === 'nxn';
    const showHeight = isRelay && this.relayPreset === 'height';
    const showWidth = isRelay && this.relayPreset === 'width';
    const showCustom = isRelay && this.relayPreset === 'custom';

    $('relay-nxn-builder').classList.toggle('hidden', !showNxn);
    $('relay-height-builder').classList.toggle('hidden', !showHeight);
    $('relay-width-builder').classList.toggle('hidden', !showWidth);
    $('relay-custom-builder').classList.toggle('hidden', !showCustom);

    if (showNxn && document.activeElement !== $('input-relay-nxn-range')) {
      $('input-relay-nxn-range').value = this.relayNxnRange;
    }
    if (showHeight) {
      if (document.activeElement !== $('input-relay-height-range')) {
        $('input-relay-height-range').value = this.relayHeightRange;
      }
      if (document.activeElement !== $('input-relay-height-fixed')) {
        $('input-relay-height-fixed').value = String(this.relayHeightFixed);
      }
    }
    if (showWidth) {
      if (document.activeElement !== $('input-relay-width-range')) {
        $('input-relay-width-range').value = this.relayWidthRange;
      }
      if (document.activeElement !== $('input-relay-width-fixed')) {
        $('input-relay-width-fixed').value = String(this.relayWidthFixed);
      }
    }
    if (showNxn || showHeight || showWidth) {
      this._renderRelayTabPreviews();
    }
    if (showCustom) {
      this._renderRelayBuilder();
    }

    $('btn-undo').classList.toggle('hidden', this.mode !== 'custom');
    $('btn-custom-open').classList.toggle('hidden', this.mode !== 'custom');

    const catKey = this._currentCategoryKey();
    $('sidebar-category-badge').textContent = formatCategoryLabel(catKey);
    $('solver-algo-badge').textContent =
      this.cols === 4 && this.rows === 4
        ? 'IDA* + WD'
        : this.cols * this.rows <= 16
          ? 'Optimal IDA*'
          : 'Fringe Solver';

    this.boardView.configure({
      drillHighlight: this.mode === 'drill' ? this.drillType : null,
    });
  }

  _getActiveRelayStages() {
    if (this.relayPreset === 'nxn') {
      const res = generateRelayStages({
        type: 'nxn',
        range: this.relayNxnRange,
        reverse: this.relayReverse,
      });
      if (res.ok) return res.stages;
      return generateRelayStages({ type: 'nxn', range: '2-6', reverse: this.relayReverse }).stages;
    }
    if (this.relayPreset === 'height') {
      const res = generateRelayStages({
        type: 'height',
        range: this.relayHeightRange,
        fixedSize: this.relayHeightFixed,
        reverse: this.relayReverse,
      });
      if (res.ok) return res.stages;
      return generateRelayStages({ type: 'height', range: '2-6', fixedSize: 6, reverse: this.relayReverse }).stages;
    }
    if (this.relayPreset === 'width') {
      const res = generateRelayStages({
        type: 'width',
        range: this.relayWidthRange,
        fixedSize: this.relayWidthFixed,
        reverse: this.relayReverse,
      });
      if (res.ok) return res.stages;
      return generateRelayStages({ type: 'width', range: '2-6', fixedSize: 6, reverse: this.relayReverse }).stages;
    }
    if (this.relayPreset === 'custom') {
      return generateRelayStages({
        type: 'custom',
        customStages: this.customRelayStages,
        reverse: this.relayReverse,
      }).stages;
    }
    const presetRes = generateRelayStages({
      type: 'presets',
      preset: RELAY_PRESETS[this.relayPreset] ? this.relayPreset : '2-4',
      reverse: this.relayReverse,
    });
    return presetRes.ok ? presetRes.stages : RELAY_PRESETS['2-4'];
  }

  _formatRelayStagesPreview(stages) {
    return `${stages.map(([c, r]) => `${c}×${r}`).join(' → ')} (${stages.length} puzzles)`;
  }

  _renderRelayTabPreviews() {
    const nxnPreview = $('relay-nxn-preview');
    if (nxnPreview && !$('relay-nxn-builder').classList.contains('hidden')) {
      const res = generateRelayStages({
        type: 'nxn',
        range: $('input-relay-nxn-range').value,
        reverse: this.relayReverse,
      });
      nxnPreview.classList.toggle('is-error', !res.ok);
      nxnPreview.textContent = res.ok ? this._formatRelayStagesPreview(res.stages) : (res.error || 'Invalid range (use e.g. 2-6).');
      $('btn-relay-nxn-apply').disabled = !res.ok;
    }

    const heightPreview = $('relay-height-preview');
    if (heightPreview && !$('relay-height-builder').classList.contains('hidden')) {
      const res = generateRelayStages({
        type: 'height',
        range: $('input-relay-height-range').value,
        fixedSize: parseInt($('input-relay-height-fixed').value, 10),
        reverse: this.relayReverse,
      });
      heightPreview.classList.toggle('is-error', !res.ok);
      heightPreview.textContent = res.ok ? this._formatRelayStagesPreview(res.stages) : (res.error || 'Invalid range or height (2–10).');
      $('btn-relay-height-apply').disabled = !res.ok;
    }

    const widthPreview = $('relay-width-preview');
    if (widthPreview && !$('relay-width-builder').classList.contains('hidden')) {
      const res = generateRelayStages({
        type: 'width',
        range: $('input-relay-width-range').value,
        fixedSize: parseInt($('input-relay-width-fixed').value, 10),
        reverse: this.relayReverse,
      });
      widthPreview.classList.toggle('is-error', !res.ok);
      widthPreview.textContent = res.ok ? this._formatRelayStagesPreview(res.stages) : (res.error || 'Invalid range or width (2–10).');
      $('btn-relay-width-apply').disabled = !res.ok;
    }
  }

  _applyNxnRelay() {
    const raw = $('input-relay-nxn-range').value.trim();
    const res = generateRelayStages({ type: 'nxn', range: raw, reverse: this.relayReverse });
    if (!res.ok) {
      this._showToast(res.error || 'Invalid N×N range (use e.g. 2-6).');
      return;
    }
    this.relayNxnRange = raw;
    this.settings.relayNxnRange = raw;
    this.relayPreset = 'nxn';
    this.settings.relayPreset = 'nxn';
    saveStore(this.store);
    this._syncModeControls();
    this.newScramble();
    this._renderStats();
    this._showToast(`N×N relay applied (${res.stages.length} puzzles).`);
  }

  _applyHeightRelay() {
    const raw = $('input-relay-height-range').value.trim();
    const fixedH = parseInt($('input-relay-height-fixed').value, 10);
    if (!Number.isInteger(fixedH) || fixedH < 2 || fixedH > 10) {
      this._showToast('Fixed height must be between 2 and 10.');
      return;
    }
    const res = generateRelayStages({ type: 'height', range: raw, fixedSize: fixedH, reverse: this.relayReverse });
    if (!res.ok) {
      this._showToast(res.error || 'Invalid width range (use e.g. 2-6).');
      return;
    }
    this.relayHeightRange = raw;
    this.relayHeightFixed = fixedH;
    this.settings.relayHeightRange = raw;
    this.settings.relayHeightFixed = fixedH;
    this.relayPreset = 'height';
    this.settings.relayPreset = 'height';
    saveStore(this.store);
    this._syncModeControls();
    this.newScramble();
    this._renderStats();
    this._showToast(`Height relay applied (${res.stages.length} puzzles).`);
  }

  _applyWidthRelay() {
    const raw = $('input-relay-width-range').value.trim();
    const fixedW = parseInt($('input-relay-width-fixed').value, 10);
    if (!Number.isInteger(fixedW) || fixedW < 2 || fixedW > 10) {
      this._showToast('Fixed width must be between 2 and 10.');
      return;
    }
    const res = generateRelayStages({ type: 'width', range: raw, fixedSize: fixedW, reverse: this.relayReverse });
    if (!res.ok) {
      this._showToast(res.error || 'Invalid height range (use e.g. 2-6).');
      return;
    }
    this.relayWidthRange = raw;
    this.relayWidthFixed = fixedW;
    this.settings.relayWidthRange = raw;
    this.settings.relayWidthFixed = fixedW;
    this.relayPreset = 'width';
    this.settings.relayPreset = 'width';
    saveStore(this.store);
    this._syncModeControls();
    this.newScramble();
    this._renderStats();
    this._showToast(`Width relay applied (${res.stages.length} puzzles).`);
  }

  _applyCustomMarathonCount() {
    const raw = $('input-marathon-count').value;
    const n = parseInt(raw, 10);
    if (!Number.isInteger(n) || n < 2 || n > 500) {
      this._showToast('Marathon count must be an integer between 2 and 500.');
      return;
    }
    this.marathonCount = n;
    this.settings.marathonCount = n;
    saveStore(this.store);
    this._syncModeControls();
    this.newScramble();
    this._renderStats();
    this._showToast(`Marathon set to ${n} solves.`);
  }

  _addRelayDraftStage(cols, rows) {
    if (this.relayDraftStages.length >= 20) {
      this._showToast('Custom relay is limited to 20 puzzles.');
      return;
    }
    try {
      const dims = validateDimensions(cols, rows);
      this.relayDraftStages.push([dims.cols, dims.rows]);
      this._renderRelayBuilder();
    } catch (err) {
      this._showToast(err.message);
    }
  }

  _renderRelayBuilder() {
    const list = $('relay-stage-list');
    list.innerHTML = '';
    if (this.relayDraftStages.length === 0) {
      list.innerHTML = '<span class="muted-text small-text">No puzzles yet — add at least 2 puzzles below.</span>';
    } else {
      const displayEntries = this.relayDraftStages.map((pair, origIdx) => ({ pair, origIdx }));
      if (this.relayReverse) displayEntries.reverse();
      displayEntries.forEach(({ pair: [c, r], origIdx }, idx) => {
        if (idx > 0) {
          const arrow = document.createElement('span');
          arrow.className = 'relay-stage-arrow';
          arrow.setAttribute('aria-hidden', 'true');
          arrow.textContent = '→';
          list.appendChild(arrow);
        }
        const pill = document.createElement('span');
        pill.className = 'relay-stage-pill mono';
        const label = document.createElement('span');
        label.textContent = `${idx + 1}. ${c}×${r}`;
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'relay-stage-remove';
        removeBtn.textContent = '✕';
        removeBtn.title = `Remove stage ${idx + 1} (${c}×${r})`;
        removeBtn.setAttribute('aria-label', `Remove stage ${idx + 1} (${c}×${r})`);
        removeBtn.addEventListener('click', () => {
          this.relayDraftStages.splice(origIdx, 1);
          this._renderRelayBuilder();
        });
        pill.appendChild(label);
        pill.appendChild(removeBtn);
        list.appendChild(pill);
      });
    }
    $('btn-relay-apply').disabled = this.relayDraftStages.length < 2;
  }

  _applyCustomRelay() {
    if (this.relayDraftStages.length < 2) {
      this._showToast('Add at least 2 puzzles for a relay.');
      return;
    }
    this.customRelayStages = this.relayDraftStages.map(([c, r]) => [c, r]);
    this.settings.customRelayStages = this.customRelayStages;
    this.relayPreset = 'custom';
    this.settings.relayPreset = 'custom';
    saveStore(this.store);
    this._syncModeControls();
    this.newScramble();
    this._renderStats();
    this._showToast(`Custom relay applied (${this.customRelayStages.length} puzzles).`);
  }

  _currentCategoryKey() {
    const relayStages = this.mode === 'relay' ? this._getActiveRelayStages() : this.customRelayStages;
    return getCategoryKey(
      this.cols,
      this.rows,
      this.mode,
      this.drillType,
      this.marathonCount,
      this.relayPreset,
      relayStages,
      this.relayReverse
    );
  }

  newScramble() {
    this._stopTimers();
    this.cancelActiveSolver();
    this.seriesIndex = 0;
    this.seriesElapsedMs = 0;
    this.seriesSTM = 0;
    this.seriesMTM = 0;
    this.seriesMovesAll = [];

    if (this.mode === 'relay') {
      const stages = this._getActiveRelayStages();
      const [c, r] = stages[0];
      this.cols = c;
      this.rows = r;
      this._syncModeControls();
      this._syncPuzzleSchemeContext();
    }

    const board = this._generateBoardForCurrentMode();
    this.loadBoard(board, this.cols, this.rows, true);
  }

  _generateBoardForCurrentMode() {
    if (this.mode === 'drill' && isDrillSupported(this.cols, this.rows, this.drillType)) {
      return generateDrillBoard(this.cols, this.rows, this.drillType);
    }
    return generateScramble(this.cols, this.rows);
  }

  retrySameScramble() {
    if (!this.initialBoard.length) return;
    this._stopTimers();
    this.cancelActiveSolver();
    this.loadBoard(this.initialBoard.slice(), this.cols, this.rows, false, { isRetry: true });
  }

  loadBoard(board, cols, rows, resetInitial = true, { isRetry = false } = {}) {
    this._stopTimers();
    this.cols = cols;
    this.rows = rows;
    this.board = board.slice();
    if (resetInitial) {
      this.initialBoard = board.slice();
    }
    this.stmMoves = [];
    this.moveEvents = [];
    this.assisted = false;
    this.isRetryAttempt = Boolean(isRetry);
    this.elapsedMs = 0;
    this.solveState = 'idle';
    this.gridsAutoFocusActive = false;
    this.gridsAutoFocusBlock = -1;
    this.focusedBlockIdx = -1;
    this.runtimeShadedBlocks = null;
    this.runtimeShadedLayer = null;
    this._lastEnteredSchemeKey = this._getCurrentSchemeTransitionContext().schemeKey;
    this.boardView.configure({
      shadedBlocks: null,
      shadingBlockLayer: null,
    });
    this._renderLayerBar(this._getActiveCustomScheme());
    this._resetVisualTimeline();

    this.boardView.setHintTile(null);
    this.boardView.setSolvedState(false);
    this.boardView.render(this.board, cols, rows, true);
    this.boardView.disarmHover();

    $('solver-assistant-output').classList.add('hidden');
    $('solver-assistant-output').innerHTML = '';
    $('solver-assistant-status').textContent =
      cols * rows <= 16
        ? 'Ready for optimal IDA* analysis.'
        : 'Ready for constructive Fringe reduction solver.';

    this._updateHUD();
    this._updateStatusBanner();

    if (this.settings.inspectionEnabled && (this.seriesIndex === 0 || this.mode === 'standard')) {
      this._startInspection();
    }
  }

  _startInspection() {
    this.solveState = 'inspecting';
    this.inspectionStartPerf = performance.now();
    const tick = () => {
      if (this.solveState !== 'inspecting') return;
      const elapsed = (performance.now() - this.inspectionStartPerf) / 1000;
      const rem = Math.max(0, 15 - elapsed);
      const banner = $('status-banner');
      banner.classList.remove('hidden', 'solved', 'assisted');
      banner.classList.add('inspecting');
      banner.textContent = rem > 0 ? `Inspection: ${rem.toFixed(1)}s` : 'Inspection expired (+0s penalty, slide to start)';
      this.inspectionRafId = requestAnimationFrame(tick);
    };
    this.inspectionRafId = requestAnimationFrame(tick);
  }

  _startTimer() {
    if (this.inspectionRafId) {
      cancelAnimationFrame(this.inspectionRafId);
      this.inspectionRafId = null;
    }
    this.solveState = 'running';
    const now = performance.now();
    this.timerStartPerf = now;
    if (this.seriesIndex === 0) {
      this.seriesStartPerf = now;
    }
    const tick = () => {
      if (this.solveState !== 'running') return;
      this.elapsedMs = performance.now() - this.timerStartPerf;
      this._updateHUD();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
    this._updateStatusBanner();
  }

  _stopTimers() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.inspectionRafId) {
      cancelAnimationFrame(this.inspectionRafId);
      this.inspectionRafId = null;
    }
  }

  _recordMove(dir, count, nextBoard) {
    if (this.solveState === 'idle' || this.solveState === 'inspecting') {
      this._startTimer();
    }
    const t = performance.now() - this.timerStartPerf;
    this.board = nextBoard;
    this.stmMoves.push(...Array(count).fill(dir));
    this.moveEvents.push({ dir, count, t });

    this.boardView.setHintTile(null);
    this.boardView.render(this.board, this.cols, this.rows, false);
    this.audio.playSlide(count);
    this._updateHUD();

    if (isSolved(this.board)) {
      this._handleSolved(t);
    } else {
      this._checkGridsAutoFocusProgress();
    }
  }

  _isTileShaded(tileVal) {
    const activeScheme = this._getActiveCustomScheme();
    if (!activeScheme && !this.runtimeShadedLayer) return false;
    const layerIdx = activeScheme
      ? resolveActiveLayerIndex(activeScheme, this.settings.activeLayerIndex || 0)
      : 0;
    return isTileShaded(
      tileVal,
      this.cols,
      this.rows,
      activeScheme,
      layerIdx,
      this.runtimeShadedBlocks,
      this.runtimeShadedLayer
    );
  }

  _applyFreeplayMove(nextBoard, count) {
    this.board = nextBoard;
    this.boardView.setHintTile(null);
    this.boardView.setSolvedState(isSolved(this.board));
    this.boardView.render(this.board, this.cols, this.rows, false);
    this.audio.playSlide(count);
  }

  handleCellSlide(cellIdx) {
    const res = applyCellSlide(this.board, this.cols, this.rows, cellIdx, this.settings.multiTile);
    if (!res || res.movedTiles.some((t) => this._isTileShaded(t))) return;
    if (this.solveState === 'solved') {
      this._applyFreeplayMove(res.board, res.count);
      return;
    }
    this._recordMove(res.dir, res.count, res.board);
  }

  handleDirMove(dir) {
    const res = applySingleMove(this.board, this.cols, this.rows, dir);
    if (!res || this._isTileShaded(res.movedTile)) return;
    if (this.solveState === 'solved') {
      this._applyFreeplayMove(res.board, 1);
      return;
    }
    this._recordMove(dir, 1, res.board);
  }

  undoMove() {
    if (this.mode !== 'custom' || this.solveState === 'solved' || !this.stmMoves.length) return;
    const last = this.stmMoves.pop();
    const res = applySingleMove(this.board, this.cols, this.rows, OPPOSITE_DIR[last]);
    if (res) {
      this.board = res.board;
      this.moveEvents.pop();
      if (Array.isArray(this.solveVisualTimeline) && this.solveVisualTimeline.length > 1) {
        const curLen = this.stmMoves.length;
        this.solveVisualTimeline = this.solveVisualTimeline.filter((snap, idx) => idx === 0 || snap.moveIndex <= curLen);
      }
      if (this.settings.gridsAutoFocus && this.gridsAutoFocusActive && this.runtimeShadedLayer) {
        const nextIdx = findNextUnsolvedBlock(this.board, this.cols, this.rows, this.runtimeShadedLayer);
        const grid = getLayerBlockGrid(this.runtimeShadedLayer, this.cols, this.rows);
        if (nextIdx !== -1 && grid && grid.blockCount > 1 && nextIdx !== this.gridsAutoFocusBlock) {
          this.gridsAutoFocusBlock = nextIdx;
          this.focusedBlockIdx = nextIdx;
          this.runtimeShadedBlocks = buildExclusiveBlockShadeMask(grid.blockCount, nextIdx);
          this.boardView.configure({
            shadedBlocks: this.runtimeShadedBlocks,
            shadingBlockLayer: this.runtimeShadedLayer,
          });
          this._renderLayerBar(this._getActiveCustomScheme());
          this._recordVisualSnapshot();
          this.replay.syncVisualSettings();
        }
      }
      this.boardView.render(this.board, this.cols, this.rows, false);
      this._updateHUD();
    }
  }

  _handleSolved(finalTimeMs) {
    this._stopTimers();
    this.elapsedMs = finalTimeMs;
    this.solveState = 'solved';
    this.gridsAutoFocusActive = false;
    this.gridsAutoFocusBlock = -1;
    this.boardView.setSolvedState(true);
    this.audio.playSolve();

    const curSTM = this.stmMoves.length;
    const curMTM = countMTM(this.stmMoves);

    // Handle multi-puzzle Marathon / Relay progression
    if (this.mode === 'marathon' || this.mode === 'relay') {
      const totalStages =
        this.mode === 'marathon'
          ? this.marathonCount
          : this._getActiveRelayStages().length;

      this.seriesElapsedMs += finalTimeMs;
      this.seriesSTM += curSTM;
      this.seriesMTM += curMTM;
      this.seriesIndex++;

      if (this.seriesIndex < totalStages) {
        if (this.mode === 'relay') {
          const stages = this._getActiveRelayStages();
          const [nc, nr] = stages[this.seriesIndex];
          this.cols = nc;
          this.rows = nr;
          this._syncModeControls();
          this._syncPuzzleSchemeContext();
        }
        const nextBoard = generateScramble(this.cols, this.rows);
        this.board = nextBoard;
        this.initialBoard = nextBoard.slice();
        this.stmMoves = [];
        this.moveEvents = [];
        this._resetVisualTimeline();
        this.solveState = 'running';
        this.timerStartPerf = performance.now();
        this.boardView.setSolvedState(false);
        this.boardView.render(this.board, this.cols, this.rows, true);
        this.boardView.disarmHover();
        const tick = () => {
          if (this.solveState !== 'running') return;
          this.elapsedMs = performance.now() - this.timerStartPerf;
          this._updateHUD();
          this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
        this._updateStatusBanner();
        return;
      }

      // Finished full Marathon or Relay!
      this.boardView.disarmHover();
      const record = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        sessionId: this.store.activeSessionId,
        timestamp: Date.now(),
        categoryKey: this._currentCategoryKey(),
        modeLabel: this.mode === 'marathon' ? `Marathon (${totalStages})` : formatCategoryLabel(this._currentCategoryKey()),
        mode: this.mode,
        drillType: null,
        cols: this.cols,
        rows: this.rows,
        timeMs: Math.round(this.seriesElapsedMs),
        stm: this.seriesSTM,
        mtm: this.seriesMTM,
        assisted: this.assisted,
        retried: this.isRetryAttempt,
        initialBoard: this.initialBoard.slice(),
        moves: '',
        moveEvents: [],
        solverResult: null,
      };
      if (!this.isRetryAttempt) {
        this.store.solves.push(record);
        saveStore(this.store);
      }
      this.elapsedMs = this.seriesElapsedMs;
      this._updateHUD(this.seriesSTM, this.seriesMTM, this.seriesElapsedMs);
      this._updateStatusBanner(record);
      if (!this.isRetryAttempt) {
        this._renderStats();
        this._renderHistory();
      }
      return;
    }

    // Standard / Drill / Custom solve recording
    this.boardView.disarmHover();
    const catKey = this._currentCategoryKey();
    const record = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sessionId: this.store.activeSessionId,
      timestamp: Date.now(),
      categoryKey: catKey,
      modeLabel: formatCategoryLabel(catKey).replace(/^\d+×\d+\s*/, ''),
      mode: this.mode,
      drillType: this.mode === 'drill' ? this.drillType : null,
      cols: this.cols,
      rows: this.rows,
      timeMs: Math.round(finalTimeMs),
      stm: curSTM,
      mtm: curMTM,
      assisted: this.assisted,
      retried: this.isRetryAttempt,
      initialBoard: this.initialBoard.slice(),
      moves: formatCompressedMoves(this.stmMoves),
      moveEvents: this.moveEvents.map((ev) => ({ dir: ev.dir, count: ev.count, t: Math.round(ev.t) })),
      visualTimeline: Array.isArray(this.solveVisualTimeline) && this.solveVisualTimeline.length > 0
        ? this.solveVisualTimeline.slice()
        : [this._captureVisualSnapshot(0)],
      solverResult: null,
    };

    if (!this.isRetryAttempt) {
      this.store.solves.push(record);
      saveStore(this.store);
    }

    this._updateHUD();
    this._updateStatusBanner(record);
    if (!this.isRetryAttempt) {
      this._renderStats();
      this._renderHistory();
    }
  }

  _updateHUD(stmOverride = null, mtmOverride = null, timeOverride = null) {
    const t = timeOverride !== null ? timeOverride : this.elapsedMs;
    const stm = stmOverride !== null ? stmOverride : this.stmMoves.length;
    const mtm = mtmOverride !== null ? mtmOverride : countMTM(this.stmMoves);

    $('hud-time').textContent = formatTime(t);
    $('hud-stm').textContent = String(stm);
    $('hud-mtm').textContent = String(mtm);
    $('hud-tps').textContent = formatTPS(stm, t);
  }

  _updateStatusBanner(completedRecord = null) {
    const banner = $('status-banner');
    banner.classList.remove('hidden', 'inspecting', 'solved', 'assisted');

    if (this.solveState === 'solved' && completedRecord) {
      banner.classList.add(completedRecord.retried || completedRecord.assisted ? 'assisted' : 'solved');
      let noteTag = '';
      if (completedRecord.retried) {
        noteTag = ' (Retry — not counted)';
      } else if (completedRecord.assisted) {
        noteTag = ' (Assisted — excluded from PBs)';
      }
      banner.textContent = `Solved in ${formatTime(completedRecord.timeMs)} — ${completedRecord.stm} STM / ${completedRecord.mtm} MTM (${formatTPS(completedRecord.stm, completedRecord.timeMs)} TPS)${noteTag}`;
      return;
    }

    if (this.mode === 'marathon') {
      const retryNote = this.isRetryAttempt ? ' · Retry (not counted)' : '';
      banner.textContent = `Marathon ${this.seriesIndex + 1} / ${this.marathonCount} — Cumulative: ${formatTime(this.seriesElapsedMs)}${retryNote}`;
      return;
    }

    if (this.mode === 'relay') {
      const stages = this._getActiveRelayStages();
      const retryNote = this.isRetryAttempt ? ' · Retry (not counted)' : '';
      banner.textContent = `Relay Stage ${this.seriesIndex + 1} / ${stages.length} (${this.cols}×${this.rows}) — Cumulative: ${formatTime(this.seriesElapsedMs)}${retryNote}`;
      return;
    }

    if (this.isRetryAttempt) {
      banner.classList.add('assisted');
      banner.textContent = 'Retry practice — this attempt will not count toward session stats or history.';
      return;
    }

    if (this.assisted) {
      banner.classList.add('assisted');
      banner.textContent = 'Assisted solve — Hint or Solver used during this attempt.';
      return;
    }

    banner.classList.add('hidden');
  }

  // ==================== WEB WORKER SOLVER ====================

  _ensureWorker() {
    if (!this.worker) {
      this.worker = new Worker(new URL('../engine/solver_worker.js', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', (e) => this._handleWorkerMessage(e.data));
      this.worker.addEventListener('error', (err) => {
        this._showToast(`Solver worker error: ${err.message}`);
        this._finishSolverUI();
      });
    }
    return this.worker;
  }

  cancelActiveSolver() {
    if (!this.activeJob) return;
    if (this.worker) {
      this.worker.postMessage({ type: 'cancel', id: this.activeJob.id });
    }
    this.activeJob = null;
    this._finishSolverUI();
  }

  _finishSolverUI() {
    $('btn-solve-cancel').classList.add('hidden');
    $('btn-solve-current').disabled = false;
    $('btn-hint').disabled = false;
    this.replay.setSolverBusy(false);
  }

  _startSolverJob(purpose, board, cols, rows, options = {}) {
    this.cancelActiveSolver();
    const id = ++this.workerJobId;
    this.activeJob = { id, purpose, solveId: options.solveId || null };

    const worker = this._ensureWorker();
    worker.postMessage({
      type: 'solve',
      id,
      board: board.slice(),
      cols,
      rows,
      mode: options.mode || 'optimal',
      maxTimeMs: options.maxTimeMs ?? (cols * rows <= 16 ? 8000 : 12000),
      allowFallback: true,
    });

    if (purpose === 'assistant' || purpose === 'hint') {
      $('btn-solve-cancel').classList.remove('hidden');
      $('btn-solve-current').disabled = true;
      $('btn-hint').disabled = true;
      $('solver-assistant-status').textContent = 'Computing solution...';
    } else if (purpose === 'replay') {
      this.replay.setSolverBusy(true, 'Searching...');
    }
  }

  requestHint() {
    if (this.solveState === 'solved') return;
    this.assisted = true;
    this._updateStatusBanner();
    this._startSolverJob('hint', this.board, this.cols, this.rows, {
      mode: this.cols * this.rows <= 16 ? 'optimal' : 'fast',
      maxTimeMs: 4000,
    });
  }

  requestAssistantSolve() {
    if (this.solveState !== 'solved' && !isSolved(this.board)) {
      this.assisted = true;
      this._updateStatusBanner();
    }
    this._startSolverJob('assistant', this.board, this.cols, this.rows, {
      mode: 'optimal',
      maxTimeMs: 8000,
    });
  }

  requestSolverForReplay(solve, mode = 'optimal') {
    if (!solve || !solve.initialBoard) return;
    this._startSolverJob('replay', solve.initialBoard, solve.cols, solve.rows, {
      mode,
      maxTimeMs: 10000,
      solveId: solve.id,
    });
  }

  _handleWorkerMessage(msg) {
    if (!this.activeJob || msg.id !== this.activeJob.id) return;

    if (msg.type === 'progress') {
      const text = `Depth bound ${msg.bound} — ${msg.nodes.toLocaleString()} nodes (${Math.round(msg.elapsedMs)} ms)`;
      if (this.activeJob.purpose === 'replay') {
        this.replay.setSolverBusy(true, text);
      } else {
        $('solver-assistant-status').textContent = text;
      }
      return;
    }

    const job = this.activeJob;
    this.activeJob = null;
    this._finishSolverUI();

    if (msg.type === 'error') {
      this._showToast(`Solver error: ${msg.message}`);
      if (job.purpose === 'replay') {
        this.replay.updateSolverResult(job.solveId, { solved: false, error: msg.message });
      } else {
        $('solver-assistant-status').textContent = msg.message;
      }
      return;
    }

    const res = msg.result;

    if (job.purpose === 'replay') {
      const target = this.store.solves.find((s) => s.id === job.solveId);
      if (target) {
        target.solverResult = res;
        saveStore(this.store);
      }
      this.replay.updateSolverResult(job.solveId, res);
      this._renderHistory();
      return;
    }

    if (!res.solved) {
      $('solver-assistant-status').textContent = res.error || (res.timedOut ? 'Solver timed out.' : 'Solver cancelled.');
      return;
    }

    if (job.purpose === 'hint') {
      const nextDir = res.moves[0];
      if (nextDir) {
        const moveRes = applySingleMove(this.board, this.cols, this.rows, nextDir);
        if (moveRes) {
          this.boardView.setHintTile(moveRes.movedTile);
          const hintLabel = formatTileNumber(moveRes.movedTile, this._getNumberBaseForSize());
          $('solver-assistant-status').textContent =
            `Hint: slide tile ${hintLabel} (${nextDir}) — ${res.stm} STM remaining${res.optimal ? ' (optimal)' : ''}.`;
          return;
        }
      }
    }

    const out = $('solver-assistant-output');
    out.classList.remove('hidden');
    const compressed = formatCompressedMoves(res.moves);
    const label = res.optimal ? 'Optimal' : 'Reference';
    $('solver-assistant-status').textContent =
      `${label}: ${res.stm} STM / ${res.mtm} MTM (${Math.round(res.elapsedMs)} ms, ${res.nodes.toLocaleString()} nodes)`;
    out.innerHTML = `<span class="mono">${compressed || '(already solved)'}</span>`;
  }

  // ==================== SESSIONS, STATS & HISTORY ====================

  _getActiveSession() {
    const list = this.store.sessions;
    return list.find((s) => s.id === this.store.activeSessionId) || list[0];
  }

  _syncSessionSelect() {
    const sel = $('session-select');
    const counts = new Map();
    for (const s of this.store.solves) {
      counts.set(s.sessionId, (counts.get(s.sessionId) || 0) + 1);
    }
    sel.innerHTML = '';
    for (const sess of this.store.sessions) {
      const opt = document.createElement('option');
      opt.value = sess.id;
      const n = counts.get(sess.id) || 0;
      opt.textContent = `${sess.name} (${n})`;
      sel.appendChild(opt);
    }
    sel.value = this.store.activeSessionId;
    $('btn-session-delete').disabled = this.store.sessions.length <= 1;
  }

  _openSessionEditor(mode) {
    this.sessionEditMode = mode;
    const row = $('session-edit-row');
    const input = $('session-name-input');
    row.classList.remove('hidden');
    if (mode === 'new') {
      input.value = `Session ${this.store.sessions.length + 1}`;
    } else {
      const active = this._getActiveSession();
      input.value = active ? active.name : 'Session 1';
    }
    input.focus();
    input.select();
  }

  _closeSessionEditor() {
    this.sessionEditMode = null;
    $('session-edit-row').classList.add('hidden');
  }

  _saveSessionEditor() {
    const input = $('session-name-input');
    const name = input.value.trim().slice(0, 40);
    if (!name) {
      this._showToast('Session name cannot be empty.');
      return;
    }

    if (this.sessionEditMode === 'new') {
      const created = createSessionRecord(name);
      this.store.sessions.push(created);
      this.store.activeSessionId = created.id;
      saveStore(this.store);
      this._closeSessionEditor();
      $('history-session-filter').value = created.id;
      this._renderStats();
      this._renderHistory();
      this._showToast(`Created session "${created.name}".`);
    } else if (this.sessionEditMode === 'rename') {
      const active = this._getActiveSession();
      if (!active) return;
      active.name = name;
      saveStore(this.store);
      this._closeSessionEditor();
      this._renderStats();
      this._renderHistory();
      this._showToast(`Renamed session to "${name}".`);
    }
  }

  _deleteActiveSession() {
    if (this.store.sessions.length <= 1) return;
    const active = this._getActiveSession();
    if (!active) return;
    const solveCount = this.store.solves.filter((s) => s.sessionId === active.id).length;
    if (solveCount > 0 && !window.confirm(`Delete session "${active.name}" and its ${solveCount} solve(s)?`)) {
      return;
    }
    this.store.sessions = this.store.sessions.filter((s) => s.id !== active.id);
    this.store.solves = this.store.solves.filter((s) => s.sessionId !== active.id);
    this.store.activeSessionId = this.store.sessions[0].id;
    saveStore(this.store);
    this._closeSessionEditor();
    $('history-session-filter').value = this.store.activeSessionId;
    this._renderStats();
    this._renderHistory();
    this._showToast(`Deleted session "${active.name}".`);
  }

  _getStatsMetric() {
    return STATS_METRIC_META[this.settings.statsMetric] ? this.settings.statsMetric : 'time';
  }

  _renderStats() {
    this._syncSessionSelect();
    const catKey = this._currentCategoryKey();
    const activeSessionId = this.store.activeSessionId;
    const catSolves = this.store.solves.filter(
      (s) => s.sessionId === activeSessionId && s.categoryKey === catKey
    );
    const stats = computeSessionStats(catSolves);
    const metric = this._getStatsMetric();
    const m = stats.byMetric[metric];
    const meta = STATS_METRIC_META[metric];

    $('stats-metric-tabs').querySelectorAll('.chip-btn').forEach((btn) => {
      const active = btn.dataset.metric === metric;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    $('st-count').textContent = stats.cleanCount !== stats.count
      ? `${stats.cleanCount}/${stats.count}`
      : String(stats.count);
    $('st-best-label').textContent = meta.bestLabel;
    $('st-mean-label').textContent = meta.meanLabel;
    $('st-best').textContent = formatStatValue(m.best, metric, { isSingle: true });
    $('st-mo3').textContent = formatStatValue(m.currentMo3, metric);
    $('st-ao5').textContent = formatStatValue(m.currentAo5, metric);
    $('st-ao12').textContent = formatStatValue(m.currentAo12, metric);
    $('st-ao50').textContent = formatStatValue(m.currentAo50, metric);
    $('st-ao100').textContent = formatStatValue(m.currentAo100, metric);
    $('st-mean').textContent = formatStatValue(m.mean, metric);

    // Recent solves mini-list
    const recentEl = $('recent-solves-list');
    recentEl.innerHTML = '';
    const recent = catSolves.slice(-12).reverse();
    if (!recent.length) {
      recentEl.innerHTML = '<p class="muted-text">No solves yet. Slide a tile to begin!</p>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < recent.length; i++) {
      const s = recent[i];
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'recent-row';
      const star = s.assisted ? '*' : '';
      let primary;
      let secondary;
      if (metric === 'tps') {
        primary = `${formatTPS(s.stm, s.timeMs)} TPS`;
        secondary = `${formatTime(s.timeMs)} · ${s.stm} STM`;
      } else if (metric === 'moves') {
        primary = `${s.stm} STM`;
        secondary = `${formatTime(s.timeMs)} · ${formatTPS(s.stm, s.timeMs)} TPS`;
      } else {
        primary = formatTime(s.timeMs);
        secondary = `${s.stm} STM · ${formatTPS(s.stm, s.timeMs)} TPS`;
      }
      row.innerHTML = `
        <span class="mono"><strong>${primary}</strong>${star}</span>
        <span class="muted-text mono">${secondary}</span>
      `;
      row.addEventListener('click', () => this.openSolveInReplay(s));
      frag.appendChild(row);
    }
    recentEl.appendChild(frag);
  }

  _renderHistory() {
    const sessFilterEl = $('history-session-filter');
    const prevSessVal = sessFilterEl.value;
    const validSessIds = new Set(this.store.sessions.map((s) => s.id));

    sessFilterEl.innerHTML = '<option value="__all__">All Sessions</option>';
    for (const sess of this.store.sessions) {
      const opt = document.createElement('option');
      opt.value = sess.id;
      opt.textContent = sess.name;
      sessFilterEl.appendChild(opt);
    }
    sessFilterEl.value =
      prevSessVal && (prevSessVal === '__all__' || validSessIds.has(prevSessVal))
        ? prevSessVal
        : this.store.activeSessionId;

    const selectedSess = sessFilterEl.value;
    const sessionScoped =
      selectedSess === '__all__'
        ? this.store.solves
        : this.store.solves.filter((s) => s.sessionId === selectedSess);

    const filterEl = $('history-filter');
    const prevVal = filterEl.value;
    const catKeys = Array.from(new Set(sessionScoped.map((s) => s.categoryKey)));
    const curCat = this._currentCategoryKey();
    if (!catKeys.includes(curCat)) catKeys.unshift(curCat);

    filterEl.innerHTML = '<option value="__all__">All Categories</option>';
    for (const k of catKeys) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = formatCategoryLabel(k);
      filterEl.appendChild(opt);
    }
    filterEl.value = prevVal && (prevVal === '__all__' || catKeys.includes(prevVal)) ? prevVal : curCat;

    const selected = filterEl.value;
    const shown =
      selected === '__all__'
        ? sessionScoped.slice()
        : sessionScoped.filter((s) => s.categoryKey === selected);

    const stats = computeSessionStats(shown);
    $('history-summary-grid').innerHTML = `
      <div class="stat-mini"><span class="label">Solves</span><strong class="mono">${stats.cleanCount}/${stats.count}</strong></div>
      <div class="stat-mini"><span class="label">PB Single</span><strong class="mono">${formatTime(stats.bestTime)}</strong></div>
      <div class="stat-mini"><span class="label">Best Ao5</span><strong class="mono">${formatTime(stats.bestAo5)}</strong></div>
      <div class="stat-mini"><span class="label">Best Ao12</span><strong class="mono">${formatTime(stats.bestAo12)}</strong></div>
      <div class="stat-mini"><span class="label">Best STM</span><strong class="mono">${formatMoves(stats.bestSTM)}</strong></div>
      <div class="stat-mini"><span class="label">Mean STM</span><strong class="mono">${formatMoves(stats.meanSTM)}</strong></div>
      <div class="stat-mini"><span class="label">Best TPS</span><strong class="mono">${stats.bestTPS !== null ? stats.bestTPS.toFixed(2) : ' — '}</strong></div>
    `;

    const tbody = $('history-tbody');
    tbody.innerHTML = '';
    if (!shown.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="muted-text">No solves recorded for this filter.</td></tr>';
      return;
    }

    const frag = document.createDocumentFragment();
    const reversed = shown.slice().reverse();
    reversed.forEach((s, idx) => {
      const tr = document.createElement('tr');
      const optDelta =
        s.solverResult && s.solverResult.solved
          ? `+${s.stm - s.solverResult.stm}`
          : ' — ';
      const scrambleStr = formatScramble(s.initialBoard, s.cols, s.rows);
      const scrambleCell = scrambleStr
        ? `<button class="scramble-copy-btn mono js-copy-scramble" type="button" title="Click to copy: ${scrambleStr}">${scrambleStr}</button>`
        : '<span class="muted-text"> — </span>';
      tr.innerHTML = `
        <td class="mono">${shown.length - idx}</td>
        <td>${formatCategoryLabel(s.categoryKey)}</td>
        <td class="mono"><strong>${formatTime(s.timeMs)}</strong>${s.assisted ? '*' : ''}</td>
        <td class="mono">${s.stm}</td>
        <td class="mono">${s.mtm}</td>
        <td class="mono">${formatTPS(s.stm, s.timeMs)}</td>
        <td class="mono">${optDelta}</td>
        <td>${scrambleCell}</td>
        <td class="muted-text">${formatTimestamp(s.timestamp)}</td>
        <td>
          <div class="btn-row" style="margin-top:0">
            <button class="btn btn-sm js-replay" type="button">Replay</button>
            <button class="btn btn-sm js-retry" type="button">Retry</button>
            <button class="btn btn-sm btn-danger js-delete" type="button">✕</button>
          </div>
        </td>
      `;
      const copyBtn = tr.querySelector('.js-copy-scramble');
      if (copyBtn) {
        copyBtn.addEventListener('click', () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(scrambleStr).then(
              () => this._showToast('Scramble copied!'),
              () => this._showToast('Could not copy scramble.')
            );
          } else {
            window.prompt('Copy scramble:', scrambleStr);
          }
        });
      }
      tr.querySelector('.js-replay').addEventListener('click', () => this.openSolveInReplay(s));
      tr.querySelector('.js-retry').addEventListener('click', () => {
        if (s.initialBoard && s.initialBoard.length === s.cols * s.rows) {
          this.cols = s.cols;
          this.rows = s.rows;
          this.mode = s.mode === 'relay' || s.mode === 'marathon' ? 'standard' : s.mode;
          this._syncModeControls();
          this._syncPuzzleSchemeContext();
          this.loadBoard(s.initialBoard, s.cols, s.rows, true, { isRetry: true });
          this.switchTab('simulator');
        }
      });
      tr.querySelector('.js-delete').addEventListener('click', () => {
        this.store.solves = this.store.solves.filter((x) => x.id !== s.id);
        saveStore(this.store);
        this._renderStats();
        this._renderHistory();
      });
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
  }

  openSolveInReplay(solve) {
    this.replay.loadSolve(solve);
    this.switchTab('replay');
  }

  _exportJSON() {
    const json = exportSessionJSON(this.store);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `slippery-slide-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    this._showToast('Session exported as JSON.');
  }

  _importJSON(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseImportJSON(String(reader.result));
      if (!parsed.ok) {
        this._showToast(`Import failed: ${parsed.error}`);
        return;
      }
      if (Array.isArray(parsed.sessions) && parsed.sessions.length > 0) {
        const sessIds = new Set(this.store.sessions.map((x) => x.id));
        for (const sess of parsed.sessions) {
          if (!sessIds.has(sess.id)) {
            this.store.sessions.push(sess);
            sessIds.add(sess.id);
          }
        }
      }
      const validSessIds = new Set(this.store.sessions.map((x) => x.id));
      const existingIds = new Set(this.store.solves.map((s) => s.id));
      let added = 0;
      for (const s of parsed.solves) {
        if (!existingIds.has(s.id)) {
          const sid = typeof s.sessionId === 'string' && validSessIds.has(s.sessionId)
            ? s.sessionId
            : this.store.activeSessionId;
          this.store.solves.push({ ...s, sessionId: sid });
          existingIds.add(s.id);
          added++;
        }
      }
      if (parsed.customSchemesByPuzzle && typeof parsed.customSchemesByPuzzle === 'object') {
        for (const [sizeKey, rawList] of Object.entries(parsed.customSchemesByPuzzle)) {
          if (!Array.isArray(rawList)) continue;
          const m = /^(\d+)x(\d+)$/.exec(sizeKey);
          if (!m) continue;
          const c = parseInt(m[1], 10);
          const r = parseInt(m[2], 10);
          const existing = this._getCustomSchemesForSize(c, r).slice();
          const schemeIds = new Set(existing.map((x) => x.id));
          for (const raw of rawList) {
            const clean = validateCustomScheme(raw);
            if (clean && !schemeIds.has(clean.id)) {
              existing.push(clean);
              schemeIds.add(clean.id);
            }
          }
          this._setCustomSchemesForSize(existing, c, r);
        }
      } else if (Array.isArray(parsed.customSchemes) && parsed.customSchemes.length > 0) {
        const existing = this._getCustomSchemesForSize().slice();
        const schemeIds = new Set(existing.map((x) => x.id));
        for (const raw of parsed.customSchemes) {
          const clean = validateCustomScheme(raw);
          if (clean && !schemeIds.has(clean.id)) {
            existing.push(clean);
            schemeIds.add(clean.id);
          }
        }
        this._setCustomSchemesForSize(existing);
      }
      if (Array.isArray(parsed.settings?.customFonts) && parsed.settings.customFonts.length > 0) {
        const existing = this._getCustomFonts();
        const fontIds = new Set(existing.map((f) => f.id));
        const merged = existing.slice();
        for (const f of sanitizeCustomFonts(parsed.settings.customFonts)) {
          if (!fontIds.has(f.id)) {
            merged.push(f);
            fontIds.add(f.id);
          }
        }
        this.settings.customFonts = sanitizeCustomFonts(merged);
      }
      saveStore(this.store);
      this._applySettingsToUI();
      this._renderStats();
      this._renderHistory();
      this._showToast(`Imported ${added} new solve(s).`);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  _clearHistory(all) {
    const sessVal = $('history-session-filter').value;
    const filterVal = $('history-filter').value;
    if (all || (sessVal === '__all__' && filterVal === '__all__')) {
      if (!window.confirm('Clear ALL saved solves across every session and category?')) return;
      this.store.solves = [];
    } else {
      const sessLabel =
        sessVal === '__all__'
          ? 'all sessions'
          : `"${this.store.sessions.find((s) => s.id === sessVal)?.name || 'session'}"`;
      const catLabel = filterVal === '__all__' ? 'all categories' : formatCategoryLabel(filterVal);
      if (!window.confirm(`Clear all saved solves in ${sessLabel} (${catLabel})?`)) return;
      this.store.solves = this.store.solves.filter((s) => {
        const matchSess = sessVal === '__all__' || s.sessionId === sessVal;
        const matchCat = filterVal === '__all__' || s.categoryKey === filterVal;
        return !(matchSess && matchCat);
      });
    }
    saveStore(this.store);
    this._renderStats();
    this._renderHistory();
    this._showToast('History cleared.');
  }

  _handleCustomImageUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      this.settings.customImageDataUrl = String(reader.result);
      this._setColorSchemeForCurrentSize('image');
      this._persistAndApplySettings();
      this._recordVisualSnapshot();
      this._showToast('Custom image applied.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  }

  // ==================== CUSTOM SCRAMBLE DIALOG ====================

  openCustomDialog() {
    this.customDraft = this.board.length === this.cols * this.rows
      ? this.board.slice()
      : createSolvedBoard(this.cols, this.rows);
    this.customSelectedIdx = -1;
    $('custom-dim-label').textContent = `${this.cols}×${this.rows}`;
    this._setCustomError('');
    this._renderCustomPreview();
    $('custom-dialog').showModal();
  }

  _setCustomError(msg) {
    const el = $('custom-error');
    el.textContent = msg;
    el.classList.toggle('hidden', !msg);
  }

  _renderCustomPreview() {
    const grid = $('custom-preview-grid');
    grid.style.gridTemplateColumns = `repeat(${this.cols}, 1fr)`;
    grid.innerHTML = '';

    this.customDraft.forEach((val, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preview-cell';
      if (val === 0) btn.classList.add('is-blank');
      if (idx === this.customSelectedIdx) btn.classList.add('is-selected');
      btn.textContent = val === 0 ? '·' : String(val);
      btn.addEventListener('click', () => {
        if (this.customSelectedIdx === -1) {
          this.customSelectedIdx = idx;
        } else if (this.customSelectedIdx === idx) {
          this.customSelectedIdx = -1;
        } else {
          const tmp = this.customDraft[this.customSelectedIdx];
          this.customDraft[this.customSelectedIdx] = this.customDraft[idx];
          this.customDraft[idx] = tmp;
          this.customSelectedIdx = -1;
        }
        this._renderCustomPreview();
      });
      grid.appendChild(btn);
    });

    $('custom-state-input').value = serializeState(this.customDraft);
    const solvable = isSolvable(this.customDraft, this.cols, this.rows);
    const badge = $('custom-parity-badge');
    badge.textContent = solvable ? 'Solvable' : 'Unsolvable';
    badge.className = `badge ${solvable ? 'badge-ok' : 'badge-danger'}`;
    $('custom-fix-parity').classList.toggle('hidden', solvable);
  }

  // ==================== SHARE & KEYBOARD ====================

  _copyShareURL(cols, rows, board, mode, drillType) {
    const url = encodeChallengeURL(window.location.href, { cols, rows, board, mode, drillType });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        () => this._showToast('Shareable challenge link copied!'),
        () => this._showToast('Could not copy link.')
      );
    } else {
      window.prompt('Copy shareable link:', url);
    }
  }

  _handleKeyDown(e) {
    // Capture custom scheme keybind if recording
    if (this.recordingBind) {
      e.preventDefault();
      e.stopPropagation();
      if (MODIFIER_CODES.has(e.code)) return;
      if (e.code === 'Escape') {
        this.recordingBind = null;
        this._applySettingsToUI();
        this._showToast('Keybind capture cancelled.');
        return;
      }
      if (this.recordingBind === 'prev') {
        this.settings.keyPrevScheme = e.code;
        this._showToast(`Bound Prev Saved Scheme to ${formatKeyCode(e.code)}.`);
      } else {
        this.settings.keyNextScheme = e.code;
        this._showToast(`Bound Next Saved Scheme to ${formatKeyCode(e.code)}.`);
      }
      this.recordingBind = null;
      this._persistAndApplySettings();
      return;
    }

    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Escape') {
      if ($('scheme-dialog').open) {
        $('scheme-dialog').close();
      } else if ($('custom-dialog').open) {
        $('custom-dialog').close();
      } else {
        this.cancelActiveSolver();
      }
      return;
    }

    // Ignore shortcuts when modifier keys are held or when a modal dialog is open
    if (e.ctrlKey || e.metaKey || e.altKey || $('custom-dialog').open || $('scheme-dialog').open) return;

    // Only handle board shortcuts when Simulator tab is visible
    if ($('tab-simulator').classList.contains('hidden')) return;

    const prevKey = this.settings.keyPrevScheme || 'BracketLeft';
    const nextKey = this.settings.keyNextScheme || 'BracketRight';

    if (e.code === prevKey) {
      e.preventDefault();
      this.stepColorScheme(-1);
      return;
    }

    if (e.code === nextKey) {
      e.preventDefault();
      this.stepColorScheme(1);
      return;
    }

    if (e.code === 'KeyC' && prevKey !== 'KeyC' && nextKey !== 'KeyC') {
      e.preventDefault();
      this.stepColorScheme(e.shiftKey ? -1 : 1);
      return;
    }

    if (e.code === 'Digit1' || e.code === 'Numpad1') {
      e.preventDefault();
      this.stepLayer(-1);
      return;
    }

    if (e.code === 'Digit2' || e.code === 'Numpad2') {
      e.preventDefault();
      this.stepLayer(1);
      return;
    }

    if (e.code === 'Minus') {
      e.preventDefault();
      this.stepFocusedBlock(-1);
      return;
    }

    if (e.code === 'Equal') {
      e.preventDefault();
      this.stepFocusedBlock(1);
      return;
    }

    const sizeShortcut = KEY_TO_SIZE[e.code];
    if (sizeShortcut) {
      e.preventDefault();
      this.setSize(sizeShortcut, sizeShortcut);
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      this.newScramble();
      return;
    }

    if (e.code === 'KeyR') {
      e.preventDefault();
      this.retrySameScramble();
      return;
    }

    if (e.code === 'KeyH') {
      e.preventDefault();
      this.requestHint();
      return;
    }

    if (e.code === 'KeyZ' && this.mode === 'custom') {
      e.preventDefault();
      this.undoMove();
      return;
    }

    const mapped = KEY_TO_DIR[e.code];
    if (mapped) {
      if (this.settings.inputMode === 'hover' && e.shiftKey) {
        return;
      }
      e.preventDefault();
      const dir = this.settings.keyDirection === 'blank' ? OPPOSITE_DIR[mapped] : mapped;
      this.handleDirMove(dir);
    }
  }

  _showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2400);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new SlidyApp();
});
