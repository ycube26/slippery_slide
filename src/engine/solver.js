/**
 * Sliding puzzle solver engine:
 * 1. Exact 4×4 Walking Distance (WD) pattern database (24,964 states)
 * 2. Manhattan Distance + Linear Conflict admissible heuristic for any W×H
 * 3. Optimal IDA* solver (with optional weighted fast fallback) for grids <= 16 cells
 * 4. Constructive Fringe / Layer-by-Layer reduction solver for grids > 16 cells (5×5 .. 10×10 & rectangular)
 */

import {
  BLANK_DELTA,
  DIRS,
  applySingleMove,
  cancelBacktracks,
  countMTM,
  isSolved,
  isSolvable,
} from './puzzle.js';

const DIR_INDEX = { U: 0, D: 1, L: 2, R: 3 };
const OPP_INDEX = [1, 0, 3, 2]; // U<->D, L<->R
const DELTA_R = [1, -1, 0, 0];
const DELTA_C = [0, 0, 1, -1];
const POW2_24 = 16777216;

let cachedWD4x4 = null;

/**
 * Encode a 4×4 Walking Distance row-distribution matrix (16 counts in 0..4)
 * and blankRow (0..3) into an exact 50-bit JavaScript safe integer.
 * lo: rows 0..1 (8 counts × 3 bits = 24 bits)
 * hi: rows 2..3 (8 counts × 3 bits = 24 bits) + blankRow * 2^24
 */
function encodeWDMatrix(mat, blankRow) {
  let lo = 0;
  for (let i = 0; i < 8; i++) {
    lo |= (mat[i] & 7) << (i * 3);
  }
  let hi = 0;
  for (let i = 0; i < 8; i++) {
    hi |= (mat[8 + i] & 7) << (i * 3);
  }
  return (hi + blankRow * POW2_24) * POW2_24 + lo;
}

/**
 * Build (and cache) the exact 4×4 Walking Distance table via BFS.
 * Expected table size: 24,964 entries.
 */
export function buildWD4x4Table() {
  if (cachedWD4x4) return cachedWD4x4;

  const table = new Map();
  const goalMat = new Uint8Array([
    4, 0, 0, 0,
    0, 4, 0, 0,
    0, 0, 4, 0,
    0, 0, 0, 3,
  ]);

  const goalKey = encodeWDMatrix(goalMat, 3);
  table.set(goalKey, 0);

  // Store matrices in flat parallel arrays for fast BFS
  const queueMat = [goalMat];
  const queueBlank = [3];
  const queueDist = [0];

  let head = 0;
  while (head < queueMat.length) {
    const mat = queueMat[head];
    const br = queueBlank[head];
    const dist = queueDist[head];
    head++;

    // Move a tile from row br - 1 down into row br (blank moves up to br - 1)
    if (br > 0) {
      const srcRow = br - 1;
      const srcOff = srcRow * 4;
      const dstOff = br * 4;
      for (let g = 0; g < 4; g++) {
        if (mat[srcOff + g] > 0) {
          const next = new Uint8Array(mat);
          next[srcOff + g]--;
          next[dstOff + g]++;
          const key = encodeWDMatrix(next, srcRow);
          if (!table.has(key)) {
            table.set(key, dist + 1);
            queueMat.push(next);
            queueBlank.push(srcRow);
            queueDist.push(dist + 1);
          }
        }
      }
    }

    // Move a tile from row br + 1 up into row br (blank moves down to br + 1)
    if (br < 3) {
      const srcRow = br + 1;
      const srcOff = srcRow * 4;
      const dstOff = br * 4;
      for (let g = 0; g < 4; g++) {
        if (mat[srcOff + g] > 0) {
          const next = new Uint8Array(mat);
          next[srcOff + g]--;
          next[dstOff + g]++;
          const key = encodeWDMatrix(next, srcRow);
          if (!table.has(key)) {
            table.set(key, dist + 1);
            queueMat.push(next);
            queueBlank.push(srcRow);
            queueDist.push(dist + 1);
          }
        }
      }
    }
  }

  cachedWD4x4 = table;
  return table;
}

/**
 * Compute 4×4 Walking Distance heuristic (row WD + col WD).
 */
