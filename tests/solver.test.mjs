import {
  applyMoveSequence,
  applySingleMove,
  createSolvedBoard,
  generateScramble,
  isSolved,
} from '../src/engine/puzzle.js';
import {
  buildWD4x4Table,
  computeHeuristic,
  computeLinearConflict,
  computeManhattan,
  solveLargeGrid,
  solveOptimalIDA,
} from '../src/engine/solver.js';
import { assert, assertEqual, describe, test } from './harness.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function scrambleByRandomWalk(cols, rows, steps, rng) {
  let board = createSolvedBoard(cols, rows);
  const dirs = ['U', 'D', 'L', 'R'];
  const opp = { U: 'D', D: 'U', L: 'R', R: 'L' };
  let prev = null;
  for (let i = 0; i < steps; i++) {
    const valid = dirs.filter((d) => d !== opp[prev] && applySingleMove(board, cols, rows, d));
    const pick = valid[Math.floor(rng() * valid.length)];
    board = applySingleMove(board, cols, rows, pick).board;
    prev = pick;
  }
  return board;
}

describe('Solver Engine — Heuristics & Walking Distance', () => {
  test('4×4 Walking Distance table has exact size 24,964', () => {
    const wd = buildWD4x4Table();
    assertEqual(wd.size, 24964, 'WD table size');
  });

  test('Linear Conflict is exact and admissible for [3,1,2] reversed row', () => {
    // Row 0 has tiles [3, 1, 2] belonging to row 0: removing tile 3 resolves all conflicts (+2, NOT +4)
    const board = [3, 1, 2, 4, 5, 6, 7, 8, 0];
    assertEqual(computeLinearConflict(board, 3, 3), 2, 'linear conflict for [3,1,2]');
  });

  test('Manhattan + LC and WD heuristics are 0 on solved boards', () => {
    const s3 = createSolvedBoard(3, 3);
    assertEqual(computeManhattan(s3, 3, 3), 0);
    assertEqual(computeHeuristic(s3, 3, 3), 0);

    const s4 = createSolvedBoard(4, 4);
    const wd = buildWD4x4Table();
    assertEqual(computeHeuristic(s4, 4, 4, wd), 0);
  });
});

describe('Solver Engine — Optimal IDA* (3×3 & 4×4)', () => {
  test('solves 15 random 3×3 scrambles optimally with admissible heuristic', () => {
    const rng = makeRng(101);
    for (let i = 0; i < 15; i++) {
      const b = generateScramble(3, 3, rng);
      const h = computeHeuristic(b, 3, 3);
      const res = solveOptimalIDA(b, 3, 3, { maxTimeMs: 5000 });
      assert(res.solved, `3x3 scramble #${i} must be solved`);
      assert(res.optimal, `3x3 scramble #${i} must be optimal`);
      assert(h <= res.stm, `heuristic ${h} must be <= optimal ${res.stm}`);
      const check = applyMoveSequence(b, 3, 3, res.moves);
      assert(isSolved(check.board), `3x3 solution #${i} must reach solved state`);
      assertEqual(check.invalidCount, 0, 'zero invalid moves');
    }
  });

  test('solves known 31-move hardest 8-puzzle state optimally', () => {
    const hardest = [8, 6, 7, 2, 5, 4, 3, 0, 1];
    const res = solveOptimalIDA(hardest, 3, 3, { maxTimeMs: 10000 });
    assert(res.solved, 'hardest 8-puzzle must solve');
    assertEqual(res.stm, 31, 'optimal length of hardest 8-puzzle');
    const check = applyMoveSequence(hardest, 3, 3, res.moves);
    assert(isSolved(check.board), 'solution must solve hardest 8-puzzle');
  });

  test('solves 4×4 scrambles optimally with Walking Distance', () => {
    const rng = makeRng(303);
    const wd = buildWD4x4Table();
    for (let i = 0; i < 5; i++) {
      const b = scrambleByRandomWalk(4, 4, 24, rng);
      const h = computeHeuristic(b, 4, 4, wd);
      const res = solveOptimalIDA(b, 4, 4, { maxTimeMs: 6000 });
      assert(res.solved, `4x4 walk #${i} must solve`);
      assert(res.optimal, `4x4 walk #${i} must be optimal`);
      assert(h <= res.stm, `WD heuristic ${h} must be <= optimal ${res.stm}`);
      const check = applyMoveSequence(b, 4, 4, res.moves);
      assert(isSolved(check.board), `4x4 solution #${i} must reach solved state`);
    }
  });
});

describe('Solver Engine — Constructive Fringe Solver (Large & Rectangular Grids)', () => {
  test('solves scrambles across 5×5, 6×6, 8×8, 5×4, 4×5, 2×5, 5×2', () => {
    const rng = makeRng(777);
    const cases = [
      [5, 5, 5],
      [6, 6, 3],
      [8, 8, 2],
      [5, 4, 3],
      [4, 5, 3],
      [2, 5, 3],
      [5, 2, 3],
    ];
    for (const [cols, rows, count] of cases) {
      for (let i = 0; i < count; i++) {
        const b = generateScramble(cols, rows, rng);
        const res = solveLargeGrid(b, cols, rows);
        assert(res.solved, `${cols}x${rows} #${i} must solve: ${res.error || ''}`);
        const check = applyMoveSequence(b, cols, rows, res.moves);
        assert(isSolved(check.board), `${cols}x${rows} #${i} final board must be solved`);
        assertEqual(check.invalidCount, 0, `${cols}x${rows} #${i} invalid moves`);
      }
    }
  });
});
