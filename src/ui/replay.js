/**
 * Solve Replay & Solver Comparison Workbench UI component.
 * Reuses BoardView in read-only mode to animate user reconstructions
 * or computed solver solutions step-by-step or in real time.
 */

import { describeVisualSnapshot, resolveVisualSnapshotAtStep } from '../engine/colors.js';
import {
  applySingleMove,
  compressMoves,
  formatCompressedMoves,
  formatRawMoves,
  parseMoveNotation,
  serializeState,
} from '../engine/puzzle.js';
import { formatTime, formatTPS } from '../engine/stats.js';
import { BoardView } from './board.js';

export class ReplayController {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.boardEl
   * @param {object} opts.els
   * @param {(solve: object, mode: string) => void} opts.onRequestSolver
   * @param {(solve: object) => void} opts.onCopyShare
   * @param {() => object} opts.getVisualSettings
   * @param {(msg: string) => void} opts.onToast
   */
  constructor(opts) {
    this.els = opts.els;
    this.onRequestSolver = opts.onRequestSolver;
    this.onCopyShare = opts.onCopyShare;
    this.getVisualSettings = opts.getVisualSettings;
    this.onToast = opts.onToast;

    this.boardView = new BoardView(opts.boardEl, { interactive: false });

    this.solve = null;
    this.activeTrack = 'user'; // 'user' | 'solver'
    this.notationMode = 'compressed'; // 'compressed' | 'raw'
    this.paceMode = 'realtime'; // 'realtime' | 'fixed'
    this.speed = 1.0;

    this.states = [];
    this.stmMoves = [];
    this.timestamps = [];
    this.stepIndex = 0;
    this.playing = false;
    this.timerId = null;
    this._lastAppliedSnap = undefined;

    this._bindEvents();
  }

  _bindEvents() {
    const e = this.els;
    e.btnFirst.addEventListener('click', () => this.goToStep(0));
    e.btnPrev.addEventListener('click', () => this.goToStep(this.stepIndex - 1));
    e.btnPlay.addEventListener('click', () => this.togglePlay());
    e.btnNext.addEventListener('click', () => this.goToStep(this.stepIndex + 1));
    e.btnLast.addEventListener('click', () => this.goToStep(this.stmMoves.length));

    e.scrubber.addEventListener('input', () => {
      this.pause();
      this.goToStep(parseInt(e.scrubber.value, 10) || 0, true);
    });

    e.speedSelect.addEventListener('change', () => {
      this.speed = parseFloat(e.speedSelect.value) || 1.0;
    });

    e.paceSelect.addEventListener('change', () => {
      this.paceMode = e.paceSelect.value;
    });

    e.notationToggle.addEventListener('click', () => {
      this.notationMode = this.notationMode === 'compressed' ? 'raw' : 'compressed';
      e.notationToggle.textContent = this.notationMode === 'compressed' ? 'Compressed (R3 U2)' : 'Raw (R R R U U)';
      this._renderNotation();
    });

    e.trackUserBtn.addEventListener('click', () => this.setTrack('user'));
    e.trackSolverBtn.addEventListener('click', () => this.setTrack('solver'));

    e.btnComputeSolver.addEventListener('click', () => {
      if (!this.solve) return;
      this.onRequestSolver(this.solve, 'optimal');
    });

    e.btnCopyRecon.addEventListener('click', () => {
      if (!this.stmMoves.length) return;
      const text =
        this.notationMode === 'compressed'
          ? formatCompressedMoves(this.stmMoves)
          : formatRawMoves(this.stmMoves);
      this._copyText(text, 'Reconstruction copied.');
    });

    e.btnCopyScramble.addEventListener('click', () => {
      if (!this.solve || !this.solve.initialBoard) return;
      this._copyText(serializeState(this.solve.initialBoard), 'Scramble state copied.');
    });

    e.btnCopyShare.addEventListener('click', () => {
      if (!this.solve) return;
      this.onCopyShare(this.solve);
    });
  }