export function computeWD4x4(board, wdTable = buildWD4x4Table()) {
  const rowMat = new Uint8Array(16);
  const colMat = new Uint8Array(16);
  let br = 3;
  let bc = 3;

  for (let i = 0; i < 16; i++) {
    const t = board[i];
    const r = i >> 2;
    const c = i & 3;
    if (t === 0) {
      br = r;
      bc = c;
    } else {
      const gr = (t - 1) >> 2;
      const gc = (t - 1) & 3;
      rowMat[(r << 2) + gr]++;
      colMat[(c << 2) + gc]++;
    }
  }

  const rowKey = encodeWDMatrix(rowMat, br);
  const colKey = encodeWDMatrix(colMat, bc);
  return (wdTable.get(rowKey) ?? 0) + (wdTable.get(colKey) ?? 0);
}

/**
 * Compute Manhattan distance sum for a board of any size.
 */
export function computeManhattan(board, cols, rows) {
  let md = 0;
  for (let i = 0; i < board.length; i++) {
    const t = board[i];
    if (t === 0) continue;
    const r = Math.floor(i / cols);
    const c = i % cols;
    const gr = Math.floor((t - 1) / cols);
    const gc = (t - 1) % cols;
    md += Math.abs(r - gr) + Math.abs(c - gc);
  }
  return md;
}

/**
 * Exact admissible Linear Conflict calculation for one ordered list of goal
 * coordinates belonging to the same row or column (Hansson-Mayer-Yung algorithm).
 */
function lineConflicts(goals, len) {
  if (len < 2) return 0;
  let lc = 0;
  // Build conflict counts among the `len` tiles
  const counts = new Uint8Array(len);
  let remaining = 0;
  for (let i = 0; i < len; i++) {
    for (let j = i + 1; j < len; j++) {
      if (goals[i] > goals[j]) {
        counts[i]++;
        counts[j]++;
        remaining++;
      }
    }
  }
  while (remaining > 0) {
    let maxIdx = 0;
    let maxVal = counts[0];
    for (let i = 1; i < len; i++) {
      if (counts[i] > maxVal) {
        maxVal = counts[i];
        maxIdx = i;
      }
    }
    if (maxVal === 0) break;
    lc += 2;
    counts[maxIdx] = 0;
    for (let i = 0; i < len; i++) {
      if (i === maxIdx || counts[i] === 0) continue;
      if ((i < maxIdx && goals[i] > goals[maxIdx]) || (i > maxIdx && goals[i] < goals[maxIdx])) {
        counts[i]--;
        remaining--;
      }
    }
  }
  return lc;
}

/**
 * Compute Linear Conflict addition (+2 per removed tile to resolve line conflicts).
 */
export function computeLinearConflict(board, cols, rows) {
  let conflicts = 0;
  const buf = new Int8Array(Math.max(cols, rows));

  // Row conflicts
  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    let len = 0;
    for (let c = 0; c < cols; c++) {
      const t = board[rowOff + c];
      if (t === 0) continue;
      if (Math.floor((t - 1) / cols) === r) {
        buf[len++] = (t - 1) % cols;
      }
    }
    conflicts += lineConflicts(buf, len);
  }

  // Column conflicts
  for (let c = 0; c < cols; c++) {
    let len = 0;
    for (let r = 0; r < rows; r++) {
      const t = board[r * cols + c];
      if (t === 0) continue;
      if ((t - 1) % cols === c) {
        buf[len++] = Math.floor((t - 1) / cols);
      }
    }
    conflicts += lineConflicts(buf, len);
  }

  return conflicts;
}

/**
 * Combined admissible heuristic:
 * - For 4×4: max(WD, MD + LC)
 * - For all other grids: MD + LC
 */
export function computeHeuristic(board, cols, rows, wdTable = null) {
  const md = computeManhattan(board, cols, rows);
  const lc = computeLinearConflict(board, cols, rows);
  if (cols === 4 && rows === 4) {
    const table = wdTable || buildWD4x4Table();
    const wd = computeWD4x4(board, table);
    return wd > md + lc ? wd : md + lc;
  }
  return md + lc;
}

/**
 * Optimal (or weighted fast) IDA* solver for grids up to 16 cells.
 */
