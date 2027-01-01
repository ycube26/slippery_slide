import {
  TILE_FONT_OPTIONS,
  TILE_FONT_STACKS,
  buildExclusiveBlockShadeMask,
  createLayerDefaults,
  createSchemeTemplate,
  describeVisualSnapshot,
  findNextUnsolvedBlock,
  findParentBlockGridLayer,
  findPreviousBlockGridLayer,
  getCustomSchemeTileStyle,
  getEnabledLayerIndices,
  getLayerBandColors,
  getLayerBlockGrid,
  getLayerBlockInfo,
  getSlidyFringeIndex,
  getSlidyRainbowColors,
  getTileColorStyle,
  getTileFontFamily,
  isBlockGridLayer,
  isBlockSolved,
  isInnerBlockLayer,
  isTileShaded,
  resolveActiveLayerIndex,
  resolveLayerColor,
  resolveVisualSnapshotAtStep,
  validateCustomScheme,
} from '../src/engine/colors.js';
import {
  applyCellSlide,
  applyMoveSequence,
  applySingleMove,
  cancelBacktracks,
  compressMoves,
  countInversions,
  countMTM,
  createSolvedBoard,
  fixParity,
  formatCompressedMoves,
  formatScramble,
  formatTileNumber,
  generateDrillBoard,
  generateScramble,
  isFringeSolved,
  isSolved,
  isSolvable,
  parseMoveNotation,
  parseState,
  serializeState,
} from '../src/engine/puzzle.js';
import { assert, assertDeepEqual, assertEqual, describe, test } from './harness.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('Puzzle Engine — Solvability & Parity', () => {
  test('solved boards are solvable and recognized across square and rectangular grids', () => {
    const sizes = [
      [2, 2], [3, 3], [4, 4], [5, 5],
      [3, 2], [2, 3], [4, 3], [5, 4], [2, 5], [5, 2],
    ];
    for (const [c, r] of sizes) {
      const b = createSolvedBoard(c, r);
      assert(isSolved(b), `${c}x${r} should be solved`);
      assert(isSolvable(b, c, r), `${c}x${r} solved board must be solvable`);
      assertEqual(countInversions(b), 0, `${c}x${r} inversions`);
    }
  });

  test('detects unsolvable swaps and fixParity restores solvability', () => {
    const sizes = [
      [2, 2], [3, 3], [4, 4], [5, 5], [4, 3], [3, 4],
    ];
    for (const [c, r] of sizes) {
      const bad = createSolvedBoard(c, r);
      const tmp = bad[0];
      bad[0] = bad[1];
      bad[1] = tmp;
      assert(!isSolvable(bad, c, r), `${c}x${r} swapped board must be unsolvable`);
      const fixed = fixParity(bad, c, r);
      assert(isSolvable(fixed, c, r), `${c}x${r} fixParity must restore solvability`);
    }
  });

  test('100 random scrambles per size are always solvable and not solved', () => {
    const rng = makeRng(42);
    const sizes = [
      [2, 2], [3, 3], [4, 4], [5, 5], [3, 2], [2, 3], [4, 3], [5, 4],
    ];
    for (const [c, r] of sizes) {
      for (let i = 0; i < 100; i++) {
        const b = generateScramble(c, r, rng);
        assert(isSolvable(b, c, r), `${c}x${r} scramble #${i} must be solvable`);
        assert(!isSolved(b), `${c}x${r} scramble #${i} must not be solved`);
      }
    }
  });
});

describe('Puzzle Engine — Moves, Multi-Tile Slides & Notation', () => {
  test('applySingleMove follows tile-movement direction convention', () => {
    const solved = createSolvedBoard(3, 3); // [1,2,3,4,5,6,7,8,0]
    const r = applySingleMove(solved, 3, 3, 'R'); // tile 8 slides right into blank
    assertDeepEqual(r.board, [1, 2, 3, 4, 5, 6, 7, 0, 8]);
    assertEqual(r.movedTile, 8);

    const d = applySingleMove(r.board, 3, 3, 'D'); // tile 5 slides down into blank
    assertDeepEqual(d.board, [1, 2, 3, 4, 0, 6, 7, 5, 8]);
    assertEqual(d.movedTile, 5);

    const invalid = applySingleMove(solved, 3, 3, 'U'); // no tile below blank
    assertEqual(invalid, null);
  });

  test('applyCellSlide supports multi-tile horizontal and vertical slides', () => {
    const solved = createSolvedBoard(4, 4);
    // Slide entire bottom row right by clicking index 12 (tile 13)
    const h = applyCellSlide(solved, 4, 4, 12, true);
    assertEqual(h.dir, 'R');
    assertEqual(h.count, 3);
    assertDeepEqual(h.board.slice(12, 16), [0, 13, 14, 15]);

    // When allowMulti is false, non-adjacent slide returns null
    assertEqual(applyCellSlide(solved, 4, 4, 12, false), null);

    // Slide entire left column down by clicking index 0 (tile 1)
    const v = applyCellSlide(h.board, 4, 4, 0, true);
    assertEqual(v.dir, 'D');
    assertEqual(v.count, 3);
    assertEqual(v.board[0], 0);
    assertEqual(v.board[4], 1);
    assertEqual(v.board[8], 5);
    assertEqual(v.board[12], 9);
  });

  test('notation parse, compress, round-trip, and cancelBacktracks', () => {
    const dirs = parseMoveNotation('R3 U2 L D');
    assertDeepEqual(dirs, ['R', 'R', 'R', 'U', 'U', 'L', 'D']);
    assertEqual(formatCompressedMoves(dirs), 'R3 U2 L D');
    assertEqual(countMTM(dirs), 4);
    assertDeepEqual(compressMoves(dirs), [
      { dir: 'R', count: 3 },
      { dir: 'U', count: 2 },
      { dir: 'L', count: 1 },
      { dir: 'D', count: 1 },
    ]);

    assertDeepEqual(parseMoveNotation('RRUU'), ['R', 'R', 'U', 'U']);
    assertDeepEqual(cancelBacktracks(['R', 'U', 'D', 'L', 'R', 'U']), ['R', 'U']);
  });

  test('applyMoveSequence round-trips state serialization', () => {
    const solved = createSolvedBoard(4, 4);
    const { board, stmMoves } = applyMoveSequence(solved, 4, 4, 'R3 D2 L2 U R');
    assertEqual(stmMoves.length, 9);
    const serialized = serializeState(board);
    assertDeepEqual(parseState(serialized, 4, 4), board);
    assertEqual(parseState('1,2,3', 4, 4), null);
    assertEqual(parseState('1,1,2,0', 2, 2), null);

    const b3 = [4, 1, 3, 7, 2, 6, 5, 8, 0];
    assertEqual(formatScramble(b3, 3, 3), '4 1 3/7 2 6/5 8 0');
    assertDeepEqual(parseState(formatScramble(b3, 3, 3), 3, 3), b3);
    assertEqual(formatScramble([1, 2, 3, 4, 5, 0], 3, 2), '1 2 3/4 5 0');
    assertEqual(formatScramble(board, 4, 4), `${board.slice(0, 4).join(' ')}/${board.slice(4, 8).join(' ')}/${board.slice(8, 12).join(' ')}/${board.slice(12, 16).join(' ')}`);
    assertEqual(formatScramble(null, 4, 4), '');
    assertEqual(formatScramble([1, 2], 4, 4), '');

    assertEqual(formatTileNumber(10, 10), '10');
    assertEqual(formatTileNumber(10, 16), 'A');
    assertEqual(formatTileNumber(15, 16), 'F');
    assertEqual(formatTileNumber(8, 2), '1000');
    assertEqual(formatTileNumber(8, 8), '10');
    assertEqual(formatTileNumber(11, 12), 'B');
    assertEqual(formatTileNumber(35, 36), 'Z');
    assertEqual(formatTileNumber(15, 99), '15');
    assertEqual(formatTileNumber(0, 16), '');
  });
});

