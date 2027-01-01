/**
 * Persistent localStorage wrapper, JSON export/import, and URL challenge sharing.
 */

import { validateCustomScheme } from './colors.js';
import { parseState, serializeState, validateDimensions } from './puzzle.js';

export const STORAGE_KEY = 'slidy_workbench_v1';
export const DEFAULT_SESSION_ID = 'session-default';
export const DEFAULT_CUSTOM_RELAY = [[2, 2], [3, 3], [4, 4]];

const MAX_FONT_DATA_URL_CHARS = 2_800_000;
const MAX_CUSTOM_FONTS = 20;
const MAX_VISUAL_TIMELINE_ENTRIES = 500;
const FONT_DATA_URL_RE =
  /^data:(?:font\/[a-z0-9.+-]+|application\/(?:(?:x-)?font-[a-z0-9.+-]+|vnd\.ms-fontobject|octet-stream));base64,[A-Za-z0-9+/=\s]+$/i;
const IMAGE_DATA_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/i;
const SHADING_BLOCK_LAYER_TYPES = ['row-grids', 'col-grids', 'rows', 'columns'];
const RELAY_PRESET_MAP = {
  '2-4': [[2, 2], [3, 3], [4, 4]],
  '2-5': [[2, 2], [3, 3], [4, 4], [5, 5]],
  '3-5': [[3, 3], [4, 4], [5, 5]],
};

/**
 * Parse a relay range expression like "2-6", "2–6", "2..6", "2 to 6", or "6-2"
 * into consecutive integers clamped to [min, max].
 * Returns { ok: true, start, end, values } when values.length >= 2, else { ok: false, error }.
 */
export function parseRelayRange(raw, min = 2, max = 10) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Range must be a string like "2-6".' };
  }
  const cleaned = raw.trim();
  const match = /^(\d+)\s*(?:-|\u2013|\u2014|\.\.|to)\s*(\d+)$/i.exec(cleaned);
  if (!match) {
    return { ok: false, error: 'Invalid range format. Use e.g. "2-6" or "6-2".' };
  }
  const rawStart = parseInt(match[1], 10);
  const rawEnd = parseInt(match[2], 10);
  const start = Math.max(min, Math.min(max, rawStart));
  const end = Math.max(min, Math.min(max, rawEnd));
  if (start === end) {
    return { ok: false, error: `Range must span at least 2 sizes between ${min} and ${max}.` };
  }
  const step = start <= end ? 1 : -1;
  const values = [];
  for (let v = start; step > 0 ? v <= end : v >= end; v += step) {
    values.push(v);
  }
  if (values.length < 2) {
    return { ok: false, error: 'Range must contain at least 2 sizes.' };
  }
  return { ok: true, start, end, values };
}

/**
 * Generate an ordered array of [cols, rows] relay stages for any relay mode:
 * 'nxn', 'height', 'width', 'custom', or 'presets' ('2-4' | '2-5' | '3-5').
 * Applies optional `reverse` to reverse the resulting stage order.
 */
export function generateRelayStages({
  type = 'presets',
  range = '2-6',
  fixedSize = 6,
  customStages = null,
  preset = '2-4',
  reverse = false,
} = {}) {
  let stages = null;

  if (type === 'nxn') {
    const parsed = parseRelayRange(range, 2, 10);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    stages = parsed.values.map((n) => [n, n]);
  } else if (type === 'height') {
    const parsed = parseRelayRange(range, 2, 10);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const hRaw = parseInt(fixedSize, 10);
    const h = Number.isInteger(hRaw) ? Math.max(2, Math.min(10, hRaw)) : 6;
    stages = parsed.values.map((w) => [w, h]);
  } else if (type === 'width') {
    const parsed = parseRelayRange(range, 2, 10);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const wRaw = parseInt(fixedSize, 10);
    const w = Number.isInteger(wRaw) ? Math.max(2, Math.min(10, wRaw)) : 6;
    stages = parsed.values.map((h) => [w, h]);
  } else if (type === 'custom') {
    stages = sanitizeRelayStages(customStages);
  } else if (type === 'presets' || type === 'preset' || RELAY_PRESET_MAP[type]) {
    const key = RELAY_PRESET_MAP[preset]
      ? preset
      : RELAY_PRESET_MAP[type]
        ? type
        : '2-4';
    stages = RELAY_PRESET_MAP[key].map(([c, r]) => [c, r]);
  } else {
    return { ok: false, error: `Unknown relay type "${type}".` };
  }

  if (reverse === true) {
    stages = stages.slice().reverse();
  }
  return { ok: true, stages };
}

