import { createSolvedBoard } from '../src/engine/puzzle.js';
import {
  calculateMean,
  calculateTrimmedAverage,
  computeSessionStats,
  formatCategoryLabel,
  formatStatValue,
  formatTime,
  formatTPS,
  getCategoryKey,
} from '../src/engine/stats.js';
import {
  createSessionRecord,
  encodeChallengeURL,
  exportSessionJSON,
  parseChallengeParams,
  parseImportJSON,
  sanitizeRelayStages,
} from '../src/engine/storage.js';
import { assert, assertClose, assertDeepEqual, assertEqual, describe, test } from './harness.mjs';

describe('Stats Engine — WCA Averages & Formatting', () => {
  test('calculates Ao5 and Ao12 trimming best and worst', () => {
    assertEqual(calculateTrimmedAverage([1, 2, 3, 4], 5), null);
    // [10, 20, 30, 40, 100] -> drop 10 & 100 -> mean(20, 30, 40) = 30
    assertClose(calculateTrimmedAverage([10, 20, 30, 40, 100], 5), 30);

    // 12 values -> drop 1 best and 1 worst -> mean of middle 10
    const v12 = [1, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 999];
    assertClose(calculateTrimmedAverage(v12, 12), 10);
  });

  test('calculates Ao50 and Ao100 trimming ceil(5%) = 3 and 5', () => {
    const v50 = new Array(50).fill(5000);
    v50[0] = 1; v50[1] = 2; v50[2] = 3;
    v50[47] = 99997; v50[48] = 99998; v50[49] = 99999;
    assertClose(calculateTrimmedAverage(v50, 50), 5000);

    const v100 = new Array(100).fill(4000);
    for (let i = 0; i < 5; i++) {
      v100[i] = 10 + i;
      v100[95 + i] = 90000 + i;
    }
    assertClose(calculateTrimmedAverage(v100, 100), 4000);
  });

  test('excludes assisted solves from PBs and averages while keeping total count', () => {
    const solves = [
      { timeMs: 1000, stm: 10, mtm: 8, assisted: true }, // fastest, but assisted!
      { timeMs: 5000, stm: 50, mtm: 35, assisted: false },
      { timeMs: 6000, stm: 55, mtm: 40, assisted: false },
      { timeMs: 7000, stm: 60, mtm: 42, assisted: false },
    ];
    const stats = computeSessionStats(solves);
    assertEqual(stats.count, 4);
    assertEqual(stats.cleanCount, 3);
    assertEqual(stats.bestTime, 5000);
    assertClose(stats.currentMo3, 6000);
    assertClose(calculateMean([10, 20, 30], 3), 20);
  });

  test('formats time, TPS, and category keys properly', () => {
    assertEqual(formatTime(1234), '1.234');
    assertEqual(formatTime(65009), '1:05.009');
    assertEqual(formatTPS(20, 2000), '10.00');
    assertEqual(getCategoryKey(4, 4, 'standard'), '4x4:standard');
    assertEqual(getCategoryKey(5, 5, 'drill', 'fringe'), '5x5:drill:fringe');
  });

  test('computes per-metric summaries and formats values for time, TPS, and movecount', () => {
    // 1 assisted (excluded) + 5 clean solves
    // Clean times: [10000, 8000, 12000, 6000, 14000]
    // Clean STMs:  [80,    80,   60,    90,   70]
    // Clean TPS:   [8.0,   10.0, 5.0,   15.0, 5.0]
    const solves = [
      { timeMs: 1000, stm: 10, mtm: 5, assisted: true },
      { timeMs: 10000, stm: 80, mtm: 50, assisted: false },
      { timeMs: 8000, stm: 80, mtm: 48, assisted: false },
      { timeMs: 12000, stm: 60, mtm: 40, assisted: false },
      { timeMs: 6000, stm: 90, mtm: 55, assisted: false },
      { timeMs: 14000, stm: 70, mtm: 42, assisted: false },
    ];
    const stats = computeSessionStats(solves);

    // Timer (lower is better)
    assertEqual(stats.byMetric.time.best, 6000);
    assertClose(stats.byMetric.time.currentMo3, (12000 + 6000 + 14000) / 3);
    assertClose(stats.byMetric.time.currentAo5, (8000 + 10000 + 12000) / 3);
    assertClose(stats.byMetric.time.bestAo5, 10000);
    assertClose(stats.byMetric.time.mean, 10000);

    // Turn Speed / TPS (higher is better)
    assertClose(stats.byMetric.tps.best, 15.0);
    assertClose(stats.byMetric.tps.currentMo3, (5.0 + 15.0 + 5.0) / 3);
    assertClose(stats.byMetric.tps.currentAo5, (5.0 + 8.0 + 10.0) / 3);
    assertClose(stats.byMetric.tps.bestAo5, (5.0 + 8.0 + 10.0) / 3);
    assertClose(stats.byMetric.tps.mean, (8.0 + 10.0 + 5.0 + 15.0 + 5.0) / 5);

    // Movecount / STM (lower is better)
    assertEqual(stats.byMetric.moves.best, 60);
    assertClose(stats.byMetric.moves.currentMo3, (60 + 90 + 70) / 3);
    assertClose(stats.byMetric.moves.currentAo5, (70 + 80 + 80) / 3);
    assertClose(stats.byMetric.moves.bestAo5, (70 + 80 + 80) / 3);
    assertClose(stats.byMetric.moves.mean, 76);

    // Formatting
    assertEqual(formatStatValue(null, 'time'), ' — ');
    assertEqual(formatStatValue(6000, 'time', { isSingle: true }), '6.000');
    assertEqual(formatStatValue(8.6, 'tps'), '8.60');
    assertEqual(formatStatValue(60, 'moves', { isSingle: true }), '60');
    assertEqual(formatStatValue(60, 'moves'), '60.00');
  });
});

