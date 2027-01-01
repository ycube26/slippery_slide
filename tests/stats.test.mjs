import { createSchemeTemplate } from '../src/engine/colors.js';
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
  getCategoryLabel,
} from '../src/engine/stats.js';
import {
  createSessionRecord,
  encodeChallengeURL,
  exportSessionJSON,
  generateRelayStages,
  getDefaultSettings,
  loadStore,
  parseChallengeParams,
  parseImportJSON,
  parseRelayRange,
  sanitizeCustomFonts,
  sanitizeRelayStages,
  sanitizeVisualTimeline,
  saveStore,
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
    assertEqual(formatCategoryLabel(r6Key), 'Relay 2×2 → 7×7');
    assertEqual(getCategoryLabel(r6Key), 'Relay 2×2 → 7×7');

    // Non-consecutive custom relay with > 4 stages uses ellipsis summary
    const rNonConsec = getCategoryKey(4, 4, 'relay', null, 5, 'custom', [
      [2, 2], [3, 4], [4, 4], [5, 3], [6, 6], [7, 5],
    ]);
    assertEqual(formatCategoryLabel(rNonConsec), 'Relay 2×2 → … → 7×5 (6)');

    // Forward & reversed built-in presets and dynamic relay modes (nxn, height, width)
    assertEqual(getCategoryKey(4, 4, 'relay', null, 5, '2-4', null, false), 'relay:2-4');
    assertEqual(formatCategoryLabel('relay:2-4'), 'Relay 2×2 → 4×4');
    assertEqual(getCategoryKey(4, 4, 'relay', null, 5, '2-4', null, true), 'relay:2-4:rev');
    assertEqual(formatCategoryLabel('relay:2-4:rev'), 'Relay 4×4 → 2×2');

    const nxnRevKey = getCategoryKey(4, 4, 'relay', null, 5, 'nxn', [[6, 6], [5, 5], [4, 4], [3, 3], [2, 2]], true);
    assertEqual(nxnRevKey, 'relay:custom:6x6,5x5,4x4,3x3,2x2');
    assertEqual(formatCategoryLabel(nxnRevKey), 'Relay 6×6 → 2×2');

    const hKey = getCategoryKey(4, 4, 'relay', null, 5, 'height', [[2, 6], [3, 6], [4, 6], [5, 6], [6, 6]], false);
    assertEqual(hKey, 'relay:custom:2x6,3x6,4x6,5x6,6x6');
    assertEqual(formatCategoryLabel(hKey), 'Relay 2×6 → 6×6');

    const wKey = getCategoryKey(4, 4, 'relay', null, 5, 'width', [[6, 2], [6, 3], [6, 4], [6, 5], [6, 6]], false);
    assertEqual(wKey, 'relay:custom:6x2,6x3,6x4,6x5,6x6');
    assertEqual(formatCategoryLabel(wKey), 'Relay 6×2 → 6×6');
  });

  test('parseRelayRange and generateRelayStages support nxn, height, width, descending, reverse, and clamping', () => {
    assertDeepEqual(parseRelayRange('2-6'), { ok: true, start: 2, end: 6, values: [2, 3, 4, 5, 6] });
    assertDeepEqual(parseRelayRange('2–6'), { ok: true, start: 2, end: 6, values: [2, 3, 4, 5, 6] });
    assertDeepEqual(parseRelayRange('2..6'), { ok: true, start: 2, end: 6, values: [2, 3, 4, 5, 6] });
    assertDeepEqual(parseRelayRange('2 to 6'), { ok: true, start: 2, end: 6, values: [2, 3, 4, 5, 6] });
    assertDeepEqual(parseRelayRange('6-2'), { ok: true, start: 6, end: 2, values: [6, 5, 4, 3, 2] });
    assertDeepEqual(parseRelayRange('1-12'), { ok: true, start: 2, end: 10, values: [2, 3, 4, 5, 6, 7, 8, 9, 10] });
    assertEqual(parseRelayRange('4-4').ok, false);
    assertEqual(parseRelayRange('1-1').ok, false);
    assertEqual(parseRelayRange('bad').ok, false);
    assertEqual(parseRelayRange(null).ok, false);

    assertDeepEqual(generateRelayStages({ type: 'nxn', range: '2-5' }), {
      ok: true,
      stages: [[2, 2], [3, 3], [4, 4], [5, 5]],
    });
    assertDeepEqual(generateRelayStages({ type: 'nxn', range: '2-5', reverse: true }), {
      ok: true,
      stages: [[5, 5], [4, 4], [3, 3], [2, 2]],
    });
    assertDeepEqual(generateRelayStages({ type: 'height', range: '2-4', fixedSize: 6 }), {
      ok: true,
      stages: [[2, 6], [3, 6], [4, 6]],
    });
    assertDeepEqual(generateRelayStages({ type: 'height', range: '2-4', fixedSize: 99, reverse: true }), {
      ok: true,
      stages: [[4, 10], [3, 10], [2, 10]],
    });
    assertDeepEqual(generateRelayStages({ type: 'width', range: '2-4', fixedSize: 6 }), {
      ok: true,
      stages: [[6, 2], [6, 3], [6, 4]],
    });
    assertDeepEqual(generateRelayStages({ type: 'width', range: '4-2', fixedSize: 1 }), {
      ok: true,
      stages: [[2, 4], [2, 3], [2, 2]],
    });
    assertDeepEqual(generateRelayStages({ type: 'presets', preset: '2-4', reverse: true }), {
      ok: true,
      stages: [[4, 4], [3, 3], [2, 2]],
    });
    assertDeepEqual(generateRelayStages({ type: 'custom', customStages: [[2, 2], [3, 4], [5, 5]], reverse: true }), {
      ok: true,
      stages: [[5, 5], [3, 4], [2, 2]],
    });
    assertEqual(generateRelayStages({ type: 'nxn', range: 'bad' }).ok, false);
    assertEqual(generateRelayStages({ type: 'unknown' }).ok, false);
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

  test('sanitizes customFonts, font styles, boardSize, and visualTimeline across JSON and store persistence', () => {
    const defaults = getDefaultSettings();
    assertDeepEqual(defaults.customFonts, []);
    assertEqual(defaults.tileFontBold, true);
    assertEqual(defaults.tileFontItalic, false);
    assertEqual(defaults.tileFontUnderline, false);
    assertEqual(defaults.boardSize, 480);
    assertEqual(defaults.relayReverse, false);
    assertEqual(defaults.relayNxnRange, '2-6');
    assertEqual(defaults.relayHeightRange, '2-6');
    assertEqual(defaults.relayHeightFixed, 6);
    assertEqual(defaults.relayWidthRange, '2-6');
    assertEqual(defaults.relayWidthFixed, 6);
    assertEqual(defaults.gridsAutoFocus, false);
    assertDeepEqual(defaults.gridsFocusSourceByPuzzle, {});

    // sanitizeCustomFonts validation, deduplication, and cap
    const validFontA = {
      id: 'font-1',
      name: '  Arcade Sans \n',
      family: 'CustomFont_1";bad{}',
      dataUrl: 'data:font/woff2;base64,d09GMgABAAAAAA==',
    };
    const validFontB = {
      id: 'font-2',
      name: 'Octet Font',
      family: 'CustomFont_2',
      dataUrl: 'data:application/octet-stream;base64,AAEAAA==',
    };
    const cleanedFonts = sanitizeCustomFonts([
      validFontA,
      { ...validFontA, name: 'Duplicate ID' },
      validFontB,
      { id: 'bad-mime', name: 'Bad', family: 'Bad', dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' },
      { id: 'bad-url', name: 'Bad2', family: 'Bad2', dataUrl: 'https://evil.example/font.woff2' },
      { id: 'too-big', name: 'Huge', family: 'Huge', dataUrl: `data:font/ttf;base64,${'A'.repeat(2_800_010)}` },
    ]);
    assertEqual(cleanedFonts.length, 2);
    assertEqual(cleanedFonts[0].id, 'font-1');
    assertEqual(cleanedFonts[0].name, 'Arcade Sans');
    assertEqual(cleanedFonts[0].family, 'CustomFont_1bad');
    assertEqual(cleanedFonts[1].id, 'font-2');

    const manyFonts = Array.from({ length: 25 }, (_, i) => ({
      id: `f-${i}`,
      name: `Font ${i}`,
      family: `CustomFont_${i}`,
      dataUrl: 'data:font/ttf;base64,AAEAAA==',
    }));
    assertEqual(sanitizeCustomFonts(manyFonts).length, 20);

    // sanitizeVisualTimeline validation, sorting, and cap
    assertEqual(sanitizeVisualTimeline(null), null);
    assertEqual(sanitizeVisualTimeline([]), null);
    assertEqual(sanitizeVisualTimeline([{ moveIndex: -1, scheme: 'fringe' }]), null);

    const grids = createSchemeTemplate('grids-auto', 8, 8);
    const cleanedTimeline = sanitizeVisualTimeline([
      {
        moveIndex: 12,
        scheme: `custom:${grids.id}`,
        customScheme: grids,
        layerIndex: 1,
        shadedBlocks: [3, 1, 3, -5],
        shadeOpacity: 1.5,
        shadingBlockLayer: { type: 'col-grids', blockW: 4, blockH: 15 },
      },
      { moveIndex: 0, scheme: 'fringe', customScheme: null, layerIndex: 0, shadedBlocks: null, shadeOpacity: 0.65, shadingBlockLayer: { type: 'invalid', blockW: 2, blockH: 2 } },
      { moveIndex: 6, scheme: `custom:${grids.id}`, customScheme: grids, layerIndex: 0, shadedBlocks: [], shadeOpacity: -0.2 },
    ]);
    assertEqual(cleanedTimeline.length, 3);
    assertEqual(cleanedTimeline[0].moveIndex, 0);
    assertEqual(cleanedTimeline[0].shadedBlocks, null);
    assertEqual(cleanedTimeline[0].shadingBlockLayer, null);
    assertEqual(cleanedTimeline[1].moveIndex, 6);
    assertDeepEqual(cleanedTimeline[1].shadedBlocks, []);
    assertEqual(cleanedTimeline[1].shadeOpacity, 0);
    assertEqual(cleanedTimeline[1].shadingBlockLayer, null);
    assertEqual(cleanedTimeline[2].moveIndex, 12);
    assertDeepEqual(cleanedTimeline[2].shadedBlocks, [1, 3]);
    assertEqual(cleanedTimeline[2].shadeOpacity, 1);
    assertDeepEqual(cleanedTimeline[2].shadingBlockLayer, { type: 'col-grids', blockW: 4, blockH: 10 });

    const hugeTimeline = Array.from({ length: 550 }, (_, i) => ({ moveIndex: i, scheme: 'fringe' }));
    assertEqual(sanitizeVisualTimeline(hugeTimeline).length, 500);

    // Round-trip through exportSessionJSON / parseImportJSON
    const sess = createSessionRecord('Timeline Test');
    const exported = exportSessionJSON({
      settings: {
        ...defaults,
        customFonts: [validFontA],
        tileFont: 'custom:font-1',
        tileFontBold: false,
        tileFontItalic: true,
        tileFontUnderline: true,
        boardSize: 640,
        relayReverse: true,
        relayNxnRange: '3-7',
        relayHeightRange: '2-5',
        relayHeightFixed: 5,
        relayWidthRange: '2-4',
        relayWidthFixed: 7,
        gridsAutoFocus: true,
        gridsFocusSourceByPuzzle: { '8x8': 'scheme-1:0', '4x4': 'auto', 'bad': 'auto', '5x5': 'malformed' },
      },
      sessions: [sess],
      activeSessionId: sess.id,
      solves: [
        {
          id: 'solve-with-tl',
          sessionId: sess.id,
          cols: 8,
          rows: 8,
          timeMs: 42000,
          stm: 320,
          mtm: 200,
          visualTimeline: cleanedTimeline,
        },
        {
          id: 'solve-legacy',
          sessionId: sess.id,
          cols: 4,
          rows: 4,
          timeMs: 8500,
          stm: 64,
          mtm: 42,
        },
      ],
    });
    const imported = parseImportJSON(exported);
    assertEqual(imported.ok, true);
    assertEqual(imported.settings.customFonts.length, 1);
    assertEqual(imported.settings.customFonts[0].id, 'font-1');
    assertEqual(imported.settings.tileFontBold, false);
    assertEqual(imported.settings.tileFontItalic, true);
    assertEqual(imported.settings.tileFontUnderline, true);
    assertEqual(imported.settings.boardSize, 640);
    assertEqual(imported.settings.relayReverse, true);
    assertEqual(imported.settings.relayNxnRange, '3-7');
    assertEqual(imported.settings.relayHeightRange, '2-5');
    assertEqual(imported.settings.relayHeightFixed, 5);
    assertEqual(imported.settings.relayWidthRange, '2-4');
    assertEqual(imported.settings.relayWidthFixed, 7);
    assertEqual(imported.settings.gridsAutoFocus, true);
    assertDeepEqual(imported.settings.gridsFocusSourceByPuzzle, { '8x8': 'scheme-1:0', '4x4': 'auto' });
    assertEqual(imported.solves.length, 2);
    assertEqual(imported.solves[0].visualTimeline.length, 3);
    assertDeepEqual(imported.solves[0].visualTimeline[2].shadedBlocks, [1, 3]);
    assertDeepEqual(imported.solves[0].visualTimeline[2].shadingBlockLayer, { type: 'col-grids', blockW: 4, blockH: 10 });
    assertEqual('visualTimeline' in imported.solves[1], false, 'legacy solve without visualTimeline stays clean');

    // Clamp out-of-range boardSize and invalid booleans on import
    const noisyImport = parseImportJSON(JSON.stringify({
      settings: {
        customFonts: [{ id: 'bad', name: 'x', family: 'x', dataUrl: 'data:text/plain;base64,QQ==' }],
        tileFontBold: 'yes',
        tileFontItalic: 1,
        tileFontUnderline: null,
        boardSize: 1200,
      },
      solves: [],
    }));
    assertEqual(noisyImport.ok, true);
    assertDeepEqual(noisyImport.settings.customFonts, []);
    assertEqual(noisyImport.settings.tileFontBold, true);
    assertEqual(noisyImport.settings.tileFontItalic, false);
    assertEqual(noisyImport.settings.tileFontUnderline, false);
    assertEqual(noisyImport.settings.boardSize, 840);

    // Round-trip through saveStore / loadStore with an in-memory localStorage shim
    const prevStorage = globalThis.localStorage;
    const mem = new Map();
    globalThis.localStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    try {
      const saved = saveStore({
        settings: {
          ...defaults,
          customFonts: [validFontB],
          tileFontBold: false,
          tileFontItalic: true,
          tileFontUnderline: true,
          boardSize: 150, // should clamp to 240 on load
          relayReverse: true,
          relayNxnRange: 'bad',
          relayHeightRange: '2-8',
          relayHeightFixed: 99, // clamps to 10
          relayWidthRange: '5-2',
          relayWidthFixed: 1, // clamps to 2
          gridsAutoFocus: true,
          gridsFocusSourceByPuzzle: { '4x4': 's1:1', '3x3': 'auto' },
        },
        sessions: [sess],
        activeSessionId: sess.id,
        solves: [
          { id: 's-tl', sessionId: sess.id, cols: 8, rows: 8, timeMs: 30000, stm: 210, mtm: 150, visualTimeline: cleanedTimeline },
          { id: 's-old', sessionId: sess.id, cols: 4, rows: 4, timeMs: 9000, stm: 70, mtm: 45 },
        ],
      });
      assertEqual(saved, true);
      const loaded = loadStore();
      assertEqual(loaded.settings.customFonts.length, 1);
      assertEqual(loaded.settings.customFonts[0].id, 'font-2');
      assertEqual(loaded.settings.tileFontBold, false);
      assertEqual(loaded.settings.tileFontItalic, true);
      assertEqual(loaded.settings.tileFontUnderline, true);
      assertEqual(loaded.settings.boardSize, 240);
      assertEqual(loaded.settings.relayReverse, true);
      assertEqual(loaded.settings.relayNxnRange, '2-6');
      assertEqual(loaded.settings.relayHeightRange, '2-8');
      assertEqual(loaded.settings.relayHeightFixed, 10);
      assertEqual(loaded.settings.relayWidthRange, '5-2');
      assertEqual(loaded.settings.relayWidthFixed, 2);
      assertEqual(loaded.settings.gridsAutoFocus, true);
      assertDeepEqual(loaded.settings.gridsFocusSourceByPuzzle, { '4x4': 's1:1', '3x3': 'auto' });
      assertEqual(loaded.solves[0].visualTimeline.length, 3);
      assertDeepEqual(loaded.solves[0].visualTimeline[2].shadingBlockLayer, { type: 'col-grids', blockW: 4, blockH: 10 });
      assertEqual('visualTimeline' in loaded.solves[1], false);
    } finally {
      if (prevStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = prevStorage;
      }
    }
  });

  test('sanitizes and round-trips secBarBorderWidth across defaults, JSON import/export, and store persistence', () => {
    const defaults = getDefaultSettings();
    assertEqual(defaults.secBarBorderWidth, 1);

    // Valid 0 is preserved through export/import JSON
    const exportedZero = exportSessionJSON({
      settings: { ...defaults, secBarBorderWidth: 0 },
      sessions: [createSessionRecord('Strip Border')],
      activeSessionId: 'session-default',
      solves: [],
    });
    const parsedZero = parseImportJSON(exportedZero);
    assertEqual(parsedZero.ok, true);
    assertEqual(parsedZero.settings.secBarBorderWidth, 0);

    // Valid 3 round-trips cleanly
    const exportedThree = exportSessionJSON({
      settings: { ...defaults, secBarBorderWidth: 3 },
      sessions: [createSessionRecord('Strip Border')],
      activeSessionId: 'session-default',
      solves: [],
    });
    assertEqual(parseImportJSON(exportedThree).settings.secBarBorderWidth, 3);

    // Clamping and invalid string fallback on JSON import
    const clampHigh = parseImportJSON(JSON.stringify({ settings: { secBarBorderWidth: 9 }, solves: [] }));
    assertEqual(clampHigh.settings.secBarBorderWidth, 4);

    const clampLow = parseImportJSON(JSON.stringify({ settings: { secBarBorderWidth: -2 }, solves: [] }));
    assertEqual(clampLow.settings.secBarBorderWidth, 0);

    const invalidStr = parseImportJSON(JSON.stringify({ settings: { secBarBorderWidth: 'thick' }, solves: [] }));
    assertEqual(invalidStr.settings.secBarBorderWidth, 1);

    // loadStore / saveStore sanitization and persistence
    const prevStorage = globalThis.localStorage;
    const mem = new Map();
    globalThis.localStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    try {
      const sess = createSessionRecord('Strip Store');
      saveStore({ settings: { ...defaults, secBarBorderWidth: 0 }, sessions: [sess], activeSessionId: sess.id, solves: [] });
      assertEqual(loadStore().settings.secBarBorderWidth, 0);

      saveStore({ settings: { ...defaults, secBarBorderWidth: 9 }, sessions: [sess], activeSessionId: sess.id, solves: [] });
      assertEqual(loadStore().settings.secBarBorderWidth, 4);

      saveStore({ settings: { ...defaults, secBarBorderWidth: -2 }, sessions: [sess], activeSessionId: sess.id, solves: [] });
      assertEqual(loadStore().settings.secBarBorderWidth, 0);

      saveStore({ settings: { ...defaults, secBarBorderWidth: 'bad' }, sessions: [sess], activeSessionId: sess.id, solves: [] });
      assertEqual(loadStore().settings.secBarBorderWidth, 1);
    } finally {
      if (prevStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = prevStorage;
      }
    }
  });
});
