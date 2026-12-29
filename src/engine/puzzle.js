/**
 * Core sliding puzzle engine for arbitrary W×H grids (2 <= cols, rows <= 10).
 * State representation: flat Array<number> of length cols * rows.
 * Solved state: [1, 2, ..., N - 1, 0], where 0 represents the blank cell.
 * Move notation uses tile-movement direction:
 *   'U' = tile below blank moves UP    (blank row + 1)
 *   'D' = tile above blank moves DOWN  (blank row - 1)
 *   'L' = tile right of blank moves LEFT  (blank col + 1)
 *   'R' = tile left of blank moves RIGHT  (blank col - 1)
 */

export const MIN_SIZE = 2;
export const MAX_SIZE = 10;

export const DIRS = ['U', 'D', 'L', 'R'];

export const OPPOSITE_DIR = {
  U: 'D',
  D: 'U',
  L: 'R',
  R: 'L',
};

// Delta applied to the BLANK cell when a tile moves in the given direction.
export const BLANK_DELTA = {
  U: { dr: 1, dc: 0 },
  D: { dr: -1, dc: 0 },
  L: { dr: 0, dc: 1 },
  R: { dr: 0, dc: -1 },
};

/**
 * Validate grid dimensions.
 */
export function validateDimensions(cols, rows) {
  const c = Number(cols);
  const r = Number(rows);
  if (
    !Number.isInteger(c) ||
    !Number.isInteger(r) ||
    c < MIN_SIZE ||
    c > MAX_SIZE ||
    r < MIN_SIZE ||
    r > MAX_SIZE
  ) {
    throw new Error(`Invalid grid dimensions: ${cols}x${rows} (expected ${MIN_SIZE}..${MAX_SIZE})`);
  }
  return { cols: c, rows: r };
}

/**
 * Create the solved board [1, 2, ..., N-1, 0].
 */
export function createSolvedBoard(cols, rows) {
  validateDimensions(cols, rows);
  const n = cols * rows;
  const board = new Array(n);
  for (let i = 0; i < n - 1; i++) {
    board[i] = i + 1;
  }
  board[n - 1] = 0;
  return board;
}

/**
 * Return true iff board is in the solved state [1, 2, ..., N-1, 0].
 */
export function isSolved(board) {
  const n = board.length;
  for (let i = 0; i < n - 1; i++) {
    if (board[i] !== i + 1) return false;
  }
  return board[n - 1] === 0;
}

/**
 * Return true iff every cell in the top row (r === 0) or left column (c === 0)
 * holds its solved tile.
 */
export function isFringeSolved(board, cols, rows) {
  for (let c = 0; c < cols; c++) {
    if (board[c] !== c + 1) return false;
  }
  for (let r = 1; r < rows; r++) {
    const idx = r * cols;
    if (board[idx] !== idx + 1) return false;
  }
  return true;
}

/**
 * Return index of the blank cell (value 0).
 */
export function getBlankIndex(board) {
  return board.indexOf(0);
}

/**
 * Count inversions among non-zero tiles in row-major order.
 */
export function countInversions(board) {
  let inv = 0;
  const n = board.length;
  for (let i = 0; i < n; i++) {
    const a = board[i];
    if (a === 0) continue;
    for (let j = i + 1; j < n; j++) {
      const b = board[j];
      if (b !== 0 && a > b) {
        inv++;
      }
    }
  }
  return inv;
}

/**
 * Determine whether a permutation board is solvable for a cols × rows grid.
 * Standard parity invariant:
 * - Odd width (cols): solvable iff inversion count is even.
 * - Even width (cols): solvable iff (inversions + blankRowFromBottom) is odd,
 *   where blankRowFromBottom is 1-indexed from the bottom row.
 */
export function isSolvable(board, cols, rows) {
  const n = cols * rows;
  if (!Array.isArray(board) && !(board instanceof Int16Array)) return false;
  if (board.length !== n) return false;

  const seen = new Uint8Array(n);
  let blankIdx = -1;
  for (let i = 0; i < n; i++) {
    const v = board[i];
    if (!Number.isInteger(v) || v < 0 || v >= n || seen[v]) return false;
    seen[v] = 1;
    if (v === 0) blankIdx = i;
  }
  if (blankIdx === -1) return false;

  const inv = countInversions(board);
  if (cols % 2 === 1) {
    return inv % 2 === 0;
  }
  const blankRow = Math.floor(blankIdx / cols);
  const blankRowFromBottom = rows - blankRow;
  return (inv + blankRowFromBottom) % 2 === 1;
}