describe('Puzzle Engine — Drill Generators', () => {
  test('fringe, last2rows, and last3x3 drills preserve expected regions and solvability', () => {
    const rng = makeRng(2026);
    for (let i = 0; i < 30; i++) {
      const f = generateDrillBoard(4, 4, 'fringe', rng);
      assert(isSolvable(f, 4, 4), 'fringe must be solvable');
      assert(!isFringeSolved(f, 4, 4), 'fringe drill must not already have fringe solved');

      const l2 = generateDrillBoard(4, 4, 'last2rows', rng);
      assert(isSolvable(l2, 4, 4), 'last2rows must be solvable');
      assert(!isSolved(l2), 'last2rows must not be solved');
      for (let idx = 0; idx < 8; idx++) {
        assertEqual(l2[idx], idx + 1, 'top 2 rows must be solved in last2rows');
      }

      const l3 = generateDrillBoard(5, 5, 'last3x3', rng);
      assert(isSolvable(l3, 5, 5), 'last3x3 must be solvable');
      assert(!isSolved(l3), 'last3x3 must not be solved');
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          if (r < 2 || c < 2) {
            assertEqual(l3[r * 5 + c], r * 5 + c + 1, 'outer cells must be solved in last3x3');
          }
        }
      }
    }
  });
});