  _copyText(text, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => this.onToast(msg),
        () => this.onToast('Could not copy to clipboard.')
      );
    } else {
      this.onToast('Clipboard API unavailable.');
    }
  }

  syncVisualSettings() {
    const s = this.solve
      ? this.getVisualSettings(this.solve.cols, this.solve.rows)
      : this.getVisualSettings();
    const rawBoardSize =
      s.boardSize !== null && s.boardSize !== undefined && s.boardSize !== ''
        ? Number(s.boardSize)
        : NaN;
    const replayBoardSize = Number.isFinite(rawBoardSize)
      ? Math.max(240, Math.min(560, Math.round(rawBoardSize)))
      : null;

    this._lastAppliedSnap = undefined;

    this.boardView.configure({
      colorScheme: s.colorScheme,
      customImageDataUrl: s.customImageDataUrl,
      customScheme: s.activeCustomScheme || null,
      nextCustomScheme: s.nextCustomScheme || null,
      activeLayerIndex: s.activeLayerIndex || 0,
      shadedBlocks: s.runtimeShadedBlocks ?? null,
      shadingBlockLayer: s.runtimeShadedLayer || null,
      shadeOpacity: s.shadeOpacity ?? 0.65,
      customFonts: Array.isArray(s.customFonts) ? s.customFonts : [],
      tileFont: s.tileFont || 'sans',
      tileFontSize: s.tileFontSize ?? 100,
      tileFontBold: s.tileFontBold ?? true,
      tileFontItalic: s.tileFontItalic ?? false,
      tileFontUnderline: s.tileFontUnderline ?? false,
      boardSize: replayBoardSize,
      numberBase: s.numberBase ?? 10,
      borderWidth: s.borderWidth ?? 1,
      secBarBorderWidth: s.secBarBorderWidth ?? 1,
      showNumbers: s.showNumbers,
      slideMs: s.slideMs,
    });
    if (this.solve && this.states[this.stepIndex]) {
      this._applyStepVisuals(this.stepIndex);
      this.boardView.render(this.states[this.stepIndex], this.solve.cols, this.solve.rows, true);
    }
  }

  _updateSchemeBadge(label) {
    const badge = this.els.schemeBadge;
    if (!badge) return;
    if (label) {
      badge.textContent = label;
      badge.title = label;
      badge.classList.remove('hidden');
    } else {
      badge.textContent = '';
      badge.removeAttribute('title');
      badge.classList.add('hidden');
    }
  }

  _applyStepVisuals(stepIndex) {
    if (!this.solve) {
      this._updateSchemeBadge('');
      return;
    }

    const base = this.getVisualSettings(this.solve.cols, this.solve.rows);
    const hasTimeline =
      this.activeTrack === 'user' &&
      Array.isArray(this.solve.visualTimeline) &&
      this.solve.visualTimeline.length > 0;

    if (hasTimeline) {
      const snap = resolveVisualSnapshotAtStep(this.solve.visualTimeline, stepIndex);
      if (snap) {
        if (this._lastAppliedSnap !== snap) {
          this.boardView.configure({
            colorScheme: snap.scheme,
            customScheme: snap.customScheme || null,
            nextCustomScheme: snap.nextScheme || null,
            activeLayerIndex: snap.layerIndex || 0,
            shadedBlocks: Array.isArray(snap.shadedBlocks) ? snap.shadedBlocks : null,
            shadingBlockLayer: snap.shadingBlockLayer || null,
            shadeOpacity: Number.isFinite(snap.shadeOpacity)
              ? snap.shadeOpacity
              : (base.shadeOpacity ?? 0.65),
            customImageDataUrl: snap.customImageDataUrl || base.customImageDataUrl || null,
          });
          this._lastAppliedSnap = snap;
        }
        this._updateSchemeBadge(describeVisualSnapshot(snap));
        return;
      }
    }

    if (this._lastAppliedSnap !== null) {
      this.boardView.configure({
        colorScheme: base.colorScheme,
        customScheme: base.activeCustomScheme || null,
        nextCustomScheme: base.nextCustomScheme || null,
        activeLayerIndex: base.activeLayerIndex || 0,
        shadedBlocks: base.runtimeShadedBlocks ?? null,
        shadingBlockLayer: base.runtimeShadedLayer || null,
        shadeOpacity: base.shadeOpacity ?? 0.65,
        secBarBorderWidth: base.secBarBorderWidth ?? 1,
        customImageDataUrl: base.customImageDataUrl || null,
      });
      this._lastAppliedSnap = null;
    }

    const fallbackLabel = describeVisualSnapshot({
      scheme: base.colorScheme,
      customScheme: base.activeCustomScheme || null,
      layerIndex: base.activeLayerIndex || 0,
      shadedBlocks: base.runtimeShadedBlocks ?? null,
      shadingBlockLayer: base.runtimeShadedLayer || null,
    });
    this._updateSchemeBadge(fallbackLabel);
  }

  loadSolve(solve) {
    this.pause();
    this.solve = solve;
    this.activeTrack = 'user';
    this._lastAppliedSnap = undefined;
    this.states = [];
    this.stmMoves = [];
    this.timestamps = [];
    this.stepIndex = 0;

    if (!solve) {
      this.els.emptyState.classList.remove('hidden');
      this.els.content.classList.add('hidden');
      this._updateSchemeBadge('');
      return;
    }

    this.els.emptyState.classList.add('hidden');
    this.els.content.classList.remove('hidden');

    this.syncVisualSettings();
    this._rebuildTrack();
    this._renderSolverPanel();
    this._renderMeta();
  }

  setTrack(track) {
    if (!this.solve) return;
    if (track === 'solver' && (!this.solve.solverResult || !this.solve.solverResult.solved)) return;
    this.pause();
    this.activeTrack = track;
    this._lastAppliedSnap = undefined;
    this._rebuildTrack();
  }

  updateSolverResult(solveId, result, statusText = null) {
    if (!this.solve || this.solve.id !== solveId) return;
    if (result) {
      this.solve.solverResult = result;
    }
    this._renderSolverPanel(statusText);
  }

  setSolverBusy(isBusy, progressText = '') {
    this.els.btnComputeSolver.disabled = isBusy;
    if (isBusy) {
      this.els.solverStatus.textContent = progressText || 'Solving...';
    }
  }

  _rebuildTrack() {
    const solve = this.solve;
    if (!solve || !solve.initialBoard) return;

    this.els.trackUserBtn.classList.toggle('active', this.activeTrack === 'user');
    this.els.trackSolverBtn.classList.toggle('active', this.activeTrack === 'solver');
    this.els.trackSolverBtn.disabled = !(solve.solverResult && solve.solverResult.solved);

    let moves = [];
    let times = [];

    if (this.activeTrack === 'solver' && solve.solverResult && solve.solverResult.solved) {
      moves = solve.solverResult.moves.slice();
      times = moves.map((_, idx) => (idx + 1) * 180);
    } else {
      moves = parseMoveNotation(solve.moves || '');
      if (Array.isArray(solve.moveEvents) && solve.moveEvents.length > 0) {
        // Expand multi-tile events into per-STM timestamps
        let prevT = 0;
        for (const ev of solve.moveEvents) {
          const count = ev.count || 1;
          const endT = Number.isFinite(ev.t) ? ev.t : prevT;
          for (let k = 1; k <= count; k++) {
            times.push(prevT + ((endT - prevT) * k) / count);
          }
          prevT = endT;
        }
      }
      if (times.length !== moves.length) {
        const total = solve.timeMs || moves.length * 150;
        times = moves.map((_, idx) => ((idx + 1) * total) / Math.max(1, moves.length));
      }
    }

    this.stmMoves = moves;
    this.timestamps = times;
    this.states = [solve.initialBoard.slice()];

    let cur = solve.initialBoard.slice();
    for (const dir of moves) {
      const res = applySingleMove(cur, solve.cols, solve.rows, dir);
      if (res) {
        cur = res.board;
        this.states.push(cur);
      } else {
        this.states.push(cur.slice());
      }
    }

    this.els.scrubber.max = String(this.stmMoves.length);
    this.goToStep(0, true);
    this._renderNotation();
  }

  _renderMeta() {
    const s = this.solve;
    const size = `${s.cols}×${s.rows}`;
    const assistedTag = s.assisted ? ' · Assisted' : '';
    this.els.metaTitle.textContent = `${size} ${s.modeLabel || 'Standard'}${assistedTag}`;
    this.els.metaSummary.textContent = `Time: ${formatTime(s.timeMs)}  |  STM: ${s.stm}  |  MTM: ${s.mtm}  |  TPS: ${formatTPS(s.stm, s.timeMs)}`;
  }

  _renderSolverPanel(overrideStatus = null) {
    const s = this.solve;
    const res = s.solverResult;
    const e = this.els;

    if (!res) {
      e.solverStatus.textContent = overrideStatus || 'Run the Web Worker solver to compare optimality and replay its solution.';
      e.solverMetrics.innerHTML = '';
      e.trackSolverBtn.disabled = true;
      return;
    }

    if (!res.solved) {
      e.solverStatus.textContent = res.error || (res.timedOut ? 'Solver timed out on this scramble.' : 'Solver cancelled.');
      e.solverMetrics.innerHTML = '';
      e.trackSolverBtn.disabled = true;
      return;
    }

    const deltaSTM = s.stm - res.stm;
    const effPct = s.stm > 0 ? Math.min(100, Math.round((res.stm / s.stm) * 100)) : 100;
    const algoLabel =
      res.algorithm === 'ida-star-wd'
        ? 'Optimal IDA* (WD + LC)'
        : res.algorithm === 'ida-star-md-lc'
          ? 'Optimal IDA* (MD + LC)'
          : res.algorithm === 'fringe-reduction'
            ? 'Fringe Reduction + IDA*'
            : 'Weighted IDA*';

    e.solverStatus.textContent = `${algoLabel}${res.fallbackUsed ? ' (fast fallback)' : ''}`;
    e.solverMetrics.innerHTML = `
      <div class="stat-mini"><span class="label">Solver STM</span><strong class="mono">${res.stm}</strong></div>
      <div class="stat-mini"><span class="label">Solver MTM</span><strong class="mono">${res.mtm}</strong></div>
      <div class="stat-mini"><span class="label">Delta</span><strong class="mono">${deltaSTM >= 0 ? `+${deltaSTM}` : deltaSTM} STM</strong></div>
      <div class="stat-mini"><span class="label">Efficiency</span><strong class="mono">${res.optimal ? `${effPct}%` : 'Ref'}</strong></div>
      <div class="stat-mini"><span class="label">Nodes</span><strong class="mono">${res.nodes.toLocaleString()}</strong></div>
      <div class="stat-mini"><span class="label">Elapsed</span><strong class="mono">${Math.round(res.elapsedMs)} ms</strong></div>
    `;
    e.trackSolverBtn.disabled = false;
  }

  _renderNotation() {
    const strip = this.els.notationStrip;
    strip.innerHTML = '';
    if (!this.stmMoves.length) {
      strip.textContent = 'No moves recorded.';
      return;
    }

    const frag = document.createDocumentFragment();
    if (this.notationMode === 'compressed') {
      const tokens = compressMoves(this.stmMoves);
      let endIdx = 0;
      for (const tok of tokens) {
        const startIdx = endIdx;
        endIdx += tok.count;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'move-chip mono';
        btn.textContent = tok.count > 1 ? `${tok.dir}${tok.count}` : tok.dir;
        btn.dataset.start = String(startIdx + 1);
        btn.dataset.end = String(endIdx);
        btn.addEventListener('click', () => {
          this.pause();
          this.goToStep(endIdx, true);
        });
        frag.appendChild(btn);
      }
    } else {
      for (let i = 0; i < this.stmMoves.length; i++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'move-chip mono';
        btn.textContent = this.stmMoves[i];
        btn.dataset.start = String(i + 1);
        btn.dataset.end = String(i + 1);
        btn.addEventListener('click', () => {
          this.pause();
          this.goToStep(i + 1, true);
        });
        frag.appendChild(btn);
      }
    }

    strip.appendChild(frag);
    this._highlightNotationChip();
  }

  _highlightNotationChip() {
    const chips = this.els.notationStrip.querySelectorAll('.move-chip');
    let activeEl = null;
    for (const chip of chips) {
      const start = parseInt(chip.dataset.start, 10);
      const end = parseInt(chip.dataset.end, 10);
      const isCurrent = this.stepIndex >= start && this.stepIndex <= end && this.stepIndex > 0;
      const isPast = this.stepIndex > end;
      chip.classList.toggle('is-current', isCurrent);
      chip.classList.toggle('is-past', isPast);
      if (isCurrent) activeEl = chip;
    }
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  goToStep(idx, instant = false) {
    if (!this.solve || !this.states.length) return;
    const clamped = Math.max(0, Math.min(this.stmMoves.length, idx));
    this.stepIndex = clamped;

    this._applyStepVisuals(clamped);
    this.boardView.render(this.states[clamped], this.solve.cols, this.solve.rows, instant);
    this.boardView.setSolvedState(clamped === this.stmMoves.length && this.stmMoves.length > 0 && this.activeTrack === 'solver');

    this.els.scrubber.value = String(clamped);
    const curT = clamped === 0 ? 0 : this.timestamps[clamped - 1] || 0;
    const mtmDone = clamped === 0 ? 0 : compressMoves(this.stmMoves.slice(0, clamped)).length;
    this.els.stepReadout.textContent = `Step ${clamped}/${this.stmMoves.length} STM  |  ${mtmDone} MTM  |  ${formatTime(curT)}  |  ${formatTPS(clamped, curT)} TPS`;
    this._highlightNotationChip();
  }

  togglePlay() {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  play() {
    if (!this.solve || !this.stmMoves.length) return;
    if (this.stepIndex >= this.stmMoves.length) {
      this.goToStep(0, true);
    }
    this.playing = true;
    this.els.btnPlay.textContent = '⏸ Pause';
    this._scheduleNext();
  }

  pause() {
    this.playing = false;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.els.btnPlay.textContent = '▶ Play';
  }

  _scheduleNext() {
    if (!this.playing) return;
    if (this.stepIndex >= this.stmMoves.length) {
      this.pause();
      return;
    }

    let delay;
    if (this.paceMode === 'fixed') {
      delay = Math.max(25, 220 / this.speed);
    } else {
      const curT = this.stepIndex === 0 ? 0 : this.timestamps[this.stepIndex - 1] || 0;
      const nextT = this.timestamps[this.stepIndex] || curT + 150;
      delay = Math.max(16, (nextT - curT) / this.speed);
    }

    this.timerId = setTimeout(() => {
      this.timerId = null;
      if (!this.playing) return;
      this.goToStep(this.stepIndex + 1, false);
      this._scheduleNext();
    }, delay);
  }
}
