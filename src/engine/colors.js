/**
 * Sliding puzzle color scheme generator matching SlidySim's standard
 * alternating Row/Column Fringe scheme with the Rainbow (bright) HSL palette
 * (S = 0.78, L = 0.60, evenly spaced around 360 degrees), plus full support
 * for custom multi-layer schemes (Grids hierarchies, secondary lookahead bars,
 * alternating/gradient/custom palettes, and per-tile painting).
 *
 * Reference: slidysim/slidysim.github.io/modules/fringeColors.js
 */

import { getGoalCoord } from './puzzle.js';

export const LAYER_TYPES = [
  'row-grids',
  'col-grids',
  'fringe',
  'fringe-layers',
  'rows',
  'columns',
  'diagonal',
  'mono',
  'custom-grid',
];

export const PALETTE_MODES = [
  'rainbow-bright',
  'rainbow',
  'alternating',
  'gradient',
  'custom',
];

export const BLOCK_SCHEMES = [
  'solid',
  'fringe',
  'fringe-layers',
  'rows',
  'columns',
  'diagonal',
  'row-halves',
  'col-halves',
  'checker',
];

export const SLIDY_SWATCHES = [
  '#e94949', // Red
  '#e9e949', // Yellow
  '#49e949', // Green
  '#49e9e9', // Cyan
  '#4949e9', // Blue
  '#e949e9', // Magenta
  '#f59e0b', // Amber
  '#cbd5e1', // Light Gray
];

export const TILE_FONT_STACKS = {
  sans: '"Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  rounded: '"SF Pro Rounded", "Arial Rounded MT Bold", "Nunito", ui-rounded, "Segoe UI", sans-serif',
  geometric: '"Avenir Next", "Futura", "Century Gothic", "Trebuchet MS", sans-serif',
  serif: 'Georgia, "Times New Roman", "Palatino Linotype", serif',
  slab: '"Rockwell", "Courier New", "American Typewriter", serif',
  condensed: '"DIN Condensed", "Arial Narrow", "Impact", "Helvetica Neue", sans-serif',
};

/**
 * Resolve a tile font key to a CSS font-family stack.
 */