function sanitizeShadingBlockLayer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!SHADING_BLOCK_LAYER_TYPES.includes(raw.type)) return null;
  const bwRaw = parseInt(raw.blockW, 10);
  const bhRaw = parseInt(raw.blockH, 10);
  const blockW = Number.isInteger(bwRaw) ? Math.max(1, Math.min(10, bwRaw)) : 4;
  const blockH = Number.isInteger(bhRaw) ? Math.max(1, Math.min(10, bhRaw)) : 4;
  return { type: raw.type, blockW, blockH };
}

function sanitizeRelayRangeString(raw, fallback = '2-6') {
  if (typeof raw === 'string' && parseRelayRange(raw, 2, 10).ok) {
    return raw.trim();
  }
  return fallback;
}

function sanitizeRelayFixedSize(raw, fallback = 6) {
  const n = parseInt(raw, 10);
  return Number.isInteger(n) ? Math.max(2, Math.min(10, n)) : fallback;
}

function sanitizeGridsFocusSourceByPuzzle(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, val] of Object.entries(raw)) {
    if (!/^\d+x\d+$/.test(key) || typeof val !== 'string') continue;
    const trimmed = val.trim();
    if (trimmed === 'auto') {
      out[key] = 'auto';
      continue;
    }
    const colon = trimmed.lastIndexOf(':');
    if (colon > 0) {
      const schemeId = trimmed.slice(0, colon).trim();
      const layerPart = trimmed.slice(colon + 1).trim();
      if (schemeId && /^\d+$/.test(layerPart)) {
        out[key] = `${schemeId}:${parseInt(layerPart, 10)}`;
      }
    }
  }
  return out;
}

/**
 * Validate and sanitize an array of uploaded custom font descriptors:
 * { id, name, family, dataUrl }.
 * Deduplicates by id, enforces font/octet-stream base64 data URL (<= 2_800_000 chars),
 * and caps at 20 fonts.
 */