describe('Color Engine — SlidySim Standard Fringe Scheme', () => {
  test('4×4 uses exact 6 alternating row/column Rainbow (bright) colors', () => {
    const expectedIndices = [
      0, 0, 0, 0,
      1, 2, 2, 2,
      1, 3, 4, 4,
      1, 3, 5,
    ];
    const palette = getSlidyRainbowColors(6);
    assertEqual(palette.length, 6);
    assertEqual(palette[0].css, 'rgb(255, 93, 93)', 'row 0 red');
    assertEqual(palette[1].css, 'rgb(255, 240, 74)', 'col 0 yellow');
    assertEqual(palette[2].css, 'rgb(118, 255, 91)', 'row 1 green');
    assertEqual(palette[3].css, 'rgb(117, 255, 220)', 'col 1 cyan');
    assertEqual(palette[4].css, 'rgb(132, 173, 255)', 'row 2 blue');
    assertEqual(palette[5].css, 'rgb(201, 126, 255)', 'col 2 lavender-purple');

    for (let tile = 1; tile <= 15; tile++) {
      const r = Math.floor((tile - 1) / 4);
      const c = (tile - 1) % 4;
      const { index, total } = getSlidyFringeIndex(r, c, 4, 4);
      assertEqual(total, 6, '4x4 total fringe bands');
      assertEqual(index, expectedIndices[tile - 1], `tile ${tile} band index`);
      const style = getTileColorStyle(tile, 4, 4, 'fringe', null);
      assertEqual(style.bg, palette[expectedIndices[tile - 1]].css, `tile ${tile} color`);
      assertEqual(style.border, '#000000', `tile ${tile} border`);
      assertEqual(style.text, '#000000', `tile ${tile} text`);
    }
  });

  test('3×3, 5×5, and rectangular 5×4 / 4×5 match SlidySim fringe band structure', () => {
    assertEqual(getSlidyFringeIndex(0, 0, 3, 3).total, 4);
    assertEqual(getSlidyFringeIndex(1, 0, 3, 3).index, 1);
    assertEqual(getSlidyFringeIndex(1, 1, 3, 3).index, 2);
    assertEqual(getSlidyFringeIndex(2, 1, 3, 3).index, 3);
    assertDeepEqual(
      getSlidyRainbowColors(4).map((c) => c.css),
      [
        'rgb(255, 93, 93)',
        'rgb(255, 240, 74)',
        'rgb(118, 255, 91)',
        'rgb(160, 216, 255)',
      ],
      '3x3 crisp Red / Yellow / Green / Light Sky Blue fringe colors'
    );
    assertEqual(getTileColorStyle(1, 3, 3, 'fringe', null).bg, 'rgb(255, 93, 93)');
    assertEqual(getTileColorStyle(4, 3, 3, 'fringe', null).bg, 'rgb(255, 240, 74)');
    assertEqual(getTileColorStyle(5, 3, 3, 'fringe', null).bg, 'rgb(118, 255, 91)');
    assertEqual(getTileColorStyle(8, 3, 3, 'fringe', null).bg, 'rgb(160, 216, 255)');

    assertEqual(getSlidyFringeIndex(0, 0, 5, 5).total, 8);
    assertEqual(getSlidyFringeIndex(4, 3, 5, 5).index, 7);
    assertDeepEqual(
      getSlidyRainbowColors(8).map((c) => c.css),
      [
        'rgb(255, 93, 93)',
        'rgb(255, 198, 74)',
        'rgb(189, 255, 80)',
        'rgb(97, 255, 107)',
        'rgb(117, 255, 220)',
        'rgb(130, 200, 255)',
        'rgb(148, 132, 255)',
        'rgb(230, 121, 255)',
      ],
      '5x5 official SlidySim fringe colors'
    );

    // 5×4: col 0 is extra stripe (index 0); remaining 4×4 starts at index 1
    assertEqual(getSlidyFringeIndex(0, 0, 5, 4).total, 7);
    assertEqual(getSlidyFringeIndex(3, 0, 5, 4).index, 0);
    assertEqual(getSlidyFringeIndex(0, 1, 5, 4).index, 1);
    assertEqual(getSlidyFringeIndex(3, 3, 5, 4).index, 6);

    // 4×5: row 0 is extra stripe (index 0); remaining 4×4 starts at index 1
    assertEqual(getSlidyFringeIndex(0, 0, 4, 5).total, 7);
    assertEqual(getSlidyFringeIndex(0, 3, 4, 5).index, 0);
    assertEqual(getSlidyFringeIndex(1, 0, 4, 5).index, 1);
    assertEqual(getSlidyFringeIndex(4, 2, 4, 5).index, 6);
  });

  test('row-grids, col-grids, alternating, gradient, custom, and custom-grid layers work accurately', () => {
    // 8×8 Row Grids 8×4 -> top half index 0, bottom half index 1
    const rg = {
      type: 'row-grids',
      paletteMode: 'alternating',
      blockW: 8,
      blockH: 4,
      color1: '#e94949',
      color2: '#60a5fa',
    };
    assertEqual(resolveLayerColor(rg, 1, 8, 8).css, 'rgb(233, 73, 73)'); // row 0
    assertEqual(resolveLayerColor(rg, 32, 8, 8).css, 'rgb(233, 73, 73)'); // row 3
    assertEqual(resolveLayerColor(rg, 33, 8, 8).css, 'rgb(96, 165, 250)'); // row 4

    // 8×8 Col Grids 4×4 -> 4 quadrants ordered column-by-column
    const cg = {
      type: 'col-grids',
      paletteMode: 'custom',
      blockW: 4,
      blockH: 4,
      customColors: ['#ff0000', '#00ff00', '#0000ff', '#ffff00'],
    };
    assertEqual(resolveLayerColor(cg, 1, 8, 8).css, 'rgb(255, 0, 0)'); // (0,0) Q0
    assertEqual(resolveLayerColor(cg, 33, 8, 8).css, 'rgb(0, 255, 0)'); // (4,0) Q1
    assertEqual(resolveLayerColor(cg, 5, 8, 8).css, 'rgb(0, 0, 255)'); // (0,4) Q2
    assertEqual(resolveLayerColor(cg, 37, 8, 8).css, 'rgb(255, 255, 0)'); // (4,4) Q3

    // Gradient 2-band row grid
    const grad = {
      type: 'rows',
      paletteMode: 'gradient',
      blockW: 4,
      blockH: 2,
      color1: '#000000',
      color2: '#ffffff',
    };
    assertEqual(resolveLayerColor(grad, 1, 4, 4).css, 'rgb(0, 0, 0)');
    assertEqual(resolveLayerColor(grad, 15, 4, 4).css, 'rgb(255, 255, 255)');

    // Custom paint per-tile map
    const paint = {
      type: 'custom-grid',
      color1: '#64748b',
      tileColors: { 1: '#123456' },
    };
    assertEqual(resolveLayerColor(paint, 1, 4, 4).css, 'rgb(18, 52, 86)');
    assertEqual(resolveLayerColor(paint, 2, 4, 4).css, 'rgb(100, 116, 139)');
  });

  test('grids-auto template generates 3-layer 8×8 hierarchy with secondary lookahead bar', () => {
    const scheme = createSchemeTemplate('grids-auto', 8, 8);
    assertEqual(scheme.showNextLayerBar, true);
    assertEqual(scheme.layers.length, 3);
    assertEqual(scheme.layers[0].type, 'row-grids');
    assertEqual(scheme.layers[0].blockW, 8);
    assertEqual(scheme.layers[0].blockH, 4);
    assertEqual(scheme.layers[1].type, 'col-grids');
    assertEqual(scheme.layers[1].blockW, 4);
    assertEqual(scheme.layers[1].blockH, 4);
    assertEqual(scheme.layers[2].type, 'fringe');

    const l0 = getCustomSchemeTileStyle(scheme, 0, 1, 8, 8);
    assert(l0.secondaryBarColor !== null, 'layer 0 should show secondary bar from layer 1');
    assertEqual(l0.border, '#000000');
    assertEqual(l0.text, '#000000');

    const l2 = getCustomSchemeTileStyle(scheme, 2, 1, 8, 8);
    assertEqual(l2.secondaryBarColor, null, 'final layer has no next-layer bar without nextSchemeObj');

    // Single-layer saved scheme previews next saved scheme's first layer
    const schemeA = {
      id: 'a',
      name: 'Scheme A',
      showNextLayerBar: true,
      layers: [{ ...createLayerDefaults('row-grids', 8, 8), blockW: 8, blockH: 4, paletteMode: 'alternating', color1: '#e94949', color2: '#60a5fa' }],
    };
    const schemeB = {
      id: 'b',
      name: 'Scheme B',
      showNextLayerBar: true,
      layers: [{ ...createLayerDefaults('col-grids', 8, 8), blockW: 4, blockH: 4, paletteMode: 'alternating', color1: '#49e949', color2: '#e9e949' }],
    };
    const previewA = getCustomSchemeTileStyle(schemeA, 0, 1, 8, 8, schemeB);
    assertEqual(previewA.bg, 'rgb(233, 73, 73)', 'primary tile color from Scheme A');
    assertEqual(previewA.secondaryBarColor, 'rgb(73, 233, 73)', 'preview strip color from Scheme B layer 0');
    const previewATile33 = getCustomSchemeTileStyle(schemeA, 0, 33, 8, 8, schemeB);
    assertEqual(previewATile33.bg, 'rgb(96, 165, 250)', 'tile 33 primary color from Scheme A row half 1');
    assertEqual(previewATile33.secondaryBarColor, 'rgb(233, 233, 73)', 'tile 33 preview strip from Scheme B col block index 1');
    const previewATile5 = getCustomSchemeTileStyle(schemeA, 0, 5, 8, 8, schemeB);
    assertEqual(previewATile5.secondaryBarColor, 'rgb(73, 233, 73)', 'tile 5 preview strip from Scheme B col block index 2');
    // Per-layer preview strip override
    const perLayerScheme = createSchemeTemplate('grids-auto', 8, 8);
    perLayerScheme.layers[0].showNextLayerBar = false;
    perLayerScheme.layers[1].showNextLayerBar = true;
    assertEqual(getCustomSchemeTileStyle(perLayerScheme, 0, 1, 8, 8).secondaryBarColor, null, 'layer 0 strip disabled');
    assert(getCustomSchemeTileStyle(perLayerScheme, 1, 1, 8, 8).secondaryBarColor !== null, 'layer 1 strip enabled');

    // Legacy scheme without per-layer flag inherits scheme.showNextLayerBar
    const legacyScheme = {
      id: 'legacy',
      name: 'Legacy',
      showNextLayerBar: true,
      layers: [
        { type: 'row-grids', paletteMode: 'rainbow-bright', blockW: 8, blockH: 4 },
        { type: 'fringe', paletteMode: 'rainbow-bright', blockW: 8, blockH: 8 },
      ],
    };
    assert(getCustomSchemeTileStyle(legacyScheme, 0, 1, 8, 8).secondaryBarColor !== null, 'legacy inherits scheme flag');

    // validateCustomScheme preserves explicit per-layer booleans
    const validatedPerLayer = validateCustomScheme({
      name: 'Per Layer',
      showNextLayerBar: false,
      layers: [
        { ...createLayerDefaults('row-grids', 8, 8), showNextLayerBar: false },
        { ...createLayerDefaults('fringe', 8, 8), showNextLayerBar: true },
      ],
    });
    assertEqual(validatedPerLayer.layers[0].showNextLayerBar, false);
    assertEqual(validatedPerLayer.layers[1].showNextLayerBar, true);
    assertEqual(validatedPerLayer.showNextLayerBar, true);
  });

  test('validateCustomScheme accepts valid schemes and rejects malformed objects', () => {
    const valid = validateCustomScheme({
      name: 'My Grids',
      showNextLayerBar: true,
      layers: [
        { ...createLayerDefaults('row-grids', 8, 8), blockScheme: 'fringe' },
        createLayerDefaults('fringe', 8, 8),
      ],
    });
    assert(valid !== null, 'valid scheme should pass');
    assertEqual(valid.name, 'My Grids');
    assertEqual(valid.layers.length, 2);
    assertEqual(valid.layers[0].blockScheme, 'fringe');

    assertEqual(validateCustomScheme(null), null);
    assertEqual(validateCustomScheme({ name: '', layers: [] }), null);
    assertEqual(validateCustomScheme({ name: 'Bad', layers: [] }), null);
  });

  test('within-block schemes tile mini Fringe, Halves, and Checker inside grid blocks', () => {
    // 8×8 with 4×4 blocks using local SlidySim Fringe
    const bf = {
      type: 'row-grids',
      blockScheme: 'fringe',
      paletteMode: 'rainbow-bright',
      blockW: 4,
      blockH: 4,
    };
    const red = 'rgb(255, 93, 93)';
    const yellow = 'rgb(255, 240, 74)';
    const purple = 'rgb(201, 126, 255)';
    // Top-left corner of all 4 quadrants: tiles 1, 5, 33, 37 -> local (0,0) -> red
    assertEqual(resolveLayerColor(bf, 1, 8, 8).css, red);
    assertEqual(resolveLayerColor(bf, 5, 8, 8).css, red);
    assertEqual(resolveLayerColor(bf, 33, 8, 8).css, red);
    assertEqual(resolveLayerColor(bf, 37, 8, 8).css, red);
    // Local (1,0) of all 4 quadrants: tiles 9, 13, 41, 45 -> yellow
    assertEqual(resolveLayerColor(bf, 9, 8, 8).css, yellow);
    assertEqual(resolveLayerColor(bf, 13, 8, 8).css, yellow);
    assertEqual(resolveLayerColor(bf, 41, 8, 8).css, yellow);
    assertEqual(resolveLayerColor(bf, 45, 8, 8).css, yellow);
    // Local (3,2) of top-left (tile 27) and bottom-right (tile 63) -> purple
    assertEqual(resolveLayerColor(bf, 27, 8, 8).css, purple);
    assertEqual(resolveLayerColor(bf, 63, 8, 8).css, purple);

    // Edge block clamping on 7×7 with 4×4 blocks (right-edge block is 3×4 -> 5 fringe colors)
    assert(resolveLayerColor(bf, 5, 7, 7).css === red, 'edge block (0,0) is red');
    assert(Boolean(resolveLayerColor(bf, 49, 7, 7).css), 'edge block corner safe');

    // Within-block row-halves & col-halves & checker
    const rh = { type: 'row-grids', blockScheme: 'row-halves', paletteMode: 'alternating', blockW: 4, blockH: 4, color1: '#ff0000', color2: '#0000ff' };
    assertEqual(resolveLayerColor(rh, 1, 8, 8).css, 'rgb(255, 0, 0)'); // lr=0
    assertEqual(resolveLayerColor(rh, 17, 8, 8).css, 'rgb(0, 0, 255)'); // lr=2

    const ch = { type: 'col-grids', blockScheme: 'checker', paletteMode: 'alternating', blockW: 4, blockH: 4, color1: '#000000', color2: '#ffffff' };
    assertEqual(resolveLayerColor(ch, 1, 8, 8).css, 'rgb(0, 0, 0)'); // (0,0)
    assertEqual(resolveLayerColor(ch, 2, 8, 8).css, 'rgb(255, 255, 255)'); // (0,1)
    assertEqual(resolveLayerColor(ch, 10, 8, 8).css, 'rgb(0, 0, 0)'); // (1,1)

    // grids-subscheme starter template on 8×8
    const tpl = createSchemeTemplate('grids-subscheme', 8, 8);
    assertEqual(tpl.layers.length, 3);
    assertEqual(tpl.layers[0].blockScheme, 'solid');
    assertEqual(tpl.layers[1].blockScheme, 'solid');
    assertEqual(tpl.layers[2].blockScheme, 'fringe');
  });

  test('block shading masks inactive blocks in saved layer and runtime overrides', () => {
    const layer = {
      type: 'row-grids',
      blockScheme: 'fringe',
      paletteMode: 'rainbow-bright',
      blockW: 4,
      blockH: 4,
      shadedBlocks: [1, 3],
    };
    const grid = getLayerBlockGrid(layer, 8, 8);
    assertEqual(grid.blockCount, 4);
    assertEqual(grid.numBR, 2);
    assertEqual(grid.numBC, 2);

    assertEqual(getLayerBlockInfo(layer, 0, 0, 8, 8).blockIndex, 0); // B1
    assertEqual(getLayerBlockInfo(layer, 0, 4, 8, 8).blockIndex, 1); // B2
    assertEqual(getLayerBlockInfo(layer, 4, 0, 8, 8).blockIndex, 2); // B3
    assertEqual(getLayerBlockInfo(layer, 4, 4, 8, 8).blockIndex, 3); // B4

    const scheme = { id: 'sh', name: 'Shaded', showNextLayerBar: false, layers: [layer] };
    assertEqual(getCustomSchemeTileStyle(scheme, 0, 1, 8, 8).shaded, false, 'tile 1 in B1 unshaded');
    assertEqual(getCustomSchemeTileStyle(scheme, 0, 5, 8, 8).shaded, true, 'tile 5 in B2 shaded');
    assertEqual(getCustomSchemeTileStyle(scheme, 0, 37, 8, 8).shaded, true, 'tile 37 in B4 shaded');

    // Runtime override: focus B2 (shade 0, 2, 3)
    assertEqual(getCustomSchemeTileStyle(scheme, 0, 1, 8, 8, null, [0, 2, 3]).shaded, true);
    assertEqual(getCustomSchemeTileStyle(scheme, 0, 5, 8, 8, null, [0, 2, 3]).shaded, false);

    // validateCustomScheme sanitizes shadedBlocks
    const cleaned = validateCustomScheme({
      name: 'Mask',
      layers: [{ ...layer, shadedBlocks: [3, -1, 'bad', 1, 3] }],
    });
    assertDeepEqual(cleaned.layers[0].shadedBlocks, [1, 3]);

    // isTileShaded matches saved mask, runtime override, and null scheme
    assertEqual(isTileShaded(1, 8, 8, scheme, 0), false);
    assertEqual(isTileShaded(5, 8, 8, scheme, 0), true);
    assertEqual(isTileShaded(1, 8, 8, scheme, 0, [0, 2, 3]), true);
    assertEqual(isTileShaded(5, 8, 8, scheme, 0, [0, 2, 3]), false);
    assertEqual(isTileShaded(5, 8, 8, null, 0), false);

    // Block single-tile and multi-tile moves containing any shaded tile
    const s4 = {
      id: 'lock4',
      name: 'Lock 4',
      layers: [{ ...createLayerDefaults('row-grids', 4, 4), blockW: 4, blockH: 2, shadedBlocks: [1] }],
    };
    const b4 = [
      1, 2, 3, 4,
      5, 6, 7, 8,
      9, 10, 11, 0,
      13, 14, 15, 12,
    ];
    // 'D' moves tile 8 (unshaded, block 0) down into blank
    const unshadedSingle = applySingleMove(b4, 4, 4, 'D');
    assertEqual(isTileShaded(unshadedSingle.movedTile, 4, 4, s4, 0), false);
    // 'R' moves tile 11 (shaded, block 1) right into blank
    const shadedSingle = applySingleMove(b4, 4, 4, 'R');
    assertEqual(isTileShaded(shadedSingle.movedTile, 4, 4, s4, 0), true);
    // Multi-tile slide across row 2 moves shaded tiles [11, 10]
    const shadedMulti = applyCellSlide(b4, 4, 4, 9, true);
    assertEqual(shadedMulti.movedTiles.some((t) => isTileShaded(t, 4, 4, s4, 0)), true);
    // Multi-tile slide up column 3 moves only unshaded tiles [8, 4]
    const unshadedMulti = applyCellSlide(b4, 4, 4, 3, true);
    assertEqual(unshadedMulti.movedTiles.some((t) => isTileShaded(t, 4, 4, s4, 0)), false);
  });

  test('resolves all 14 tile font stacks, TILE_FONT_OPTIONS, and custom uploaded fonts', () => {
    const expectedIds = [
      'sans', 'mono', 'rounded', 'geometric', 'serif', 'slab', 'condensed',
      'grotesk', 'humanist', 'classic', 'modern', 'tech', 'handwriting', 'system',
    ];
    assertDeepEqual(Object.keys(TILE_FONT_STACKS), expectedIds, 'expected exact 14 built-in font stacks');
    assertEqual(TILE_FONT_OPTIONS.length, 14, 'expected 14 TILE_FONT_OPTIONS entries');
    assertDeepEqual(
      TILE_FONT_OPTIONS.map((o) => o.id),
      expectedIds,
      'TILE_FONT_OPTIONS order matches TILE_FONT_STACKS'
    );
    for (const opt of TILE_FONT_OPTIONS) {
      assert(typeof opt.label === 'string' && opt.label.trim().length > 0, `label for ${opt.id}`);
      const stack = getTileFontFamily(opt.id);
      assertEqual(stack, TILE_FONT_STACKS[opt.id], `font ${opt.id} resolves to stack`);
    }
    assertEqual(getTileFontFamily('unknown-font'), TILE_FONT_STACKS.sans);

    const customFonts = [
      { id: 'f1', name: 'Jet Custom', family: 'CustomFont_f1', dataUrl: 'data:font/woff2;base64,d09GMg==' },
      { id: 'f2', name: 'Quoted', family: 'My "Cool" Font', dataUrl: 'data:font/ttf;base64,AAEAAA==' },
    ];
    assertEqual(getTileFontFamily('custom:f1', customFonts), '"CustomFont_f1", sans-serif');
    assertEqual(getTileFontFamily('custom:f2', customFonts), '"My \\"Cool\\" Font", sans-serif');
    assertEqual(getTileFontFamily('custom:missing', customFonts), TILE_FONT_STACKS.sans);
    assertEqual(getTileFontFamily('custom:f1'), TILE_FONT_STACKS.sans);
  });

  test('resolveVisualSnapshotAtStep and describeVisualSnapshot track multi-step scheme, layer, and shading changes', () => {
    assertEqual(resolveVisualSnapshotAtStep(null, 0), null);
    assertEqual(resolveVisualSnapshotAtStep([], 0), null);
    assertEqual(describeVisualSnapshot(null), '');

    const grids8 = createSchemeTemplate('grids-auto', 8, 8);
    grids8.layers[1].shadedBlocks = [0]; // saved layer shading on L2

    const timeline = [
      { moveIndex: 0, scheme: 'fringe', customScheme: null, nextScheme: null, layerIndex: 0, shadedBlocks: null, shadeOpacity: 0.65 },
      { moveIndex: 5, scheme: `custom:${grids8.id}`, customScheme: grids8, nextScheme: null, layerIndex: 0, shadedBlocks: null, shadeOpacity: 0.65 },
      { moveIndex: 10, scheme: `custom:${grids8.id}`, customScheme: grids8, nextScheme: null, layerIndex: 1, shadedBlocks: [0, 3], shadeOpacity: 0.7 },
      { moveIndex: 15, scheme: `custom:${grids8.id}`, customScheme: grids8, nextScheme: null, layerIndex: 1, shadedBlocks: [], shadeOpacity: 0.7 },
      { moveIndex: 20, scheme: 'image', customScheme: null, nextScheme: null, layerIndex: 0, shadedBlocks: null, shadeOpacity: 0.65, customImageDataUrl: 'data:image/png;base64,AAAA' },
    ];

    assertEqual(resolveVisualSnapshotAtStep(timeline, 0), timeline[0]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 4), timeline[0]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 5), timeline[1]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 9), timeline[1]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 10), timeline[2]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 14), timeline[2]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 15), timeline[3]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 20), timeline[4]);
    assertEqual(resolveVisualSnapshotAtStep(timeline, 99), timeline[4]);

    // Tie-breaking at same moveIndex returns the last matching entry
    const tied = [
      { moveIndex: 3, scheme: 'fringe' },
      { moveIndex: 3, scheme: 'rows' },
    ];
    assertEqual(resolveVisualSnapshotAtStep(tied, 3), tied[1]);
    // All entries after stepIndex falls back to visualTimeline[0]
    assertEqual(resolveVisualSnapshotAtStep(tied, 0), tied[0]);

    // Descriptions
    assertEqual(describeVisualSnapshot(timeline[0]), 'Fringe (SlidySim)');
    assertEqual(describeVisualSnapshot(timeline[1]), 'Grids 8×8 · L1');
    assertEqual(describeVisualSnapshot(timeline[2]), 'Grids 8×8 · L2 · Shaded (2)');
    assertEqual(describeVisualSnapshot(timeline[3]), 'Grids 8×8 · L2');
    assertEqual(describeVisualSnapshot(timeline[4]), 'Custom Image');
    assertEqual(
      describeVisualSnapshot({ moveIndex: 12, scheme: `custom:${grids8.id}`, customScheme: grids8, layerIndex: 1, shadedBlocks: null }),
      'Grids 8×8 · L2 · Shaded (1)'
    );
    assertEqual(
      describeVisualSnapshot({ moveIndex: 0, scheme: 'rows', label: 'Opening Rows' }),
      'Opening Rows'
    );
    assertEqual(describeVisualSnapshot({ moveIndex: 0, scheme: 'monochrome' }), 'Monochrome');
    assertEqual(
      describeVisualSnapshot({
        moveIndex: 4,
        scheme: 'fringe',
        shadedBlocks: [1, 2, 3],
        shadingBlockLayer: { type: 'col-grids', blockW: 2, blockH: 2 },
      }),
      'Fringe (SlidySim) · Shaded (3)'
    );
    assertEqual(
      describeVisualSnapshot({
        moveIndex: 5,
        scheme: 'fringe',
        shadedBlocks: [],
        shadingBlockLayer: { type: 'col-grids', blockW: 2, blockH: 2 },
      }),
      'Fringe (SlidySim)'
    );
  });

  test('supports per-band custom colors across every layer and normalizes hex codes', () => {
    assertEqual(getLayerBandColors({ type: 'row-grids', blockW: 4, blockH: 2 }, 4, 4).total, 2);
    assertEqual(getLayerBandColors({ type: 'col-grids', blockW: 2, blockH: 2 }, 4, 4).total, 4);
    assertEqual(getLayerBandColors({ type: 'fringe' }, 4, 4).total, 6);
    assertEqual(getLayerBandColors({ type: 'row-grids', blockW: 4, blockH: 4, blockScheme: 'fringe' }, 8, 8).total, 6);

    const multiCustom = validateCustomScheme({
      name: 'All Custom',
      showNextLayerBar: true,
      layers: [
        { type: 'row-grids', blockW: 4, blockH: 2, paletteMode: 'custom', customColors: ['#f0a', '#222222'], showNextLayerBar: true },
        { type: 'col-grids', blockW: 2, blockH: 2, paletteMode: 'custom', customColors: ['#00ccff', '#111111', '#333333', '#444444'], showNextLayerBar: true },
        { type: 'fringe', paletteMode: 'custom', customColors: ['#ffaa00', '#555555', '#666666', '#777777', '#888888', '#999999'], showNextLayerBar: true },
      ],
    });
    assertEqual(multiCustom.layers[0].customColors[0], '#ff00aa');

    const l0 = getCustomSchemeTileStyle(multiCustom, 0, 1, 4, 4);
    assertEqual(l0.bg, 'rgb(255, 0, 170)');
    assertEqual(l0.secondaryBarColor, 'rgb(0, 204, 255)');

    const l1 = getCustomSchemeTileStyle(multiCustom, 1, 1, 4, 4);
    assertEqual(l1.bg, 'rgb(0, 204, 255)');
    assertEqual(l1.secondaryBarColor, 'rgb(255, 170, 0)');

    const l2 = getCustomSchemeTileStyle(multiCustom, 2, 1, 4, 4);
    assertEqual(l2.bg, 'rgb(255, 170, 0)');
  });

  test('grids auto-focus helpers classify layers, build masks, and locate previous block grids', () => {
    const solidCol = { type: 'col-grids', blockScheme: 'solid', blockW: 2, blockH: 2 };
    const innerRow = { type: 'row-grids', blockScheme: 'fringe', blockW: 2, blockH: 2 };
    const singleBlock = { type: 'row-grids', blockScheme: 'solid', blockW: 4, blockH: 4 };
    const fringeLayer = { type: 'fringe' };

    assertEqual(isInnerBlockLayer(innerRow), true);
    assertEqual(isInnerBlockLayer(solidCol), false);
    assertEqual(isInnerBlockLayer(fringeLayer), false);
    assertEqual(isInnerBlockLayer(null), false);

    assertEqual(isBlockGridLayer(solidCol, 4, 4), true);
    assertEqual(isBlockGridLayer(innerRow, 4, 4), true);
    assertEqual(isBlockGridLayer(singleBlock, 4, 4), false);
    assertEqual(isBlockGridLayer(fringeLayer, 4, 4), false);

    assertDeepEqual(buildExclusiveBlockShadeMask(4, 0), [1, 2, 3]);
    assertDeepEqual(buildExclusiveBlockShadeMask(4, 1), [0, 2, 3]);
    assertDeepEqual(buildExclusiveBlockShadeMask(4, 4), [1, 2, 3]);
    assertDeepEqual(buildExclusiveBlockShadeMask(4, -1), [0, 1, 2]);
    assertDeepEqual(buildExclusiveBlockShadeMask(1, 0), []);

    // Priority 1: lastBlockGridLayer wins when valid on (cols, rows)
    const lastRowHalf = { type: 'row-grids', blockW: 4, blockH: 2 };
    const schemeA = { id: 'sa', name: 'A', layers: [solidCol] };
    const schemeB = { id: 'sb', name: 'B', layers: [innerRow] };
    const p1 = findPreviousBlockGridLayer([schemeA, schemeB], 'sb', 0, 4, 4, lastRowHalf);
    assertEqual(p1.layer, lastRowHalf);
    assertEqual(p1.grid.blockCount, 2);

    // Invalid (1-block) lastBlockGridLayer is skipped -> Priority 3 searches earlier scheme
    const p3 = findPreviousBlockGridLayer([schemeA, schemeB], 'sb', 0, 4, 4, singleBlock);
    assertEqual(p3.layer, solidCol);
    assertEqual(p3.grid.blockCount, 4);

    // Priority 2: earlier layers in active scheme prefer solid over inner-block layer
    const multiScheme = { id: 'sm', name: 'M', layers: [solidCol, innerRow, fringeLayer] };
    const p2 = findPreviousBlockGridLayer([multiScheme], 'sm', 2, 4, 4, null);
    assertEqual(p2.layer, solidCol);

    // Priority 3 wrap-around when active scheme is index 0
    const pWrap = findPreviousBlockGridLayer([schemeB, schemeA], 'sb', 0, 4, 4, null);
    assertEqual(pWrap.layer, solidCol);

    // Priority 4: fall back to active layer itself when it has blocks
    const p4 = findPreviousBlockGridLayer([schemeB], 'sb', 0, 4, 4, null);
    assertEqual(p4.layer, innerRow);
    assertEqual(p4.grid.blockCount, 4);

    // Priority 5: null when no block grid exists
    const noBlocks = { id: 'nf', name: 'Fringe Only', layers: [fringeLayer] };
    assertEqual(findPreviousBlockGridLayer([noBlocks], 'nf', 0, 4, 4, null), null);
  });

  test('external shadingBlockLayer drives shading and tile locking on built-in and custom schemes', () => {
    // 4×4 Col Grids 2×2: Block 0 = top-left (1,2,5,6), Block 1 = bottom-left (9,10,13,14),
    // Block 2 = top-right (3,4,7,8), Block 3 = bottom-right (11,12,15)
    const colGrid2x2 = { type: 'col-grids', blockW: 2, blockH: 2 };
    const focusBlock0Mask = buildExclusiveBlockShadeMask(4, 0); // [1, 2, 3]

    // Built-in 'fringe' scheme shaded by external colGrid2x2
    assertEqual(getTileColorStyle(1, 4, 4, 'fringe', null, null, 0, null, focusBlock0Mask, colGrid2x2).shaded, false);
    assertEqual(getTileColorStyle(6, 4, 4, 'fringe', null, null, 0, null, focusBlock0Mask, colGrid2x2).shaded, false);
    assertEqual(getTileColorStyle(3, 4, 4, 'fringe', null, null, 0, null, focusBlock0Mask, colGrid2x2).shaded, true);
    assertEqual(getTileColorStyle(9, 4, 4, 'fringe', null, null, 0, null, focusBlock0Mask, colGrid2x2).shaded, true);

    // isTileShaded works even when customSchemeObj is null
    assertEqual(isTileShaded(1, 4, 4, null, 0, focusBlock0Mask, colGrid2x2), false);
    assertEqual(isTileShaded(9, 4, 4, null, 0, focusBlock0Mask, colGrid2x2), true);
    assertEqual(isTileShaded(3, 4, 4, null, 0, focusBlock0Mask, colGrid2x2), true);

    // Custom Row Grids 2×2 · Fringe shaded by Col Grids 2×2 focusing Block 1 (bottom-left: 9,10,13,14)
    const rowFringeScheme = {
      id: 'rf',
      name: 'Row Fringe',
      layers: [{ ...createLayerDefaults('row-grids', 4, 4), blockW: 2, blockH: 2, blockScheme: 'fringe' }],
    };
    const focusBlock1Mask = buildExclusiveBlockShadeMask(4, 1); // [0, 2, 3]
    // Under Col Grids, tile 9 is in Block 1 (unshaded) while tile 3 is in Block 2 (shaded)
    assertEqual(
      getTileColorStyle(9, 4, 4, 'custom:rf', null, rowFringeScheme, 0, null, focusBlock1Mask, colGrid2x2).shaded,
      false
    );
    assertEqual(
      getTileColorStyle(3, 4, 4, 'custom:rf', null, rowFringeScheme, 0, null, focusBlock1Mask, colGrid2x2).shaded,
      true
    );
    assertEqual(isTileShaded(9, 4, 4, rowFringeScheme, 0, focusBlock1Mask, colGrid2x2), false);
    assertEqual(isTileShaded(3, 4, 4, rowFringeScheme, 0, focusBlock1Mask, colGrid2x2), true);
  });

  test('isBlockSolved and findNextUnsolvedBlock keep focus on unsolved blocks until solved', () => {
    // 4×4 Col Grids 2×2:
    // Block 0: (0,0)(0,1)(1,0)(1,1) -> tiles 1, 2, 5, 6
    // Block 1: (2,0)(2,1)(3,0)(3,1) -> tiles 9, 10, 13, 14
    // Block 2: (0,2)(0,3)(1,2)(1,3) -> tiles 3, 4, 7, 8
    // Block 3: (2,2)(2,3)(3,2)(3,3) -> tiles 11, 12, 15, 0
    const colGrid2x2 = { type: 'col-grids', blockW: 2, blockH: 2 };

    // Unsolved Block 0 (tile 6 displaced) returns 0 repeatedly
    const b0Unsolved = [
      1, 2, 3, 4,
      5, 0, 6, 8,
      9, 10, 11, 7,
      13, 14, 15, 12,
    ];
    assertEqual(isBlockSolved(b0Unsolved, 4, 4, colGrid2x2, 0), false);
    assertEqual(findNextUnsolvedBlock(b0Unsolved, 4, 4, colGrid2x2), 0);
    assertEqual(findNextUnsolvedBlock(b0Unsolved, 4, 4, colGrid2x2), 0);

    // Block 0 solved (blank outside Block 0), Block 1 unsolved -> advances to 1
    const b0SolvedB1Unsolved = [
      1, 2, 3, 4,
      5, 6, 7, 8,
      10, 9, 11, 12,
      13, 14, 0, 15,
    ];
    assertEqual(isBlockSolved(b0SolvedB1Unsolved, 4, 4, colGrid2x2, 0), true);
    assertEqual(isBlockSolved(b0SolvedB1Unsolved, 4, 4, colGrid2x2, 1), false);
    assertEqual(findNextUnsolvedBlock(b0SolvedB1Unsolved, 4, 4, colGrid2x2), 1);

    // Blocks 0 & 1 solved, Block 2 unsolved -> returns 2
    const b01SolvedB2Unsolved = [
      1, 2, 4, 3,
      5, 6, 7, 8,
      9, 10, 11, 12,
      13, 14, 15, 0,
    ];
    assertEqual(isBlockSolved(b01SolvedB2Unsolved, 4, 4, colGrid2x2, 0), true);
    assertEqual(isBlockSolved(b01SolvedB2Unsolved, 4, 4, colGrid2x2, 1), true);
    assertEqual(isBlockSolved(b01SolvedB2Unsolved, 4, 4, colGrid2x2, 2), false);
    assertEqual(findNextUnsolvedBlock(b01SolvedB2Unsolved, 4, 4, colGrid2x2), 2);

    // Final block containing blank 0 at (3,3): solved only when tiles 11, 12, 15 AND blank 0 are in goal positions
    const b3Unsolved = [
      1, 2, 3, 4,
      5, 6, 7, 8,
      9, 10, 11, 12,
      13, 14, 0, 15,
    ];
    assertEqual(isBlockSolved(b3Unsolved, 4, 4, colGrid2x2, 3), false);
    assertEqual(findNextUnsolvedBlock(b3Unsolved, 4, 4, colGrid2x2), 3);

    // Fully solved board returns -1
    const solved4 = createSolvedBoard(4, 4);
    for (let b = 0; b < 4; b++) {
      assertEqual(isBlockSolved(solved4, 4, 4, colGrid2x2, b), true);
    }
    assertEqual(findNextUnsolvedBlock(solved4, 4, 4, colGrid2x2), -1);

    // Invalid inputs / non-block layer
    assertEqual(isBlockSolved(null, 4, 4, colGrid2x2, 0), false);
    assertEqual(isBlockSolved(solved4, 4, 4, colGrid2x2, 99), false);
    assertEqual(isBlockSolved(solved4, 4, 4, { type: 'fringe' }, 0), false);
    assertEqual(findNextUnsolvedBlock(solved4, 4, 4, { type: 'fringe' }), -1);
  });

  test('per-layer deactivation skips disabled layers and prevents disabling all layers', () => {
    const def = createLayerDefaults('row-grids', 4, 4);
    assertEqual(def.enabled, true, 'new layers default to enabled: true');

    // validateCustomScheme preserves individual enabled: false, defaults missing to true
    const partial = validateCustomScheme({
      name: 'Partial Active',
      showNextLayerBar: true,
      layers: [
        { type: 'row-grids', blockW: 4, blockH: 2, paletteMode: 'custom', customColors: ['#ff0000', '#0000ff'], showNextLayerBar: true },
        { type: 'col-grids', blockW: 2, blockH: 2, paletteMode: 'custom', customColors: ['#00ff00', '#00ff00', '#00ff00', '#00ff00'], enabled: false, showNextLayerBar: true },
        { type: 'mono', color1: '#ffff00', enabled: true, showNextLayerBar: true },
      ],
    });
    assertEqual(partial.layers[0].enabled, true);
    assertEqual(partial.layers[1].enabled, false);
    assertEqual(partial.layers[2].enabled, true);

    // validateCustomScheme forces layers[0].enabled = true if all layers are disabled
    const allOff = validateCustomScheme({
      name: 'All Off Guard',
      layers: [
        { type: 'row-grids', blockW: 4, blockH: 2, enabled: false },
        { type: 'fringe', enabled: false },
      ],
    });
    assertEqual(allOff.layers[0].enabled, true, 'at least one layer must remain active');
    assertEqual(allOff.layers[1].enabled, false);

    // getEnabledLayerIndices & resolveActiveLayerIndex skip disabled middle layer
    assertDeepEqual(getEnabledLayerIndices(partial), [0, 2]);
    assertEqual(resolveActiveLayerIndex(partial, 0), 0);
    assertEqual(resolveActiveLayerIndex(partial, 1), 0, 'disabled layerIndex falls back to first enabled');
    assertEqual(resolveActiveLayerIndex(partial, 2), 2);

    // When layer 0 is disabled, resolveActiveLayerIndex(scheme, 0) resolves to layer 1
    const firstOff = {
      id: 'fo',
      name: 'First Off',
      showNextLayerBar: true,
      layers: [
        { ...createLayerDefaults('mono', 4, 4), color1: '#111111', enabled: false },
        { ...createLayerDefaults('mono', 4, 4), color1: '#22cc44', enabled: true },
      ],
    };
    assertDeepEqual(getEnabledLayerIndices(firstOff), [1]);
    assertEqual(resolveActiveLayerIndex(firstOff, 0), 1);

    // getCustomSchemeTileStyle skips deactivated middle layer for both active layer and next-layer strip
    const styleL0 = getCustomSchemeTileStyle(partial, 0, 1, 4, 4);
    assertEqual(styleL0.bg, 'rgb(255, 0, 0)', 'L0 primary color');
    assertEqual(styleL0.secondaryBarColor, 'rgb(255, 255, 0)', 'L0 preview strip skips disabled L1 to preview L2');

    // Requesting disabled layer 1 falls back to layer 0
    const styleDisabled = getCustomSchemeTileStyle(partial, 1, 1, 4, 4);
    assertEqual(styleDisabled.bg, 'rgb(255, 0, 0)', 'disabled layer 1 falls back to enabled layer 0');

    // Next saved scheme preview skips disabled layer 0 of nextSchemeObj
    const styleL2 = getCustomSchemeTileStyle(partial, 2, 1, 4, 4, firstOff);
    assertEqual(styleL2.bg, 'rgb(255, 255, 0)', 'L2 primary color');
    assertEqual(styleL2.secondaryBarColor, 'rgb(34, 204, 68)', 'previews first enabled layer of nextSchemeObj');

    // findPreviousBlockGridLayer ignores disabled block-grid layers
    const prev = findPreviousBlockGridLayer([partial], partial.id, 2, 4, 4, null);
    assertEqual(prev.layer, partial.layers[0], 'skips disabled L1 col-grids and picks enabled L0 row-grids');

    // describeVisualSnapshot reflects active position among enabled layers
    assertEqual(
      describeVisualSnapshot({ moveIndex: 0, scheme: `custom:${partial.id}`, customScheme: partial, layerIndex: 0 }),
      'Partial Active · L1'
    );
    assertEqual(
      describeVisualSnapshot({ moveIndex: 3, scheme: `custom:${partial.id}`, customScheme: partial, layerIndex: 2 }),
      'Partial Active · L2'
    );
    assertEqual(
      describeVisualSnapshot({ moveIndex: 0, scheme: 'custom:fo', customScheme: firstOff, layerIndex: 0 }),
      'First Off'
    );
  });

  test('findParentBlockGridLayer resolves multi-layer grids hierarchies, deactivated layers, and cross-scheme transitions', () => {
    // 3-layer 8×8 Grids (Auto): L1 Row Grids 8×4 (2 blocks), L2 Col Grids 4×4 (4 blocks), L3 Fringe
    const gridsAuto = createSchemeTemplate('grids-auto', 8, 8);
    const l1 = gridsAuto.layers[0];
    const l2 = gridsAuto.layers[1];

    // L1 is outermost grid -> null even when returning from L2
    assertEqual(findParentBlockGridLayer([gridsAuto], gridsAuto.id, 0, 8, 8, null), null);
    assertEqual(findParentBlockGridLayer([gridsAuto], gridsAuto.id, 0, 8, 8, l2), null);

    // L2 resolves L1 (2 blocks) even when lastBlockGridLayer is L2 (after returning from L3)
    const pL2 = findParentBlockGridLayer([gridsAuto], gridsAuto.id, 1, 8, 8, l2);
    assertEqual(pL2.layer, l1);
    assertEqual(pL2.grid.blockCount, 2);

    // L3 (Fringe) resolves L2 (4 blocks)
    const pL3 = findParentBlockGridLayer([gridsAuto], gridsAuto.id, 2, 8, 8, l2);
    assertEqual(pL3.layer, l2);
    assertEqual(pL3.grid.blockCount, 4);

    // With L2 deactivated (enabled: false), L3 skips L2 and resolves L1 (2 blocks)
    const gridsDeact = {
      ...gridsAuto,
      layers: [l1, { ...l2, enabled: false }, gridsAuto.layers[2]],
    };
    const pL3Skip = findParentBlockGridLayer([gridsDeact], gridsDeact.id, 2, 8, 8, l2);
    assertEqual(pL3Skip.layer, l1);
    assertEqual(pL3Skip.grid.blockCount, 2);

    // 4-layer 8×8 hierarchy: L1 (8×4) -> L2 (4×4) -> L3 (4×2) -> L4 (4×2 · Fringe)
    const fourLayer = {
      id: 'four-8x8',
      name: '4-Layer 8×8',
      layers: [
        { ...createLayerDefaults('row-grids', 8, 8), blockW: 8, blockH: 4, blockScheme: 'solid' },
        { ...createLayerDefaults('col-grids', 8, 8), blockW: 4, blockH: 4, blockScheme: 'solid' },
        { ...createLayerDefaults('row-grids', 8, 8), blockW: 4, blockH: 2, blockScheme: 'solid' },
        { ...createLayerDefaults('row-grids', 8, 8), blockW: 4, blockH: 2, blockScheme: 'fringe' },
      ],
    };
    assertEqual(findParentBlockGridLayer([fourLayer], fourLayer.id, 0, 8, 8, null), null);
    assertEqual(findParentBlockGridLayer([fourLayer], fourLayer.id, 1, 8, 8, null).layer, fourLayer.layers[0]);
    assertEqual(findParentBlockGridLayer([fourLayer], fourLayer.id, 2, 8, 8, null).layer, fourLayer.layers[1]);
    assertEqual(findParentBlockGridLayer([fourLayer], fourLayer.id, 3, 8, 8, null).layer, fourLayer.layers[2]);

    // Separate saved schemes: Scheme A (8×4, 2 blocks) -> Scheme B (4×4, 4 blocks) resolves A; returning B -> A returns null
    const schemeA = {
      id: 'sep-a',
      name: 'Coarse 8×4',
      layers: [{ ...createLayerDefaults('row-grids', 8, 8), blockW: 8, blockH: 4, blockScheme: 'solid' }],
    };
    const schemeB = {
      id: 'sep-b',
      name: 'Fine 4×4',
      layers: [{ ...createLayerDefaults('col-grids', 8, 8), blockW: 4, blockH: 4, blockScheme: 'solid' }],
    };
    const crossForward = findParentBlockGridLayer([schemeA, schemeB], schemeB.id, 0, 8, 8, schemeA.layers[0]);
    assertEqual(crossForward.layer, schemeA.layers[0]);
    assertEqual(crossForward.grid.blockCount, 2);
    assertEqual(findParentBlockGridLayer([schemeA, schemeB], schemeA.id, 0, 8, 8, schemeB.layers[0]), null);

    // Orthogonal 2-layer scheme: L1 Row Grids 8×4 (2 blocks), L2 Col Grids 4×8 (2 blocks)
    const ortho = {
      id: 'ortho-8x8',
      name: 'Ortho 8×8',
      layers: [
        { ...createLayerDefaults('row-grids', 8, 8), blockW: 8, blockH: 4, blockScheme: 'solid' },
        { ...createLayerDefaults('col-grids', 8, 8), blockW: 4, blockH: 8, blockScheme: 'solid' },
      ],
    };
    assertEqual(findParentBlockGridLayer([ortho], ortho.id, 1, 8, 8, null).layer, ortho.layers[0]);
    assertEqual(findParentBlockGridLayer([ortho], ortho.id, 0, 8, 8, ortho.layers[1]), null);

    // Standalone Fringe (no earlier block-grid layer) returns null in Auto mode
    const standaloneFringe = {
      id: 'fringe-only',
      name: 'Fringe Only',
      layers: [createLayerDefaults('fringe', 8, 8)],
    };
    assertEqual(findParentBlockGridLayer([schemeA, standaloneFringe], standaloneFringe.id, 0, 8, 8, schemeA.layers[0]), null);
  });
});