describe('Storage — Shareable Challenge URLs', () => {
  test('encodes and parses valid challenge URL parameters', () => {
    const board = createSolvedBoard(3, 3);
    const url = encodeChallengeURL('https://example.com/slidy/', {
      cols: 3,
      rows: 3,
      board,
      mode: 'drill',
      drillType: 'last2rows',
    });
    const qIdx = url.indexOf('?');
    assert(qIdx !== -1, 'encoded URL must have query string');
    const parsed = parseChallengeParams(url.slice(qIdx));
    assertEqual(parsed.cols, 3);
    assertEqual(parsed.rows, 3);
    assertEqual(parsed.mode, 'drill');
    assertEqual(parsed.drillType, 'last2rows');
    assertDeepEqual(parsed.board, board);
  });

  test('rejects malformed or out-of-range challenge query strings', () => {
    assertEqual(parseChallengeParams('?size=1x4&state=1,2,3,0'), null);
    assertEqual(parseChallengeParams('?size=3x3&state=1,2,3'), null);
    assertEqual(parseChallengeParams(''), null);
  });

  test('round-trips named sessions and sessionId on export/import JSON', () => {
    const s1 = createSessionRecord('Main Grind');
    const s2 = createSessionRecord('3x3 Practice');
    assert(s1.id.startsWith('session-'));
    assertEqual(s1.name, 'Main Grind');

    const exported = exportSessionJSON({
      settings: { cols: 4, rows: 4 },
      sessions: [s1, s2],
      activeSessionId: s2.id,
      solves: [
        { id: 'v1', sessionId: s1.id, cols: 4, rows: 4, timeMs: 12000, stm: 80, mtm: 50 },
        { id: 'v2', sessionId: s2.id, cols: 3, rows: 3, timeMs: 3500, stm: 24, mtm: 18 },
      ],
    });
    const parsed = parseImportJSON(exported);
    assertEqual(parsed.ok, true);
    assertEqual(parsed.sessions.length, 2);
    assertEqual(parsed.sessions[0].name, 'Main Grind');
    assertEqual(parsed.sessions[1].name, '3x3 Practice');
    assertEqual(parsed.solves[0].sessionId, s1.id);
    assertEqual(parsed.solves[1].sessionId, s2.id);
  });

  test('round-trips per-puzzle customSchemesByPuzzle and colorSchemeByPuzzle', () => {
    const exported = exportSessionJSON({
      settings: {
        cols: 4,
        rows: 4,
        colorSchemeByPuzzle: { '4x4': 'custom:s4', '8x8': 'custom:s8' },
        customSchemesByPuzzle: {
          '4x4': [{ id: 's4', name: 'Grids 4×4', showNextLayerBar: true, layers: [{ type: 'fringe' }] }],
          '8x8': [{ id: 's8', name: 'Grids 8×8', showNextLayerBar: true, layers: [{ type: 'row-grids' }] }],
        },
      },
      sessions: [createSessionRecord('Default')],
      activeSessionId: 'session-default',
      solves: [],
    });
    const parsed = parseImportJSON(exported);
    assertEqual(parsed.ok, true);
    assertEqual(parsed.customSchemesByPuzzle['4x4'].length, 1);
    assertEqual(parsed.customSchemesByPuzzle['4x4'][0].name, 'Grids 4×4');
    assertEqual(parsed.customSchemesByPuzzle['8x8'].length, 1);
    assertEqual(parsed.customSchemesByPuzzle['8x8'][0].name, 'Grids 8×8');
    assertEqual(parsed.settings.colorSchemeByPuzzle['4x4'], 'custom:s4');
    assertEqual(parsed.settings.colorSchemeByPuzzle['8x8'], 'custom:s8');
  });

  test('formats custom marathon and custom relay category keys and labels', () => {
    const mKey = getCategoryKey(4, 4, 'marathon', null, 15);
    assertEqual(mKey, '4x4:marathon:15');
    assertEqual(formatCategoryLabel(mKey), '4×4 Marathon (15)');

    const r3Key = getCategoryKey(4, 4, 'relay', null, 5, 'custom', [[2, 2], [3, 3], [3, 4]]);
    assertEqual(r3Key, 'relay:custom:2x2,3x3,3x4');
    assertEqual(formatCategoryLabel(r3Key), 'Relay 2×2 → 3×3 → 3×4');

    const r6Key = getCategoryKey(4, 4, 'relay', null, 5, 'custom', [
      [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [7, 7],
    ]);
    assertEqual(formatCategoryLabel(r6Key), 'Relay 2×2 → … → 7×7 (6)');
  });

  test('sanitizes custom relay stages and round-trips marathon/relay settings in JSON', () => {
    assertDeepEqual(sanitizeRelayStages([[1, 2], [3, 3]]), [[2, 2], [3, 3], [4, 4]]);
    assertDeepEqual(sanitizeRelayStages([[2, 2], [11, 4], [3, 4], 'bad']), [[2, 2], [3, 4]]);
    const longList = Array.from({ length: 25 }, () => [3, 3]);
    assertEqual(sanitizeRelayStages(longList).length, 20);

    const exported = exportSessionJSON({
      settings: {
        cols: 4,
        rows: 4,
        marathonCount: 15,
        relayPreset: 'custom',
        customRelayStages: [[2, 2], [3, 2], [4, 4]],
        tileFont: 'mono',
        tileFontSize: 135,
        numberBaseByPuzzle: { '4x4': 16, '3x3': 2 },
        borderWidth: 0,
      },
      sessions: [createSessionRecord('Default')],
      activeSessionId: 'session-default',
      solves: [],
    });
    const parsed = parseImportJSON(exported);
    assertEqual(parsed.ok, true);
    assertEqual(parsed.settings.marathonCount, 15);
    assertDeepEqual(parsed.settings.customRelayStages, [[2, 2], [3, 2], [4, 4]]);
    assertEqual(parsed.settings.tileFont, 'mono');
    assertEqual(parsed.settings.tileFontSize, 135);
    assertDeepEqual(parsed.settings.numberBaseByPuzzle, { '4x4': 16, '3x3': 2 });
    assertEqual(parsed.settings.borderWidth, 0);
  });
});