export function sanitizeCustomFonts(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim().replace(/[^A-Za-z0-9_-]/g, '') : '';
    const id = rawId.slice(0, 64);
    if (!id || seen.has(id)) continue;

    if (
      typeof item.dataUrl !== 'string' ||
      item.dataUrl.length === 0 ||
      item.dataUrl.length > MAX_FONT_DATA_URL_CHARS ||
      !FONT_DATA_URL_RE.test(item.dataUrl)
    ) {
      continue;
    }

    const rawName = typeof item.name === 'string'
      ? item.name.replace(/[\r\n\t\0]/g, ' ').trim().slice(0, 60)
      : '';
    const name = rawName || id;

    const rawFamily = typeof item.family === 'string'
      ? item.family.replace(/["';{}\\\r\n\0]/g, '').trim().slice(0, 80)
      : '';
    const family = rawFamily || `CustomFont_${id}`;

    seen.add(id);
    out.push({ id, name, family, dataUrl: item.dataUrl });
    if (out.length >= MAX_CUSTOM_FONTS) break;
  }
  return out;
}

/**
 * Validate and sanitize a solve's per-move visual timeline snapshots.
 * Sorts by moveIndex ascending, caps at 500 entries, and returns null if empty/invalid.
 */
export function sanitizeVisualTimeline(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const moveIndex = Number(item.moveIndex);
    if (!Number.isInteger(moveIndex) || moveIndex < 0) continue;

    const scheme = typeof item.scheme === 'string' ? item.scheme.trim().slice(0, 80) : '';
    if (!scheme) continue;

    const customScheme = item.customScheme != null ? validateCustomScheme(item.customScheme) : null;
    const nextScheme = item.nextScheme != null ? validateCustomScheme(item.nextScheme) : null;

    const rawLayer = Number(item.layerIndex);
    const layerIndex = Number.isInteger(rawLayer) && rawLayer >= 0 ? Math.min(99, rawLayer) : 0;

    let shadedBlocks = null;
    if (Array.isArray(item.shadedBlocks)) {
      const set = new Set();
      for (const b of item.shadedBlocks) {
        if (Number.isInteger(b) && b >= 0 && b < 100) {
          set.add(b);
        }
      }
      shadedBlocks = Array.from(set).sort((a, b) => a - b);
    }

    const rawOpacity = Number(item.shadeOpacity);
    const shadeOpacity = Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(1, rawOpacity))
      : 0.65;

    const customImageDataUrl =
      typeof item.customImageDataUrl === 'string' &&
      item.customImageDataUrl.length <= MAX_FONT_DATA_URL_CHARS &&
      IMAGE_DATA_URL_RE.test(item.customImageDataUrl)
        ? item.customImageDataUrl
        : null;

    const label =
      typeof item.label === 'string' && item.label.trim()
        ? item.label.replace(/[\r\n\0]/g, ' ').trim().slice(0, 80)
        : null;

    const shadingBlockLayer = sanitizeShadingBlockLayer(item.shadingBlockLayer);

    out.push({
      moveIndex,
      scheme,
      customScheme,
      nextScheme,
      layerIndex,
      shadedBlocks,
      shadeOpacity,
      customImageDataUrl,
      label,
      shadingBlockLayer,
    });
  }

  if (out.length === 0) return null;
  out.sort((a, b) => a.moveIndex - b.moveIndex);
  return out.slice(0, MAX_VISUAL_TIMELINE_ENTRIES);
}

function sanitizeBoardSize(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(240, Math.min(840, Math.round(n))) : 480;
}

function sanitizeSecBarBorderWidth(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return 1;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(4, Math.round(n))) : 1;
}

function sanitizeSolveVisualTimeline(solve) {
  if (!solve || typeof solve !== 'object') return solve;
  if (solve.visualTimeline == null) return solve;
  const clean = sanitizeVisualTimeline(solve.visualTimeline);
  if (clean) {
    return { ...solve, visualTimeline: clean };
  }
  const copy = { ...solve };
  delete copy.visualTimeline;
  return copy;
}

/**
 * Validate and sanitize a custom relay stage array of [cols, rows] pairs.
 * Keeps valid 2..10 integer pairs (capped at 20 stages); falls back to
 * DEFAULT_CUSTOM_RELAY if fewer than 2 valid stages remain.
 */
export function sanitizeRelayStages(raw) {
  if (!Array.isArray(raw)) return DEFAULT_CUSTOM_RELAY.map(([c, r]) => [c, r]);
  const out = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const c = parseInt(item[0], 10);
    const r = parseInt(item[1], 10);
    if (
      Number.isInteger(c) &&
      Number.isInteger(r) &&
      c >= 2 && c <= 10 &&
      r >= 2 && r <= 10
    ) {
      out.push([c, r]);
      if (out.length >= 20) break;
    }
  }
  return out.length >= 2 ? out : DEFAULT_CUSTOM_RELAY.map(([c, r]) => [c, r]);
}

/**
 * Create a new named session record.
 */
export function createSessionRecord(name) {
  const cleanName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 40) : 'New Session';
  return {
    id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    createdAt: Date.now(),
  };
}

function defaultSessions() {
  return [{ id: DEFAULT_SESSION_ID, name: 'Session 1', createdAt: Date.now() }];
}