/**
 * Return a solvable copy of board by swapping the first two non-zero tiles if needed.
 */
export function fixParity(board, cols, rows) {
  const copy = Array.from(board);
  if (isSolvable(copy, cols, rows)) return copy;
  let first = -1;
  let second = -1;
  for (let i = 0; i < copy.length; i++) {
    if (copy[i] !== 0) {
      if (first === -1) {
        first = i;
      } else {
        second = i;
        break;
      }
    }
  }
  if (first !== -1 && second !== -1) {
    const tmp = copy[first];
    copy[first] = copy[second];
    copy[second] = tmp;
  }
  return copy;
}

/**
 * In-place Fisher-Yates shuffle on an array of indices or values.
 */
function shuffleSubset(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

/**
 * Generate a uniformly random solvable scramble (never already solved).
 */
export function generateScramble(cols, rows, rng = Math.random) {
  validateDimensions(cols, rows);
  const solved = createSolvedBoard(cols, rows);
  for (let attempt = 0; attempt < 20; attempt++) {
    const board = solved.slice();
    shuffleSubset(board, rng);
    const fixed = fixParity(board, cols, rows);
    if (!isSolved(fixed)) return fixed;
  }
  // Fallback deterministic non-solved state for degenerate RNG
  const fallback = solved.slice();
  const a = applySingleMove(fallback, cols, rows, 'R');
  return a ? a.board : fallback;
}

/**
 * Check whether a drill type is supported for the given dimensions.
 */
export function isDrillSupported(cols, rows, drillType) {
  if (drillType === 'fringe') return cols >= 4 && rows >= 4;
  if (drillType === 'last2rows') return rows >= 3;
  if (drillType === 'last3x3') return cols >= 4 && rows >= 4;
  return true;
}

/**
 * Generate a solvable board for a specific sub-step drill:
 * - 'fringe': full solvable scramble with fringe not already solved.
 * - 'last2rows': top (rows - 2) rows solved; bottom 2 rows uniformly scrambled.
 * - 'last3x3': everything outside bottom-right 3×3 solved; 3×3 uniformly scrambled.
 */
export function generateDrillBoard(cols, rows, drillType, rng = Math.random) {
  validateDimensions(cols, rows);
  if (!isDrillSupported(cols, rows, drillType)) {
    throw new Error(`Drill "${drillType}" is not supported on ${cols}x${rows}`);
  }

  if (drillType === 'fringe') {
    for (let attempt = 0; attempt < 30; attempt++) {
      const board = generateScramble(cols, rows, rng);
      if (!isFringeSolved(board, cols, rows)) return board;
    }
    return generateScramble(cols, rows, rng);
  }

  const solved = createSolvedBoard(cols, rows);
  const indices = [];

  if (drillType === 'last2rows') {
    const startIdx = (rows - 2) * cols;
    for (let i = startIdx; i < cols * rows; i++) {
      indices.push(i);
    }
  } else if (drillType === 'last3x3') {
    for (let r = rows - 3; r < rows; r++) {
      for (let c = cols - 3; c < cols; c++) {
        indices.push(r * cols + c);
      }
    }
  } else {
    return generateScramble(cols, rows, rng);
  }

  const baseValues = indices.map((idx) => solved[idx]);

  for (let attempt = 0; attempt < 30; attempt++) {
    const vals = baseValues.slice();
    shuffleSubset(vals, rng);
    const board = solved.slice();
    for (let k = 0; k < indices.length; k++) {
      board[indices[k]] = vals[k];
    }
    if (!isSolvable(board, cols, rows)) {
      // Swap the first two non-zero cells inside the subset to preserve pinned cells.
      let first = -1;
      let second = -1;
      for (const idx of indices) {
        if (board[idx] !== 0) {
          if (first === -1) first = idx;
          else {
            second = idx;
            break;
          }
        }
      }
      if (first !== -1 && second !== -1) {
        const tmp = board[first];
        board[first] = board[second];
        board[second] = tmp;
      }
    }
    if (!isSolved(board)) return board;
  }

  return generateScramble(cols, rows, rng);
}

/**
 * Apply a single tile move ('U', 'D', 'L', 'R') to a board (immutable).
 * Returns null if the move is out of bounds.
 */
export function applySingleMove(board, cols, rows, dir) {
  const delta = BLANK_DELTA[dir];
  if (!delta) return null;
  const blankIdx = board.indexOf(0);
  if (blankIdx === -1) return null;
  const br = Math.floor(blankIdx / cols);
  const bc = blankIdx % cols;
  const tr = br + delta.dr;
  const tc = bc + delta.dc;
  if (tr < 0 || tr >= rows || tc < 0 || tc >= cols) return null;

  const tileIdx = tr * cols + tc;
  const movedTile = board[tileIdx];
  const next = Array.from(board);
  next[blankIdx] = movedTile;
  next[tileIdx] = 0;

  return {
    board: next,
    dir,
    movedTile,
    movedFrom: tileIdx,
    movedTo: blankIdx,
    blankIdx: tileIdx,
  };
}

/**
 * Slide the tile at cellIdx (and any intervening tiles) toward the blank cell.
 * If allowMulti is false, only adjacent tiles can slide.
 * Returns null if cellIdx is invalid or not aligned with the blank.
 */
export function applyCellSlide(board, cols, rows, cellIdx, allowMulti = true) {
  if (cellIdx < 0 || cellIdx >= cols * rows) return null;
  const blankIdx = board.indexOf(0);
  if (blankIdx === -1 || cellIdx === blankIdx) return null;

  const br = Math.floor(blankIdx / cols);
  const bc = blankIdx % cols;
  const cr = Math.floor(cellIdx / cols);
  const cc = cellIdx % cols;

  if (br !== cr && bc !== cc) return null;

  const dr = cr - br;
  const dc = cc - bc;
  const count = Math.abs(dr) + Math.abs(dc);
  if (!allowMulti && count !== 1) return null;

  let dir;
  let stepR = 0;
  let stepC = 0;
  if (dr > 0) {
    dir = 'U';
    stepR = 1;
  } else if (dr < 0) {
    dir = 'D';
    stepR = -1;
  } else if (dc > 0) {
    dir = 'L';
    stepC = 1;
  } else {
    dir = 'R';
    stepC = -1;
  }

  const next = Array.from(board);
  const movedTiles = [];
  let curR = br;
  let curC = bc;
  for (let i = 0; i < count; i++) {
    const nextR = curR + stepR;
    const nextC = curC + stepC;
    const dst = curR * cols + curC;
    const src = nextR * cols + nextC;
    movedTiles.push(next[src]);
    next[dst] = next[src];
    curR = nextR;
    curC = nextC;
  }
  const newBlankIdx = curR * cols + curC;
  next[newBlankIdx] = 0;

  return {
    board: next,
    dir,
    count,
    movedTiles,
    blankIdx: newBlankIdx,
  };
}

/**
 * Parse a move notation string such as "R3 U2 L D" or "RRRUULD"
 * into an array of single-tile direction characters.
 */
export function parseMoveNotation(input) {
  if (Array.isArray(input)) {
    const out = [];
    for (const token of input) {
      if (typeof token === 'string') {
        out.push(...parseMoveNotation(token));
      } else if (token && typeof token.dir === 'string') {
        const count = Number.isInteger(token.count) && token.count > 0 ? token.count : 1;
        const d = token.dir.toUpperCase();
        if (BLANK_DELTA[d]) {
          for (let i = 0; i < count; i++) out.push(d);
        }
      }
    }
    return out;
  }
  if (typeof input !== 'string') return [];

  const upper = input.toUpperCase();
  const out = [];
  const regex = /([UDLR])(\d*)/g;
  let match;
  while ((match = regex.exec(upper)) !== null) {
    const dir = match[1];
    const count = match[2] ? parseInt(match[2], 10) : 1;
    if (count > 0 && count <= 1000) {
      for (let i = 0; i < count; i++) out.push(dir);
    }
  }
  return out;
}

/**
 * Apply a move sequence (string or array) to a board.
 * Invalid/out-of-bounds moves are skipped (recording whether all succeeded).
 */
export function applyMoveSequence(board, cols, rows, movesStrOrArr) {
  const dirs = parseMoveNotation(movesStrOrArr);
  let cur = Array.from(board);
  const applied = [];
  let invalidCount = 0;
  for (const dir of dirs) {
    const res = applySingleMove(cur, cols, rows, dir);
    if (res) {
      cur = res.board;
      applied.push(dir);
    } else {
      invalidCount++;
    }
  }
  return {
    board: cur,
    stmMoves: applied,
    invalidCount,
  };
}

/**
 * Compress consecutive identical single-tile directions into multi-tile tokens.
 */
export function compressMoves(stmMoves) {
  const tokens = [];
  for (let i = 0; i < stmMoves.length; i++) {
    const d = stmMoves[i];
    if (tokens.length > 0 && tokens[tokens.length - 1].dir === d) {
      tokens[tokens.length - 1].count++;
    } else {
      tokens.push({ dir: d, count: 1 });
    }
  }
  return tokens;
}

/**
 * Format single-tile moves in standard compressed notation (e.g. "R3 U2 L D").
 */
export function formatCompressedMoves(stmMoves) {
  return compressMoves(stmMoves)
    .map((t) => (t.count > 1 ? `${t.dir}${t.count}` : t.dir))
    .join(' ');
}

/**
 * Format single-tile moves spaced out (e.g. "R R R U U L D").
 */
export function formatRawMoves(stmMoves) {
  return stmMoves.join(' ');
}

/**
 * Cancel adjacent opposite single-tile moves (e.g. U D -> empty).
 */
export function cancelBacktracks(stmMoves) {
  const stack = [];
  for (let i = 0; i < stmMoves.length; i++) {
    const d = stmMoves[i];
    if (stack.length > 0 && stack[stack.length - 1] === OPPOSITE_DIR[d]) {
      stack.pop();
    } else {
      stack.push(d);
    }
  }
  return stack;
}

/**
 * Count multi-tile moves (MTM) for a flat single-tile move sequence.
 */
export function countMTM(stmMoves) {
  return compressMoves(stmMoves).length;
}

/**
 * Serialize a board state to a compact comma-separated string.
 */
export function serializeState(board) {
  return Array.from(board).join(',');
}

/**
 * Format a board state in SlidySim row-separated scramble notation
 * (e.g. "4 1 3/7 2 6/5 8 0").
 */
export function formatScramble(board, cols, rows) {
  if (!Array.isArray(board) || board.length !== cols * rows) return '';
  const lines = [];
  for (let r = 0; r < rows; r++) {
    lines.push(board.slice(r * cols, (r + 1) * cols).join(' '));
  }
  return lines.join('/');
}

/**
 * Parse and validate a comma/space/slash-separated board state string.
 * Returns Array<number> or null if invalid.
 */
export function parseState(str, cols, rows) {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[\s,/]+/).filter(Boolean);
  const n = cols * rows;
  if (parts.length !== n) return null;

  const board = new Array(n);
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!/^\d+$/.test(parts[i])) return null;
    const v = parseInt(parts[i], 10);
    if (v < 0 || v >= n || seen[v]) return null;
    seen[v] = 1;
    board[i] = v;
  }
  return board;
}

/**
 * Format a positive tile number in the given integer radix (2..36),
 * using uppercase letters A-Z for digits >= 10.
 */
export function formatTileNumber(tileVal, base = 10) {
  if (!Number.isInteger(tileVal) || tileVal <= 0) return '';
  const radix = Number.isInteger(base) && base >= 2 && base <= 36 ? base : 10;
  return tileVal.toString(radix).toUpperCase();
}

/**
 * Get the solved cell row and column for a non-zero tile value.
 */
export function getGoalCoord(tileVal, cols) {
  const idx = tileVal - 1;
  return {
    r: Math.floor(idx / cols),
    c: idx % cols,
  };
}