export function getTileFontFamily(fontKey) {
  return TILE_FONT_STACKS[fontKey] || TILE_FONT_STACKS.sans;
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Convert HSL (h, s, l in [0, 1]) to RGB components and CSS string.
 */
export function hslToRgb(h, s, l) {
  let r;
  let g;
  let b;
  if (s === 0) {
    r = l;
    g = l;
    b = l;
  } else {
    const hue2rgb = (p, q, t) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const ri = Math.round(r * 255);
  const gi = Math.round(g * 255);
  const bi = Math.round(b * 255);
  return { r: ri, g: gi, b: bi, css: `rgb(${ri}, ${gi}, ${bi})` };
}

/**
 * Parse a #RGB or #RRGGBB hex string into { r, g, b, css }.
 * Falls back to neutral slate if invalid.
 */
export function hexToRgb(hex, fallback = '#64748b') {
  const s = typeof hex === 'string' && HEX_RE.test(hex.trim()) ? hex.trim() : fallback;
  let clean = s.slice(1);
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

/**
 * Format an RGB object as a lowercase #rrggbb hex string.
 */
export function rgbToHex({ r, g, b }) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (v) => clamp(v).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Linearly interpolate between two RGB color objects (t in [0, 1]).
 */
export function interpolateRgb(c1, c2, t) {
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(c1.r + (c2.r - c1.r) * k);
  const g = Math.round(c1.g + (c2.g - c1.g) * k);
  const b = Math.round(c1.b + (c2.b - c1.b) * k);
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

/**
 * Generate `numColors` evenly spaced Rainbow colors matching SlidySim.
 */
export function getSlidyRainbowColors(numColors, s = 0.78, l = 0.60) {
  if (numColors < 1) return [];
  const colors = [];
  const step = 360 / numColors;
  for (let i = 0; i < numColors; i++) {
    const hue = i * step;
    colors.push(hslToRgb(hue / 360, s, l));
  }
  return colors;
}

/**
 * Compute SlidySim standard Fringe band index and total band count for a goal cell (gr, gc).
 * For square N×N grids: total = 2N - 2, alternating Row 0, Col 0, Row 1, Col 1, ...
 * For rectangular W×H grids: leading extra columns (if W > H) or extra rows (if H > W)
 * receive indices 0 .. extraSize - 1, and the trailing square subgrid receives the rest.
 */
export function getSlidyFringeIndex(gr, gc, cols, rows) {
  const squareSize = Math.min(cols, rows);
  const extraSize = Math.max(cols, rows) - squareSize;
  const total = Math.max(1, extraSize + squareSize * 2 - 2);

  let index;
  if (cols > rows) {
    if (gc < extraSize) {
      index = gc;
    } else {
      const sr = gr;
      const sc = gc - extraSize;
      index = extraSize + (sr <= sc ? 2 * sr : 2 * sc + 1);
    }
  } else if (rows > cols) {
    if (gr < extraSize) {
      index = gr;
    } else {
      const sr = gr - extraSize;
      const sc = gc;
      index = extraSize + (sr <= sc ? 2 * sr : 2 * sc + 1);
    }
  } else {
    index = gr <= gc ? 2 * gr : 2 * gc + 1;
  }

  return { index: Math.min(index, total - 1), total };
}

/**
 * Compute local group index and total groups inside a single grid block.
 */
function getLocalBlockBandIndex(blockScheme, lr, lc, actualBw, actualBh) {
  switch (blockScheme) {
    case 'fringe':
      return getSlidyFringeIndex(lr, lc, actualBw, actualBh);
    case 'fringe-layers':
      return { index: Math.min(lr, lc), total: Math.max(1, Math.min(actualBw, actualBh)) };
    case 'rows':
      return { index: lr, total: Math.max(1, actualBh) };
    case 'columns':
      return { index: lc, total: Math.max(1, actualBw) };
    case 'diagonal':
      return { index: lr + lc, total: Math.max(1, actualBw + actualBh - 1) };
    case 'row-halves':
      return {
        index: lr < Math.ceil(actualBh / 2) ? 0 : 1,
        total: actualBh > 1 ? 2 : 1,
      };
    case 'col-halves':
      return {
        index: lc < Math.ceil(actualBw / 2) ? 0 : 1,
        total: actualBw > 1 ? 2 : 1,
      };
    case 'checker':
      return { index: (lr + lc) % 2, total: 2 };
    default:
      return { index: 0, total: 1 };
  }
}

/**
 * Compute group index and total groups for a layer type on a cols × rows grid.
 */
function getLayerBandIndex(layer, gr, gc, cols, rows) {
  const bw = Math.max(1, Math.min(10, parseInt(layer.blockW, 10) || cols));
  const bh = Math.max(1, Math.min(10, parseInt(layer.blockH, 10) || rows));

  switch (layer.type) {
    case 'row-grids':
    case 'col-grids': {
      const numBC = Math.ceil(cols / bw);
      const numBR = Math.ceil(rows / bh);
      const br = Math.floor(gr / bh);
      const bc = Math.floor(gc / bw);
      const bs = layer.blockScheme || 'solid';
      if (bs !== 'solid') {
        const lr = gr - br * bh;
        const lc = gc - bc * bw;
        const actualBw = Math.min(bw, cols - bc * bw);
        const actualBh = Math.min(bh, rows - br * bh);
        return getLocalBlockBandIndex(bs, lr, lc, actualBw, actualBh);
      }
      if (layer.type === 'row-grids') {
        return { index: br * numBC + bc, total: Math.max(1, numBR * numBC) };
      }
      return { index: bc * numBR + br, total: Math.max(1, numBR * numBC) };
    }
    case 'rows': {
      const total = Math.max(1, Math.ceil(rows / bh));
      return { index: Math.floor(gr / bh), total };
    }
    case 'columns': {
      const total = Math.max(1, Math.ceil(cols / bw));
      return { index: Math.floor(gc / bw), total };
    }
    case 'diagonal': {
      const total = Math.max(1, cols + rows - 1);
      return { index: gr + gc, total };
    }
    case 'fringe-layers': {
      const total = Math.max(1, Math.min(cols, rows));
      return { index: Math.min(gr, gc), total };
    }
    case 'fringe':
    default:
      return getSlidyFringeIndex(gr, gc, cols, rows);
  }
}

/**
 * Resolve a single layer's RGB color for a given non-zero tile value.
 */
export function resolveLayerColor(layer, tileVal, cols, rows) {
  if (!layer) return hexToRgb('#64748b');

  if (layer.type === 'mono') {
    return hexToRgb(layer.color1 || '#e94949');
  }

  if (layer.type === 'custom-grid') {
    const map = layer.tileColors;
    const hex = map && typeof map === 'object' ? map[String(tileVal)] : null;
    return hexToRgb(hex || layer.color1 || '#64748b');
  }

  const { r: gr, c: gc } = getGoalCoord(tileVal, cols);
  const { index, total } = getLayerBandIndex(layer, gr, gc, cols, rows);
  const mode = layer.paletteMode || 'rainbow-bright';

  if (mode === 'alternating') {
    const c1 = hexToRgb(layer.color1 || '#e94949');
    const c2 = hexToRgb(layer.color2 || '#60a5fa');
    return index % 2 === 0 ? c1 : c2;
  }

  if (mode === 'gradient') {
    const c1 = hexToRgb(layer.color1 || '#e94949');
    const c2 = hexToRgb(layer.color2 || '#4949e9');
    const t = total > 1 ? index / (total - 1) : 0;
    return interpolateRgb(c1, c2, t);
  }

  if (mode === 'custom') {
    const list = Array.isArray(layer.customColors) && layer.customColors.length > 0
      ? layer.customColors
      : SLIDY_SWATCHES;
    return hexToRgb(list[index % list.length]);
  }

  if (mode === 'rainbow') {
    const palette = getSlidyRainbowColors(total, 0.85, 0.50);
    return palette[index % palette.length];
  }

  // Default: 'rainbow-bright'
  const palette = getSlidyRainbowColors(total, 0.78, 0.60);
  return palette[index % palette.length];
}

/**
 * Return the band count and current resolved #rrggbb hex color array for a layer.
 */
export function getLayerBandColors(layer, cols, rows) {
  if (!layer) return { total: 0, colors: [] };
  if (layer.type === 'mono') {
    return { total: 1, colors: [rgbToHex(hexToRgb(layer.color1 || '#e94949'))] };
  }
  if (layer.type === 'custom-grid') {
    return { total: 0, colors: [] };
  }
  const { total } = getLayerBandIndex(layer, 0, 0, cols, rows);
  const mode = layer.paletteMode || 'rainbow-bright';
  const colors = [];
  for (let i = 0; i < total; i++) {
    let rgb;
    if (mode === 'alternating') {
      const c1 = hexToRgb(layer.color1 || '#e94949');
      const c2 = hexToRgb(layer.color2 || '#60a5fa');
      rgb = i % 2 === 0 ? c1 : c2;
    } else if (mode === 'gradient') {
      const c1 = hexToRgb(layer.color1 || '#e94949');
      const c2 = hexToRgb(layer.color2 || '#4949e9');
      rgb = interpolateRgb(c1, c2, total > 1 ? i / (total - 1) : 0);
    } else if (mode === 'custom') {
      const list = Array.isArray(layer.customColors) && layer.customColors.length > 0
        ? layer.customColors
        : SLIDY_SWATCHES;
      rgb = hexToRgb(list[i % list.length]);
    } else if (mode === 'rainbow') {
      const palette = getSlidyRainbowColors(total, 0.85, 0.50);
      rgb = palette[i % palette.length];
    } else {
      const palette = getSlidyRainbowColors(total, 0.78, 0.60);
      rgb = palette[i % palette.length];
    }
    colors.push(rgbToHex(rgb));
  }
  return { total, colors };
}

/**
 * Return block geometry for a tile's goal coordinate (gr, gc) on a block/band layer.
 * Returns null for non-block layer types (fringe, diagonal, mono, custom-grid).
 */
export function getLayerBlockInfo(layer, gr, gc, cols, rows) {
  if (!layer) return null;
  const bw = Math.max(1, Math.min(10, parseInt(layer.blockW, 10) || cols));
  const bh = Math.max(1, Math.min(10, parseInt(layer.blockH, 10) || rows));

  if (layer.type === 'row-grids' || layer.type === 'col-grids') {
    const numBC = Math.ceil(cols / bw);
    const numBR = Math.ceil(rows / bh);
    const br = Math.floor(gr / bh);
    const bc = Math.floor(gc / bw);
    const blockIndex = layer.type === 'row-grids' ? br * numBC + bc : bc * numBR + br;
    return {
      blockIndex,
      blockCount: Math.max(1, numBR * numBC),
      numBR,
      numBC,
      br,
      bc,
    };
  }
  if (layer.type === 'rows') {
    const numBR = Math.max(1, Math.ceil(rows / bh));
    const br = Math.floor(gr / bh);
    return { blockIndex: br, blockCount: numBR, numBR, numBC: 1, br, bc: 0 };
  }
  if (layer.type === 'columns') {
    const numBC = Math.max(1, Math.ceil(cols / bw));
    const bc = Math.floor(gc / bw);
    return { blockIndex: bc, blockCount: numBC, numBR: 1, numBC, br: 0, bc };
  }
  return null;
}

/**
 * Return overall block grid dimensions for a layer, or null if not shadeable
 * (or only 1 block total).
 */
export function getLayerBlockGrid(layer, cols, rows) {
  const info = getLayerBlockInfo(layer, 0, 0, cols, rows);
  if (!info || info.blockCount <= 1) return null;
  return {
    blockCount: info.blockCount,
    numBR: info.numBR,
    numBC: info.numBC,
  };
}

/**
 * Return true iff `tileVal` is shaded under the given custom scheme, layer index,
 * and optional runtime shaded-block override.
 */
export function isTileShaded(
  tileVal,
  cols,
  rows,
  customSchemeObj,
  layerIndex = 0,
  runtimeShadedBlocks = null
) {
  if (
    !tileVal ||
    !customSchemeObj ||
    !Array.isArray(customSchemeObj.layers) ||
    customSchemeObj.layers.length === 0
  ) {
    return false;
  }
  const clamped = Math.max(0, Math.min(customSchemeObj.layers.length - 1, layerIndex || 0));
  const activeLayer = customSchemeObj.layers[clamped];
  const activeShaded = Array.isArray(runtimeShadedBlocks)
    ? runtimeShadedBlocks
    : Array.isArray(activeLayer.shadedBlocks)
      ? activeLayer.shadedBlocks
      : [];
  if (activeShaded.length === 0) return false;
  const { r: gr, c: gc } = getGoalCoord(tileVal, cols);
  const blockInfo = getLayerBlockInfo(activeLayer, gr, gc, cols, rows);
  return Boolean(blockInfo && activeShaded.includes(blockInfo.blockIndex));
}

/**
 * Compute tile styling properties for a custom multi-layer color scheme.
 * When `showNextLayerBar` is enabled:
 * - If a subsequent layer exists inside `schemeObj`, previews that next layer.
 * - Otherwise, if `nextSchemeObj` is provided, previews `nextSchemeObj.layers[0]`
 *   (showing the small color strip of the next saved color scheme).
 */
export function getCustomSchemeTileStyle(
  schemeObj,
  layerIndex,
  tileVal,
  cols,
  rows,
  nextSchemeObj = null,
  runtimeShadedBlocks = null
) {
  const layers = schemeObj && Array.isArray(schemeObj.layers) && schemeObj.layers.length > 0
    ? schemeObj.layers
    : [createLayerDefaults('fringe', cols, rows)];

  const clamped = Math.max(0, Math.min(layers.length - 1, layerIndex || 0));
  const activeLayer = layers[clamped];
  const rgb = resolveLayerColor(activeLayer, tileVal, cols, rows);

  let secondaryBarColor = null;
  const showPreviewBar =
    typeof activeLayer.showNextLayerBar === 'boolean'
      ? activeLayer.showNextLayerBar
      : Boolean(schemeObj && schemeObj.showNextLayerBar);
  if (showPreviewBar) {
    if (clamped + 1 < layers.length) {
      const nextRgb = resolveLayerColor(layers[clamped + 1], tileVal, cols, rows);
      secondaryBarColor = nextRgb.css;
    } else if (nextSchemeObj && Array.isArray(nextSchemeObj.layers) && nextSchemeObj.layers.length > 0) {
      const nextRgb = resolveLayerColor(nextSchemeObj.layers[0], tileVal, cols, rows);
      secondaryBarColor = nextRgb.css;
    }
  }

  const { r: gr, c: gc } = getGoalCoord(tileVal, cols);
  const blockInfo = getLayerBlockInfo(activeLayer, gr, gc, cols, rows);
  const activeShaded = Array.isArray(runtimeShadedBlocks)
    ? runtimeShadedBlocks
    : Array.isArray(activeLayer.shadedBlocks)
      ? activeLayer.shadedBlocks
      : [];
  const shaded = Boolean(blockInfo && activeShaded.includes(blockInfo.blockIndex));

  return {
    isImage: false,
    bg: rgb.css,
    border: '#000000',
    text: '#000000',
    secondaryBarColor,
    shaded,
    bgImage: '',
    bgSize: '',
    bgPos: '',
  };
}

/**
 * Compute tile styling properties for either a built-in scheme or a custom multi-layer scheme.
 */
export function getTileColorStyle(
  tileVal,
  cols,
  rows,
  scheme,
  customImageDataUrl,
  customSchemeObj = null,
  layerIndex = 0,
  nextSchemeObj = null,
  runtimeShadedBlocks = null
) {
  if (customSchemeObj && typeof scheme === 'string' && scheme.startsWith('custom:')) {
    return getCustomSchemeTileStyle(
      customSchemeObj,
      layerIndex,
      tileVal,
      cols,
      rows,
      nextSchemeObj,
      runtimeShadedBlocks
    );
  }

  const { r: gr, c: gc } = getGoalCoord(tileVal, cols);
  if (scheme === 'image' && customImageDataUrl) {
    const posX = cols > 1 ? (gc / (cols - 1)) * 100 : 0;
    const posY = rows > 1 ? (gr / (rows - 1)) * 100 : 0;
    return {
      isImage: true,
      bg: '#1e293b',
      border: 'rgba(255, 255, 255, 0.25)',
      text: '#ffffff',
      secondaryBarColor: null,
      shaded: false,
      bgImage: `url("${customImageDataUrl}")`,
      bgSize: `${cols * 100}% ${rows * 100}%`,
      bgPos: `${posX}% ${posY}%`,
    };
  }

  if (scheme === 'monochrome') {
    return {
      isImage: false,
      bg: 'var(--tile-mono-bg)',
      border: 'var(--tile-mono-border)',
      text: 'var(--text)',
      secondaryBarColor: null,
      shaded: false,
      bgImage: '',
      bgSize: '',
      bgPos: '',
    };
  }

  let rgb;
  if (scheme === 'rows') {
    const palette = getSlidyRainbowColors(rows, 0.78, 0.60);
    rgb = palette[gr % palette.length];
  } else if (scheme === 'columns') {
    const palette = getSlidyRainbowColors(cols, 0.78, 0.60);
    rgb = palette[gc % palette.length];
  } else if (scheme === 'diagonal') {
    const denom = Math.max(1, cols + rows - 2);
    const hue = ((gr + gc) / denom) * 300;
    rgb = hslToRgb(hue / 360, 0.78, 0.60);
  } else if (scheme === 'fringe-layers') {
    const layers = Math.max(1, Math.min(cols, rows));
    const palette = getSlidyRainbowColors(layers, 0.78, 0.60);
    rgb = palette[Math.min(gr, gc) % palette.length];
  } else {
    // Default: 'fringe' — exact SlidySim standard alternating Row/Column Fringe
    const { index, total } = getSlidyFringeIndex(gr, gc, cols, rows);
    const palette = getSlidyRainbowColors(total, 0.78, 0.60);
    rgb = palette[index];
  }

  return {
    isImage: false,
    bg: rgb.css,
    border: '#000000',
    text: '#000000',
    secondaryBarColor: null,
    shaded: false,
    bgImage: '',
    bgSize: '',
    bgPos: '',
  };
}

/**
 * Create a default layer object for the given structure type and current puzzle size.
 */
export function createLayerDefaults(type = 'row-grids', cols = 4, rows = 4) {
  const halfH = Math.max(1, Math.ceil(rows / 2));
  const halfW = Math.max(1, Math.ceil(cols / 2));
  const base = {
    type,
    paletteMode: 'rainbow-bright',
    blockScheme: 'solid',
    blockW: type === 'col-grids' || type === 'columns' ? halfW : cols,
    blockH: type === 'row-grids' || type === 'rows' ? halfH : rows,
    color1: '#e94949',
    color2: '#60a5fa',
    customColors: SLIDY_SWATCHES.slice(0, 4),
    tileColors: {},
    shadedBlocks: [],
    showNextLayerBar: true,
  };

  if (type === 'custom-grid') {
    base.tileColors = buildFringeTileColorMap(cols, rows);
  }
  return base;
}

/**
 * Pre-fill a per-tile hex color map using SlidySim's standard Fringe colors.
 */
export function buildFringeTileColorMap(cols, rows) {
  const map = {};
  const n = cols * rows;
  for (let tile = 1; tile < n; tile++) {
    const { r: gr, c: gc } = getGoalCoord(tile, cols);
    const { index, total } = getSlidyFringeIndex(gr, gc, cols, rows);
    const palette = getSlidyRainbowColors(total, 0.78, 0.60);
    map[String(tile)] = rgbToHex(palette[index]);
  }
  return map;
}

/**
 * Build a concise human-readable summary label for a layer.
 */
export function describeLayer(layer) {
  if (!layer) return 'Layer';
  const typeNames = {
    'row-grids': 'Row Grids',
    'col-grids': 'Col Grids',
    fringe: 'Fringe (SlidySim)',
    'fringe-layers': 'Fringe (L-Layers)',
    rows: 'Rows',
    columns: 'Columns',
    diagonal: 'Diagonal',
    mono: 'Mono',
    'custom-grid': 'Custom Paint',
  };
  const palNames = {
    'rainbow-bright': 'Rainbow bright',
    rainbow: 'Rainbow',
    alternating: '2-color',
    gradient: 'Gradient',
    custom: 'Custom',
  };
  const bsNames = {
    fringe: 'Fringe',
    'fringe-layers': 'L-Layers',
    rows: 'Rows',
    columns: 'Columns',
    diagonal: 'Diagonal',
    'row-halves': 'Row Halves',
    'col-halves': 'Col Halves',
    checker: 'Checker',
  };
  const tName = typeNames[layer.type] || layer.type;
  if (layer.type === 'row-grids' || layer.type === 'col-grids') {
    const bs = layer.blockScheme && layer.blockScheme !== 'solid'
      ? ` · ${bsNames[layer.blockScheme] || layer.blockScheme}`
      : '';
    return `${tName} ${layer.blockW}×${layer.blockH}${bs} (${palNames[layer.paletteMode] || layer.paletteMode})`;
  }
  if (layer.type === 'rows') {
    return `${tName} h=${layer.blockH} (${palNames[layer.paletteMode] || layer.paletteMode})`;
  }
  if (layer.type === 'columns') {
    return `${tName} w=${layer.blockW} (${palNames[layer.paletteMode] || layer.paletteMode})`;
  }
  if (layer.type === 'mono' || layer.type === 'custom-grid') {
    return tName;
  }
  return `${tName} (${palNames[layer.paletteMode] || layer.paletteMode})`;
}

/**
 * Generate starter custom scheme templates tailored to the active cols × rows grid.
 */
export function createSchemeTemplate(templateId, cols = 8, rows = 8) {
  const id = `scheme-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  if (templateId === 'grids-auto') {
    const layers = [];
    let w = cols;
    let h = rows;
    // Halve iteratively until subgrid fits within 5×5 (SlidySim Grids hierarchy)
    while (w > 5 || h > 5) {
      if (h >= w && h > 2) {
        const nextH = Math.ceil(h / 2);
        layers.push({
          ...createLayerDefaults('row-grids', cols, rows),
          blockW: w,
          blockH: nextH,
          paletteMode: 'rainbow-bright',
        });
        h = nextH;
      } else if (w > 2) {
        const nextW = Math.ceil(w / 2);
        layers.push({
          ...createLayerDefaults('col-grids', cols, rows),
          blockW: nextW,
          blockH: h,
          paletteMode: 'rainbow-bright',
        });
        w = nextW;
      } else {
        break;
      }
      if (layers.length >= 6) break;
    }

    // Small grids (<= 5×5) still get a helpful 2-half row grid layer
    if (layers.length === 0) {
      layers.push({
        ...createLayerDefaults('row-grids', cols, rows),
        blockW: cols,
        blockH: Math.max(1, Math.ceil(rows / 2)),
        paletteMode: 'rainbow-bright',
      });
    }

    layers.push(createLayerDefaults('fringe', cols, rows));
    return {
      id,
      name: `Grids ${cols}×${rows}`,
      showNextLayerBar: true,
      layers,
    };
  }

  if (templateId === 'grids-2way') {
    const halfH = Math.max(1, Math.ceil(rows / 2));
    const halfW = Math.max(1, Math.ceil(cols / 2));
    const layers = [
      {
        ...createLayerDefaults('row-grids', cols, rows),
        blockW: cols,
        blockH: halfH,
        paletteMode: 'alternating',
        color1: '#e94949',
        color2: '#60a5fa',
      },
      {
        ...createLayerDefaults('col-grids', cols, rows),
        blockW: halfW,
        blockH: halfH,
        paletteMode: 'alternating',
        color1: '#e94949',
        color2: '#60a5fa',
      },
      createLayerDefaults('fringe', cols, rows),
    ];
    return {
      id,
      name: `2-Way Grids ${cols}×${rows}`,
      showNextLayerBar: true,
      layers,
    };
  }

  if (templateId === 'grids-subscheme') {
    const halfH = Math.max(2, Math.ceil(rows / 2));
    const halfW = Math.max(2, Math.ceil(cols / 2));
    const layers = [
      {
        ...createLayerDefaults('row-grids', cols, rows),
        blockW: cols,
        blockH: halfH,
        blockScheme: 'solid',
        paletteMode: 'rainbow-bright',
      },
    ];
    if (cols >= 4) {
      layers.push({
        ...createLayerDefaults('col-grids', cols, rows),
        blockW: halfW,
        blockH: halfH,
        blockScheme: 'solid',
        paletteMode: 'rainbow-bright',
      });
    }
    layers.push({
      ...createLayerDefaults('row-grids', cols, rows),
      blockW: halfW,
      blockH: halfH,
      blockScheme: 'fringe',
      paletteMode: 'rainbow-bright',
    });
    return {
      id,
      name: `Grids + Block Fringe ${cols}×${rows}`,
      showNextLayerBar: true,
      layers,
    };
  }

  if (templateId === 'custom-paint') {
    return {
      id,
      name: `Custom Paint ${cols}×${rows}`,
      showNextLayerBar: true,
      layers: [createLayerDefaults('custom-grid', cols, rows)],
    };
  }

  return {
    id,
    name: 'New Scheme',
    showNextLayerBar: true,
    layers: [createLayerDefaults('fringe', cols, rows)],
  };
}

/**
 * Validate and sanitize a custom color scheme object (used for import & load).
 * Returns sanitized scheme object or null if invalid.
 */
export function validateCustomScheme(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (typeof obj.name !== 'string' || !obj.name.trim()) return null;
  if (!Array.isArray(obj.layers) || obj.layers.length === 0) return null;

  const sanitizeHex = (v, fallback) =>
    typeof v === 'string' && HEX_RE.test(v.trim())
      ? rgbToHex(hexToRgb(v.trim(), fallback))
      : fallback;

  const fallbackNextBar = Boolean(obj.showNextLayerBar);
  const layers = [];
  for (const raw of obj.layers) {
    if (!raw || typeof raw !== 'object') return null;
    const type = LAYER_TYPES.includes(raw.type) ? raw.type : 'fringe';
    const paletteMode = PALETTE_MODES.includes(raw.paletteMode) ? raw.paletteMode : 'rainbow-bright';
    const blockScheme = BLOCK_SCHEMES.includes(raw.blockScheme) ? raw.blockScheme : 'solid';
    const blockW = Math.max(1, Math.min(10, parseInt(raw.blockW, 10) || 4));
    const blockH = Math.max(1, Math.min(10, parseInt(raw.blockH, 10) || 4));
    const color1 = sanitizeHex(raw.color1, '#e94949');
    const color2 = sanitizeHex(raw.color2, '#60a5fa');
    const customColors = Array.isArray(raw.customColors)
      ? raw.customColors
          .filter((c) => typeof c === 'string' && HEX_RE.test(c.trim()))
          .map((c) => rgbToHex(hexToRgb(c.trim())))
      : SLIDY_SWATCHES.slice(0, 4);

    const tileColors = {};
    if (raw.tileColors && typeof raw.tileColors === 'object') {
      for (const [k, v] of Object.entries(raw.tileColors)) {
        if (/^\d+$/.test(k) && typeof v === 'string' && HEX_RE.test(v.trim())) {
          tileColors[k] = rgbToHex(hexToRgb(v.trim()));
        }
      }
    }

    const shadedSet = new Set();
    if (Array.isArray(raw.shadedBlocks)) {
      for (const b of raw.shadedBlocks) {
        if (Number.isInteger(b) && b >= 0 && b < 100) {
          shadedSet.add(b);
        }
      }
    }

    layers.push({
      type,
      paletteMode,
      blockScheme,
      blockW,
      blockH,
      color1,
      color2,
      customColors: customColors.length > 0 ? customColors : SLIDY_SWATCHES.slice(0, 4),
      tileColors,
      shadedBlocks: Array.from(shadedSet).sort((a, b) => a - b),
      showNextLayerBar:
        typeof raw.showNextLayerBar === 'boolean'
          ? raw.showNextLayerBar
          : fallbackNextBar,
    });
  }

  return {
    id:
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : `scheme-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: obj.name.trim().slice(0, 48),
    showNextLayerBar: layers.some((l) => l.showNextLayerBar),
    layers,
  };
}
