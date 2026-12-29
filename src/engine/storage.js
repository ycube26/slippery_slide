/**
 * Persistent localStorage wrapper, JSON export/import, and URL challenge sharing.
 */

import { parseState, serializeState, validateDimensions } from './puzzle.js';

export const STORAGE_KEY = 'slidy_workbench_v1';
export const DEFAULT_SESSION_ID = 'session-default';
export const DEFAULT_CUSTOM_RELAY = [[2, 2], [3, 3], [4, 4]];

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
    numberBaseByPuzzle: {},
    borderWidth: 1,
    statsMetric: 'time',
    cols: 4,
    rows: 4,
    marathonCount: 5,
    relayPreset: '2-4',
    customRelayStages: DEFAULT_CUSTOM_RELAY.map(([c, r]) => [c, r]),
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
    settings.customRelayStages = sanitizeRelayStages(settings.customRelayStages);
    settings.tileFont =
      typeof settings.tileFont === 'string' && settings.tileFont.trim()
        ? settings.tileFont.trim()
        : 'sans';
    const rawBw = Number(settings.borderWidth);
    settings.borderWidth = Number.isFinite(rawBw)
      ? Math.max(0, Math.min(6, Math.round(rawBw)))
      : 1;
    const rawFs = Number(settings.tileFontSize);
    settings.tileFontSize = Number.isFinite(rawFs)
      ? Math.max(50, Math.min(150, Math.round(rawFs)))
      : 100;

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
      ? parsed.solves.map((s) =>
          s && typeof s.sessionId === 'string' && sessionIds.has(s.sessionId)
            ? s
            : { ...s, sessionId: sessions[0].id }
        )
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
      validSolves.push(s);
    }
  }

  if (rawSolves.length > 0 && validSolves.length === 0) {
    return { ok: false, error: 'No valid solve records found in JSON.' };
  }

  const settings =
    parsed && !Array.isArray(parsed) && parsed.settings && typeof parsed.settings === 'object'
      ? parsed.settings
      : null;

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