function sanitizeSessions(raw) {
  if (!Array.isArray(raw)) return defaultSessions();
  const seen = new Set();
  const out = [];
  for (const s of raw) {
    if (
      s &&
      typeof s.id === 'string' &&
      s.id.trim() &&
      typeof s.name === 'string' &&
      s.name.trim() &&
      !seen.has(s.id.trim())
    ) {
      const id = s.id.trim();
      seen.add(id);
      out.push({
        id,
        name: s.name.trim().slice(0, 40),
        createdAt: Number.isFinite(s.createdAt) ? s.createdAt : Date.now(),
      });
    }
  }
  return out.length > 0 ? out : defaultSessions();
}

export function getDefaultSettings() {
  return {
    theme: 'dark',
    colorScheme: 'fringe',
    colorSchemeByPuzzle: {},
    inputMode: 'hover', // 'hover' | 'click'
    keyDirection: 'tile', // 'tile' | 'blank'
    keyPrevScheme: 'BracketLeft',
    keyNextScheme: 'BracketRight',
    multiTile: true,
    slideMs: 0,
    inspectionEnabled: false,
    soundEnabled: false,
    showNumbers: true,
    customImageDataUrl: null,
    customSchemes: [],
    customSchemesByPuzzle: {},
    activeLayerIndex: 0,
    shadeOpacity: 0.65,
    tileFont: 'sans',
    tileFontSize: 100,
    customFonts: [],
    tileFontBold: true,
    tileFontItalic: false,
    tileFontUnderline: false,
    boardSize: 480,
    numberBaseByPuzzle: {},
    borderWidth: 1,
    secBarBorderWidth: 1,
    statsMetric: 'time',
    cols: 4,
    rows: 4,
    marathonCount: 5,
    relayPreset: '2-4',
    relayReverse: false,
    relayNxnRange: '2-6',
    relayHeightRange: '2-6',
    relayHeightFixed: 6,
    relayWidthRange: '2-6',
    relayWidthFixed: 6,
    customRelayStages: DEFAULT_CUSTOM_RELAY.map(([c, r]) => [c, r]),
    gridsAutoFocus: false,
    gridsFocusSourceByPuzzle: {},
    mode: 'standard',
    drillType: 'fringe',
  };
}

function inferLegacySizeKey(scheme, fallbackCols = 4, fallbackRows = 4) {
  const name = typeof scheme?.name === 'string' ? scheme.name : '';
  const match = /(\d+)\s*[×x]\s*(\d+)/i.exec(name);
  if (match) {
    const c = parseInt(match[1], 10);
    const r = parseInt(match[2], 10);
    if (c >= 2 && c <= 10 && r >= 2 && r <= 10) {
      return `${c}x${r}`;
    }
  }
  const fc = Number.isInteger(fallbackCols) && fallbackCols >= 2 && fallbackCols <= 10 ? fallbackCols : 4;
  const fr = Number.isInteger(fallbackRows) && fallbackRows >= 2 && fallbackRows <= 10 ? fallbackRows : 4;
  return `${fc}x${fr}`;
}

function getSafeStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Storage disabled (e.g., restricted iframe)
  }
  return null;
}

/**
 * Load persisted settings, named sessions, and solve records.
 * Automatically migrates legacy stores and solves missing sessionId.
 */