export function solveOptimalIDA(board, cols, rows, options = {}) {
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxTimeMs = options.maxTimeMs ?? 10000;
  const maxNodes = options.maxNodes ?? 25000000;
  const weight = options.weight ?? 1.0;
  const onProgress = options.onProgress ?? null;
  const isCancelled = options.isCancelled ?? null;

  const n = cols * rows;
  if (!isSolvable(board, cols, rows)) {
    return {
      solved: false,
      optimal: false,
      algorithm: 'ida-star',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: 0,
      elapsedMs: 0,
      timedOut: false,
      error: 'Board is unsolvable',
    };
  }

  if (isSolved(board)) {
    return {
      solved: true,
      optimal: true,
      algorithm: cols === 4 && rows === 4 ? 'ida-star-wd' : 'ida-star-md-lc',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: 0,
      elapsedMs: 0,
      timedOut: false,
    };
  }

  const state = Int16Array.from(board);
  let blankIdx = state.indexOf(0);
  let br = Math.floor(blankIdx / cols);
  let bc = blankIdx % cols;

  // Precompute goal coordinates
  const goalR = new Int8Array(n);
  const goalC = new Int8Array(n);
  for (let t = 1; t < n; t++) {
    goalR[t] = Math.floor((t - 1) / cols);
    goalC[t] = (t - 1) % cols;
  }

  const is4x4 = cols === 4 && rows === 4;
  const wdTable = is4x4 ? buildWD4x4Table() : null;

  // Initial row/col matrices for O(1) incremental WD updates on 4×4
  const rowMat = is4x4 ? new Uint8Array(16) : null;
  const colMat = is4x4 ? new Uint8Array(16) : null;
  let curMD = 0;

  for (let i = 0; i < n; i++) {
    const t = state[i];
    if (t === 0) continue;
    const r = Math.floor(i / cols);
    const c = i % cols;
    const gr = goalR[t];
    const gc = goalC[t];
    curMD += Math.abs(r - gr) + Math.abs(c - gc);
    if (is4x4) {
      rowMat[(r << 2) + gr]++;
      colMat[(c << 2) + gc]++;
    }
  }

  const lcBuf = new Int8Array(Math.max(cols, rows));

  // Exact admissible linear conflict for a single row
  function rowConflict(r) {
    const off = r * cols;
    let len = 0;
    for (let c = 0; c < cols; c++) {
      const t = state[off + c];
      if (t === 0 || goalR[t] !== r) continue;
      lcBuf[len++] = goalC[t];
    }
    return lineConflicts(lcBuf, len);
  }

  function colConflict(c) {
    let len = 0;
    for (let r = 0; r < rows; r++) {
      const t = state[r * cols + c];
      if (t === 0 || goalC[t] !== c) continue;
      lcBuf[len++] = goalR[t];
    }
    return lineConflicts(lcBuf, len);
  }

  function fullLC() {
    let lc = 0;
    for (let r = 0; r < rows; r++) lc += rowConflict(r);
    for (let c = 0; c < cols; c++) lc += colConflict(c);
    return lc;
  }

  let curLC = fullLC();
  const initialWD = is4x4
    ? wdTable.get(encodeWDMatrix(rowMat, br)) + wdTable.get(encodeWDMatrix(colMat, bc))
    : 0;
  const initH = Math.max(curMD + curLC, initialWD);

  let bound = Math.floor(initH * weight);
  const path = new Int8Array(256);
  let nodes = 0;
  let aborted = false;
  let timedOut = false;

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const INF = 1e9;

  // Iterative DFS bound loop
  while (true) {
    if (onProgress) {
      onProgress({
        bound,
        nodes,
        elapsedMs: now() - startTime,
      });
    }

    const res = dfs(0, br, bc, blankIdx, curMD, curLC, -1);
    if (res === -1) {
      const moves = [];
      for (let i = 0; i < foundDepth; i++) {
        moves.push(DIRS[path[i]]);
      }
      return {
        solved: true,
        optimal: weight === 1.0,
        algorithm: is4x4 ? (weight === 1 ? 'ida-star-wd' : 'ida-star-wd-weighted') : (weight === 1 ? 'ida-star-md-lc' : 'ida-star-md-lc-weighted'),
        moves,
        stm: moves.length,
        mtm: countMTM(moves),
        nodes,
        elapsedMs: now() - startTime,
        timedOut: false,
      };
    }

    if (aborted || res === INF) {
      return {
        solved: false,
        optimal: false,
        algorithm: is4x4 ? 'ida-star-wd' : 'ida-star-md-lc',
        moves: [],
        stm: 0,
        mtm: 0,
        nodes,
        elapsedMs: now() - startTime,
        timedOut,
        cancelled: aborted && !timedOut,
      };
    }

    bound = res;
  }

  var foundDepth = 0;

  function dfs(g, rB, cB, bIdx, md, lc, prevDir) {
    nodes++;
    if ((nodes & 16383) === 0) {
      if (isCancelled && isCancelled()) {
        aborted = true;
        return INF;
      }
      const elapsed = now() - startTime;
      if (elapsed > maxTimeMs || nodes >= maxNodes) {
        aborted = true;
        timedOut = true;
        return INF;
      }
    }

    let h = md + lc;
    if (is4x4) {
      const wd =
        wdTable.get(encodeWDMatrix(rowMat, rB)) +
        wdTable.get(encodeWDMatrix(colMat, cB));
      if (wd > h) h = wd;
    }

    const f = weight === 1.0 ? g + h : g + Math.ceil(h * weight);
    if (f > bound) return f;
    if (md === 0) {
      foundDepth = g;
      return -1;
    }

    let minNext = INF;

    for (let d = 0; d < 4; d++) {
      if (d === OPP_INDEX[prevDir]) continue;
      const nr = rB + DELTA_R[d];
      const nc = cB + DELTA_C[d];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;

      const tIdx = nr * cols + nc;
      const tile = state[tIdx];
      const gr = goalR[tile];
      const gc = goalC[tile];

      // Incremental Manhattan delta
      let nmd = md;
      if (nr !== rB) {
        nmd += Math.abs(rB - gr) - Math.abs(nr - gr);
      } else {
        nmd += Math.abs(cB - gc) - Math.abs(nc - gc);
      }

      // Incremental Linear Conflict delta
      let nlc = lc;
      if (nr !== rB) {
        const oldConf = rowConflict(rB) + rowConflict(nr);
        state[bIdx] = tile;
        state[tIdx] = 0;
        const newConf = rowConflict(rB) + rowConflict(nr);
        nlc = lc + (newConf - oldConf);
      } else {
        const oldConf = colConflict(cB) + colConflict(nc);
        state[bIdx] = tile;
        state[tIdx] = 0;
        const newConf = colConflict(cB) + colConflict(nc);
        nlc = lc + (newConf - oldConf);
      }

      // Incremental Walking Distance matrix update for 4×4
      if (is4x4) {
        if (nr !== rB) {
          rowMat[(nr << 2) + gr]--;
          rowMat[(rB << 2) + gr]++;
        } else {
          colMat[(nc << 2) + gc]--;
          colMat[(cB << 2) + gc]++;
        }
      }

      path[g] = d;
      const t = dfs(g + 1, nr, nc, tIdx, nmd, nlc, d);

      // Undo state
      state[tIdx] = tile;
      state[bIdx] = 0;
      if (is4x4) {
        if (nr !== rB) {
          rowMat[(rB << 2) + gr]--;
          rowMat[(nr << 2) + gr]++;
        } else {
          colMat[(cB << 2) + gc]--;
          colMat[(nc << 2) + gc]++;
        }
      }

      if (t === -1) return -1;
      if (aborted) return INF;
      if (t < minNext) minNext = t;
    }

    return minNext;
  }
}