export function loadStore() {
  const defaults = getDefaultSettings();
  const storage = getSafeStorage();
  if (!storage) {
    const sessions = defaultSessions();
    return { settings: defaults, sessions, activeSessionId: sessions[0].id, solves: [] };
  }

  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      const sessions = defaultSessions();
      return { settings: defaults, sessions, activeSessionId: sessions[0].id, solves: [] };
    }
    const parsed = JSON.parse(raw);
    const settings = { ...defaults, ...(parsed.settings || {}) };

    // Sanitize per-puzzle custom schemes map & migrate legacy global customSchemes once
    const byPuzzle = {};
    const rawByPuzzle = parsed.settings?.customSchemesByPuzzle;
    if (rawByPuzzle && typeof rawByPuzzle === 'object' && !Array.isArray(rawByPuzzle)) {
      for (const [key, list] of Object.entries(rawByPuzzle)) {
        if (Array.isArray(list)) {
          byPuzzle[key] = list;
        }
      }
    }
    if (
      Object.keys(byPuzzle).length === 0 &&
      Array.isArray(parsed.settings?.customSchemes) &&
      parsed.settings.customSchemes.length > 0
    ) {
      for (const s of parsed.settings.customSchemes) {
        const key = inferLegacySizeKey(s, settings.cols, settings.rows);
        if (!byPuzzle[key]) byPuzzle[key] = [];
        byPuzzle[key].push(s);
      }
      settings.customSchemes = [];
    }
    settings.customSchemesByPuzzle = byPuzzle;

    // Sanitize per-puzzle active color scheme map & seed active size from legacy field
    const activeByPuzzle =
      parsed.settings?.colorSchemeByPuzzle &&
      typeof parsed.settings.colorSchemeByPuzzle === 'object' &&
      !Array.isArray(parsed.settings.colorSchemeByPuzzle)
        ? { ...parsed.settings.colorSchemeByPuzzle }
        : {};
    const activeKey = `${settings.cols}x${settings.rows}`;
    if (!activeByPuzzle[activeKey] && typeof settings.colorScheme === 'string' && settings.colorScheme) {
      activeByPuzzle[activeKey] = settings.colorScheme;
    }
    settings.colorSchemeByPuzzle = activeByPuzzle;

    const mc = parseInt(settings.marathonCount, 10);
    settings.marathonCount = Number.isInteger(mc) && mc >= 2 && mc <= 500 ? mc : 5;
    settings.relayReverse = typeof settings.relayReverse === 'boolean' ? settings.relayReverse : false;
    settings.relayNxnRange = sanitizeRelayRangeString(settings.relayNxnRange, '2-6');
    settings.relayHeightRange = sanitizeRelayRangeString(settings.relayHeightRange, '2-6');
    settings.relayHeightFixed = sanitizeRelayFixedSize(settings.relayHeightFixed, 6);
    settings.relayWidthRange = sanitizeRelayRangeString(settings.relayWidthRange, '2-6');
    settings.relayWidthFixed = sanitizeRelayFixedSize(settings.relayWidthFixed, 6);
    settings.customRelayStages = sanitizeRelayStages(settings.customRelayStages);
    settings.gridsAutoFocus = typeof settings.gridsAutoFocus === 'boolean' ? settings.gridsAutoFocus : false;
    settings.gridsFocusSourceByPuzzle = sanitizeGridsFocusSourceByPuzzle(settings.gridsFocusSourceByPuzzle);
    settings.tileFont =
      typeof settings.tileFont === 'string' && settings.tileFont.trim()
        ? settings.tileFont.trim()
        : 'sans';
    const rawBw = Number(settings.borderWidth);
    settings.borderWidth = Number.isFinite(rawBw)
      ? Math.max(0, Math.min(6, Math.round(rawBw)))
      : 1;
    settings.secBarBorderWidth = sanitizeSecBarBorderWidth(settings.secBarBorderWidth);
    const rawFs = Number(settings.tileFontSize);
    settings.tileFontSize = Number.isFinite(rawFs)
      ? Math.max(50, Math.min(150, Math.round(rawFs)))
      : 100;
    settings.customFonts = sanitizeCustomFonts(settings.customFonts);
    settings.tileFontBold = typeof settings.tileFontBold === 'boolean' ? settings.tileFontBold : true;
    settings.tileFontItalic = typeof settings.tileFontItalic === 'boolean' ? settings.tileFontItalic : false;
    settings.tileFontUnderline = typeof settings.tileFontUnderline === 'boolean' ? settings.tileFontUnderline : false;
    settings.boardSize = sanitizeBoardSize(settings.boardSize);

    const baseByPuzzle = {};
    const rawBaseByPuzzle = parsed.settings?.numberBaseByPuzzle;
    if (rawBaseByPuzzle && typeof rawBaseByPuzzle === 'object' && !Array.isArray(rawBaseByPuzzle)) {
      for (const [k, v] of Object.entries(rawBaseByPuzzle)) {
        const n = Number(v);
        if (Number.isFinite(n)) {
          baseByPuzzle[k] = Math.max(2, Math.min(36, Math.round(n)));
        }
      }
    }
    settings.numberBaseByPuzzle = baseByPuzzle;

    const sessions = sanitizeSessions(parsed.sessions);
    const sessionIds = new Set(sessions.map((s) => s.id));
    const activeSessionId =
      typeof parsed.activeSessionId === 'string' && sessionIds.has(parsed.activeSessionId)
        ? parsed.activeSessionId
        : sessions[0].id;
    const solves = Array.isArray(parsed.solves)
      ? parsed.solves.map((rawSolve) => {
          const s = sanitizeSolveVisualTimeline(rawSolve);
          return s && typeof s.sessionId === 'string' && sessionIds.has(s.sessionId)
            ? s
            : { ...s, sessionId: sessions[0].id };
        })
      : [];
    return { settings, sessions, activeSessionId, solves };
  } catch {
    const sessions = defaultSessions();
    return { settings: defaults, sessions, activeSessionId: sessions[0].id, solves: [] };
  }
}