/**
 * Constructive Fringe / Layer-by-Layer reduction solver for large grids (W * H > 16).
 * Reduces rows/columns until remaining unlocked subgrid is at most 3×3, then finishes
 * with optimal IDA*.
 */
export function solveLargeGrid(board, cols, rows, options = {}) {
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!isSolvable(board, cols, rows)) {
    return {
      solved: false,
      optimal: false,
      algorithm: 'fringe-reduction',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: 0,
      elapsedMs: 0,
      timedOut: false,
      error: 'Board is unsolvable',
    };
  }

  if (isSolved(board)) {
    return {
      solved: true,
      optimal: true,
      algorithm: 'fringe-reduction',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: 0,
      elapsedMs: 0,
      timedOut: false,
    };
  }

  const n = cols * rows;
  const state = Int16Array.from(board);
  const posOf = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    posOf[state[i]] = i;
  }

  const locked = new Uint8Array(n);
  const moves = [];
  let expandedNodes = 0;

  function doMove(dir) {
    const delta = BLANK_DELTA[dir];
    const bIdx = posOf[0];
    const br = Math.floor(bIdx / cols);
    const bc = bIdx % cols;
    const tr = br + delta.dr;
    const tc = bc + delta.dc;
    if (tr < 0 || tr >= rows || tc < 0 || tc >= cols) {
      throw new Error(`Constructive solver attempted out-of-bounds move ${dir} from (${br},${bc})`);
    }
    const tIdx = tr * cols + tc;
    const tile = state[tIdx];
    state[bIdx] = tile;
    state[tIdx] = 0;
    posOf[tile] = bIdx;
    posOf[0] = tIdx;
    moves.push(dir);
  }

  function doSeq(seq) {
    for (let i = 0; i < seq.length; i++) doMove(seq[i]);
  }

  // BFS to find shortest path of blank through unlocked cells to targetIdx
  const bfsParent = new Int16Array(n);
  const bfsDir = new Int8Array(n);
  const bfsQueue = new Int16Array(n);
  const bfsSeen = new Uint8Array(n);

  function moveBlankTo(targetIdx) {
    const start = posOf[0];
    if (start === targetIdx) return;

    bfsSeen.fill(0);
    let qHead = 0;
    let qTail = 0;
    bfsQueue[qTail++] = start;
    bfsSeen[start] = 1;
    bfsParent[start] = -1;

    let found = false;
    while (qHead < qTail) {
      const cur = bfsQueue[qHead++];
      expandedNodes++;
      if (cur === targetIdx) {
        found = true;
        break;
      }
      const r = Math.floor(cur / cols);
      const c = cur % cols;
      for (let d = 0; d < 4; d++) {
        const nr = r + DELTA_R[d];
        const nc = c + DELTA_C[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nxt = nr * cols + nc;
        if (locked[nxt] || bfsSeen[nxt]) continue;
        bfsSeen[nxt] = 1;
        bfsParent[nxt] = cur;
        bfsDir[nxt] = d;
        bfsQueue[qTail++] = nxt;
      }
    }

    if (!found) {
      throw new Error(`No unlocked path for blank from ${start} to ${targetIdx}`);
    }

    const revDirs = [];
    let cur = targetIdx;
    while (cur !== start) {
      revDirs.push(DIRS[bfsDir[cur]]);
      cur = bfsParent[cur];
    }
    for (let i = revDirs.length - 1; i >= 0; i--) {
      doMove(revDirs[i]);
    }
  }

  // BFS shortest path for a tile through unlocked cells, then step it along
  function findTilePath(startIdx, targetIdx) {
    if (startIdx === targetIdx) return [];
    const seen = new Uint8Array(n);
    const parent = new Int16Array(n);
    const q = new Int16Array(n);
    let qHead = 0;
    let qTail = 0;
    q[qTail++] = startIdx;
    seen[startIdx] = 1;
    parent[startIdx] = -1;

    while (qHead < qTail) {
      const cur = q[qHead++];
      if (cur === targetIdx) break;
      const r = Math.floor(cur / cols);
      const c = cur % cols;
      for (let d = 0; d < 4; d++) {
        const nr = r + DELTA_R[d];
        const nc = c + DELTA_C[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nxt = nr * cols + nc;
        if (locked[nxt] || seen[nxt]) continue;
        seen[nxt] = 1;
        parent[nxt] = cur;
        q[qTail++] = nxt;
      }
    }

    if (!seen[targetIdx]) {
      throw new Error(`No unlocked path for tile from ${startIdx} to ${targetIdx}`);
    }

    const path = [];
    let cur = targetIdx;
    while (cur !== startIdx) {
      path.push(cur);
      cur = parent[cur];
    }
    path.reverse();
    return path;
  }

  function moveTileTo(tileVal, targetIdx) {
    const startPos = posOf[tileVal];
    if (startPos === targetIdx) return;
    const path = findTilePath(startPos, targetIdx);

    for (const nextIdx of path) {
      const curIdx = posOf[tileVal];
      locked[curIdx] = 1;
      moveBlankTo(nextIdx);
      locked[curIdx] = 0;

      // Determine direction to move tileVal from curIdx into nextIdx (blank)
      const br = Math.floor(nextIdx / cols);
      const bc = nextIdx % cols;
      const tr = Math.floor(curIdx / cols);
      const tc = curIdx % cols;
      if (tr === br + 1) doMove('U');
      else if (tr === br - 1) doMove('D');
      else if (tc === bc + 1) doMove('L');
      else doMove('R');
    }
  }

  let topRow = 0;
  let leftCol = 0;

  // Reduce top rows and left columns until remaining subgrid fits in 3×3
  while (rows - topRow > 3 || cols - leftCol > 3) {
    const remRows = rows - topRow;
    const remCols = cols - leftCol;

    if (remRows >= remCols && remRows > 2) {
      // Reduce topRow
      const r = topRow;
      for (let c = leftCol; c <= cols - 3; c++) {
        const target = r * cols + c;
        const tileVal = target + 1;
        moveTileTo(tileVal, target);
        locked[target] = 1;
      }

      const idxL = r * cols + (cols - 2);
      const idxR = r * cols + (cols - 1);
      const idxRB = (r + 1) * cols + (cols - 1);
      const idxLB = (r + 1) * cols + (cols - 2);
      const tileA = idxL + 1;
      const tileB = idxR + 1;

      if (state[idxL] === tileA && state[idxR] === tileB) {
        locked[idxL] = 1;
        locked[idxR] = 1;
      } else {
        // Place A in top-right corner (r, cols - 1)
        moveTileTo(tileA, idxR);

        // If blank is pinched at (r, cols - 2) by B directly below it, swap B into (r, cols - 2)
        if (state[idxL] === 0 && state[idxLB] === tileB) {
          doMove('U');
        }

        // If B is trapped directly to the left of A, run 10-move unblock maneuver
        if (state[idxL] === tileB) {
          locked[idxR] = 1;
          locked[idxL] = 1;
          moveBlankTo(idxLB);
          locked[idxR] = 0;
          locked[idxL] = 0;
          doSeq(['D', 'L', 'U', 'U', 'R', 'D', 'L', 'D', 'R', 'U']);
        }

        // Now lock A at top-right and place B directly below A
        locked[idxR] = 1;
        moveTileTo(tileB, idxRB);
        locked[idxRB] = 1;

        // Move blank into (r, cols - 2) and rotate A & B into final spots
        moveBlankTo(idxL);
        locked[idxR] = 0;
        locked[idxRB] = 0;
        doSeq(['L', 'U']);

        locked[idxL] = 1;
        locked[idxR] = 1;
      }

      topRow++;
    } else {
      // Reduce leftCol
      const c = leftCol;
      for (let r = topRow; r <= rows - 3; r++) {
        const target = r * cols + c;
        const tileVal = target + 1;
        moveTileTo(tileVal, target);
        locked[target] = 1;
      }

      const idxT = (rows - 2) * cols + c;
      const idxB = (rows - 1) * cols + c;
      const idxBR = (rows - 1) * cols + (c + 1);
      const idxTR = (rows - 2) * cols + (c + 1);
      const tileA = idxT + 1;
      const tileB = idxB + 1;

      if (state[idxT] === tileA && state[idxB] === tileB) {
        locked[idxT] = 1;
        locked[idxB] = 1;
      } else {
        // Place A at bottom-left corner (rows - 1, c)
        moveTileTo(tileA, idxB);

        // If blank is pinched at (rows - 2, c) by B directly to its right, swap B into (rows - 2, c)
        if (state[idxT] === 0 && state[idxTR] === tileB) {
          doMove('L');
        }

        // If B is trapped directly above A, run 10-move symmetric unblock maneuver
        if (state[idxT] === tileB) {
          locked[idxB] = 1;
          locked[idxT] = 1;
          moveBlankTo(idxTR);
          locked[idxB] = 0;
          locked[idxT] = 0;
          doSeq(['R', 'U', 'L', 'L', 'D', 'R', 'U', 'R', 'D', 'L']);
        }

        // Now lock A at bottom-left and place B directly to its right
        locked[idxB] = 1;
        moveTileTo(tileB, idxBR);
        locked[idxBR] = 1;

        // Move blank into (rows - 2, c) and rotate A & B into final spots
        moveBlankTo(idxT);
        locked[idxB] = 0;
        locked[idxBR] = 0;
        doSeq(['U', 'L']);

        locked[idxT] = 1;
        locked[idxB] = 1;
      }

      leftCol++;
    }
  }

  // Endgame: solve remaining unlocked bottom-right subgrid (at most 3×3) optimally
  const endRows = rows - topRow;
  const endCols = cols - leftCol;
  const subBoard = new Array(endRows * endCols);
  for (let r = 0; r < endRows; r++) {
    for (let c = 0; c < endCols; c++) {
      const globalR = topRow + r;
      const globalC = leftCol + c;
      const val = state[globalR * cols + globalC];
      if (val === 0) {
        subBoard[r * endCols + c] = 0;
      } else {
        const goalR = Math.floor((val - 1) / cols) - topRow;
        const goalC = ((val - 1) % cols) - leftCol;
        subBoard[r * endCols + c] = goalR * endCols + goalC + 1;
      }
    }
  }

  const endResult = solveOptimalIDA(subBoard, endCols, endRows, {
    maxTimeMs: options.maxTimeMs ?? 5000,
    weight: 1.0,
  });

  if (!endResult.solved) {
    return {
      solved: false,
      optimal: false,
      algorithm: 'fringe-reduction',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: expandedNodes + endResult.nodes,
      elapsedMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime,
      timedOut: endResult.timedOut,
      error: endResult.error || 'Endgame solver failed',
    };
  }

  const allMoves = cancelBacktracks(moves.concat(endResult.moves));

  // Verify final solution transforms original board to solved
  let check = Array.from(board);
  for (const d of allMoves) {
    const res = applySingleMove(check, cols, rows, d);
    if (!res) {
      return {
        solved: false,
        optimal: false,
        algorithm: 'fringe-reduction',
        moves: [],
        stm: 0,
        mtm: 0,
        nodes: expandedNodes + endResult.nodes,
        elapsedMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime,
        timedOut: false,
        error: 'Internal verification failed: invalid move',
      };
    }
    check = res.board;
  }

  if (!isSolved(check)) {
    return {
      solved: false,
      optimal: false,
      algorithm: 'fringe-reduction',
      moves: [],
      stm: 0,
      mtm: 0,
      nodes: expandedNodes + endResult.nodes,
      elapsedMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime,
      timedOut: false,
      error: 'Internal verification failed: final state not solved',
    };
  }

  return {
    solved: true,
    optimal: false,
    algorithm: 'fringe-reduction',
    moves: allMoves,
    stm: allMoves.length,
    mtm: countMTM(allMoves),
    nodes: expandedNodes + endResult.nodes,
    elapsedMs: (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime,
    timedOut: false,
  };
}

/**
 * Unified solver entrypoint.
 * - For grids <= 16 cells (e.g. 2×2, 3×3, 4×4, 4×3, 5×3):
 *   runs optimal IDA* (with Walking Distance on 4×4).
 *   If mode === 'fast' or optimal times out (and allowFallback !== false), falls back to weighted IDA* (weight = 1.25).
 * - For grids > 16 cells (5×5 .. 10×10): runs constructive Fringe / Layer-by-Layer reduction.
 */
export function solvePuzzle(board, cols, rows, options = {}) {
  const n = cols * rows;
  if (n <= 16) {
    if (options.mode === 'fast') {
      return solveOptimalIDA(board, cols, rows, {
        ...options,
        weight: 1.25,
        maxTimeMs: options.maxTimeMs ?? 5000,
      });
    }
    const res = solveOptimalIDA(board, cols, rows, {
      ...options,
      weight: 1.0,
      maxTimeMs: options.maxTimeMs ?? 8000,
    });
    if (!res.solved && res.timedOut && options.allowFallback !== false) {
      const fb = solveOptimalIDA(board, cols, rows, {
        ...options,
        weight: 1.35,
        maxTimeMs: options.fallbackTimeMs ?? 4000,
      });
      if (fb.solved) {
        return { ...fb, fallbackUsed: true };
      }
      // Last-resort constructive fallback for unusually hard 4×4 if weighted also times out
      if (cols >= 4 && rows >= 4) {
        const lg = solveLargeGrid(board, cols, rows, options);
        if (lg.solved) return { ...lg, fallbackUsed: true };
      }
    }
    return res;
  }

  return solveLargeGrid(board, cols, rows, options);
}