/**
 * Save full store object to localStorage.
 */
export function saveStore(store) {
  const storage = getSafeStorage();
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    // Quota exceeded (often due to large custom image)
    return false;
  }
}

/**
 * Serialize session data for JSON export.
 */
export function exportSessionJSON(store) {
  const payload = {
    app: 'slippery-slide',
    version: 2,
    exportedAt: new Date().toISOString(),
    settings: { ...store.settings, customImageDataUrl: null },
    sessions: Array.isArray(store.sessions) ? store.sessions : defaultSessions(),
    activeSessionId: store.activeSessionId || DEFAULT_SESSION_ID,
    solves: store.solves,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Validate and parse an imported session JSON string.
 * Returns { ok: true, solves, sessions, settings, customSchemes } or { ok: false, error }.
 */
export function parseImportJSON(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  const rawSolves = Array.isArray(parsed) ? parsed : parsed?.solves;
  if (!Array.isArray(rawSolves)) {
    return { ok: false, error: 'JSON must contain a "solves" array.' };
  }

  const validSolves = [];
  for (const s of rawSolves) {
    if (
      s &&
      typeof s.id === 'string' &&
      Number.isInteger(s.cols) &&
      Number.isInteger(s.rows) &&
      Number.isFinite(s.timeMs) &&
      Number.isInteger(s.stm) &&
      Number.isInteger(s.mtm)
    ) {
      validSolves.push(sanitizeSolveVisualTimeline(s));
    }
  }

  if (rawSolves.length > 0 && validSolves.length === 0) {
    return { ok: false, error: 'No valid solve records found in JSON.' };
  }

  let settings = null;
  if (parsed && !Array.isArray(parsed) && parsed.settings && typeof parsed.settings === 'object') {
    settings = {
      ...parsed.settings,
      customFonts: sanitizeCustomFonts(parsed.settings.customFonts),
      tileFontBold: typeof parsed.settings.tileFontBold === 'boolean' ? parsed.settings.tileFontBold : true,
      tileFontItalic: typeof parsed.settings.tileFontItalic === 'boolean' ? parsed.settings.tileFontItalic : false,
      tileFontUnderline: typeof parsed.settings.tileFontUnderline === 'boolean' ? parsed.settings.tileFontUnderline : false,
      boardSize: sanitizeBoardSize(parsed.settings.boardSize),
      secBarBorderWidth: sanitizeSecBarBorderWidth(parsed.settings.secBarBorderWidth),
      relayReverse: typeof parsed.settings.relayReverse === 'boolean' ? parsed.settings.relayReverse : false,
      relayNxnRange: sanitizeRelayRangeString(parsed.settings.relayNxnRange, '2-6'),
      relayHeightRange: sanitizeRelayRangeString(parsed.settings.relayHeightRange, '2-6'),
      relayHeightFixed: sanitizeRelayFixedSize(parsed.settings.relayHeightFixed, 6),
      relayWidthRange: sanitizeRelayRangeString(parsed.settings.relayWidthRange, '2-6'),
      relayWidthFixed: sanitizeRelayFixedSize(parsed.settings.relayWidthFixed, 6),
      gridsAutoFocus: typeof parsed.settings.gridsAutoFocus === 'boolean' ? parsed.settings.gridsAutoFocus : false,
      gridsFocusSourceByPuzzle: sanitizeGridsFocusSourceByPuzzle(parsed.settings.gridsFocusSourceByPuzzle),
    };
  }

  const customSchemes =
    parsed && !Array.isArray(parsed) && Array.isArray(parsed.settings?.customSchemes)
      ? parsed.settings.customSchemes
      : null;

  const customSchemesByPuzzle =
    parsed &&
    !Array.isArray(parsed) &&
    parsed.settings?.customSchemesByPuzzle &&
    typeof parsed.settings.customSchemesByPuzzle === 'object' &&
    !Array.isArray(parsed.settings.customSchemesByPuzzle)
      ? parsed.settings.customSchemesByPuzzle
      : null;

  const sessions =
    parsed && !Array.isArray(parsed) && Array.isArray(parsed.sessions)
      ? sanitizeSessions(parsed.sessions)
      : null;

  return { ok: true, solves: validSolves, sessions, settings, customSchemes, customSchemesByPuzzle };
}

/**
 * Build a shareable URL encoding grid size, state, and optional mode/drill.
 * Pure string implementation so it works identically in browsers, Node, and jsc.
 */
export function encodeChallengeURL(baseUrl, { cols, rows, board, mode, drillType }) {
  const cleanBase = String(baseUrl).split('?')[0].split('#')[0];
  const pairs = [
    `size=${encodeURIComponent(`${cols}x${rows}`)}`,
    `state=${encodeURIComponent(serializeState(board))}`,
  ];
  if (mode && mode !== 'standard') {
    pairs.push(`mode=${encodeURIComponent(mode)}`);
  }
  if (mode === 'drill' && drillType) {
    pairs.push(`drill=${encodeURIComponent(drillType)}`);
  }
  return `${cleanBase}?${pairs.join('&')}`;
}

/**
 * Parse and validate URL query parameters into a challenge descriptor.
 * Returns { cols, rows, board, mode, drillType } or null if absent/invalid.
 */
export function parseChallengeParams(searchStr) {
  if (!searchStr || typeof searchStr !== 'string') return null;
  const raw = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
  if (!raw) return null;

  const map = Object.create(null);
  for (const part of raw.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = eq === -1 ? part : part.slice(0, eq);
    const v = eq === -1 ? '' : part.slice(eq + 1);
    try {
      map[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      return null;
    }
  }

  const sizeStr = map.size;
  const stateStr = map.state;
  if (!sizeStr || !stateStr) return null;

  const sizeMatch = /^(\d+)x(\d+)$/i.exec(sizeStr.trim());
  if (!sizeMatch) return null;

  let dims;
  try {
    dims = validateDimensions(parseInt(sizeMatch[1], 10), parseInt(sizeMatch[2], 10));
  } catch {
    return null;
  }

  const board = parseState(stateStr, dims.cols, dims.rows);
  if (!board) return null;

  const mode = map.mode || 'standard';
  const drillType = map.drill || null;
  return {
    cols: dims.cols,
    rows: dims.rows,
    board,
    mode,
    drillType,
  };
}
