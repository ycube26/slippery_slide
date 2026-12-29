/**
 * Speedsliding statistics, WCA trimmed averages, and formatting helpers.
 */

/**
 * Build a stable category key for session PB and average grouping.
 */
export function getCategoryKey(
  cols,
  rows,
  mode,
  drillType,
  marathonCount = 5,
  relayPreset = '2-4',
  customRelayStages = null
) {
  if (mode === 'drill') {
    return `${cols}x${rows}:drill:${drillType || 'fringe'}`;
  }
  if (mode === 'marathon') {
    return `${cols}x${rows}:marathon:${marathonCount}`;
  }
  if (mode === 'relay') {
    if (relayPreset === 'custom' && Array.isArray(customRelayStages) && customRelayStages.length > 0) {
      return `relay:custom:${customRelayStages.map(([c, r]) => `${c}x${r}`).join(',')}`;
    }
    return `relay:${relayPreset}`;
  }
  if (mode === 'custom') {
    return `${cols}x${rows}:custom`;
  }
  return `${cols}x${rows}:standard`;
}

/**
 * Format a category key into a human-readable label.
 */
export function formatCategoryLabel(key) {
  if (!key) return 'Unknown';
  const parts = key.split(':');
  if (parts[0] === 'relay') {
    if (parts[1] === 'custom' && parts[2]) {
      const stages = parts[2].split(',').filter(Boolean).map((s) => s.replace('x', '×'));
      if (stages.length <= 4) {
        return `Relay ${stages.join(' → ')}`;
      }
      return `Relay ${stages[0]} → … → ${stages[stages.length - 1]} (${stages.length})`;
    }
    return `Relay ${parts[1] || ''}`.trim();
  }
  const size = parts[0].replace('x', '×');
  if (parts[1] === 'standard') return `${size} Standard`;
  if (parts[1] === 'custom') return `${size} Custom`;
  if (parts[1] === 'marathon') return `${size} Marathon (${parts[2]})`;
  if (parts[1] === 'drill') {
    const names = {
      fringe: 'Fringe',
      last2rows: 'Last 2 Rows',
      last3x3: 'Last 3×3',
    };
    return `${size} ${names[parts[2]] || parts[2]}`;
  }
  return key;
}

/**
 * Calculate WCA-style trimmed average on the last `windowSize` values.
 * Drops ceil(windowSize * 0.05) best and worst values.
 * Returns null if fewer than `windowSize` values are provided.
 */
export function calculateTrimmedAverage(values, windowSize) {
  if (!Array.isArray(values) || values.length < windowSize || windowSize < 3) {
    return null;
  }
  const slice = values.slice(values.length - windowSize).sort((a, b) => a - b);
  const trim = Math.ceil(windowSize * 0.05);
  const kept = slice.slice(trim, slice.length - trim);
  if (kept.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < kept.length; i++) sum += kept[i];
  return sum / kept.length;
}

/**
 * Calculate arithmetic mean on the last `windowSize` values (or all if omitted).
 */
export function calculateMean(values, windowSize = null) {
  if (!Array.isArray(values) || values.length === 0) return null;
  let slice = values;
  if (windowSize !== null) {
    if (values.length < windowSize) return null;
    slice = values.slice(values.length - windowSize);
  }
  let sum = 0;
  for (let i = 0; i < slice.length; i++) sum += slice[i];
  return sum / slice.length;
}

/**
 * Compute best sliding-window trimmed average across the entire series.
 * When `higherIsBetter` is true (e.g., TPS), returns the maximum average.
 */
export function computeBestTrimmedAverage(values, windowSize, higherIsBetter = false) {
  if (!Array.isArray(values) || values.length < windowSize) return null;
  let best = higherIsBetter ? -Infinity : Infinity;
  for (let end = windowSize; end <= values.length; end++) {
    const avg = calculateTrimmedAverage(values.slice(end - windowSize, end), windowSize);
    if (avg === null) continue;
    if (higherIsBetter ? avg > best : avg < best) best = avg;
  }
  return Number.isFinite(best) ? best : null;
}

function summarizeSeries(values, higherIsBetter = false) {
  return {
    best: values.length
      ? (higherIsBetter ? Math.max(...values) : Math.min(...values))
      : null,
    currentMo3: calculateMean(values, 3),
    currentAo5: calculateTrimmedAverage(values, 5),
    currentAo12: calculateTrimmedAverage(values, 12),
    currentAo50: calculateTrimmedAverage(values, 50),
    currentAo100: calculateTrimmedAverage(values, 100),
    bestAo5: computeBestTrimmedAverage(values, 5, higherIsBetter),
    bestAo12: computeBestTrimmedAverage(values, 12, higherIsBetter),
    mean: calculateMean(values),
  };
}

/**
 * Compute comprehensive session statistics for an array of solve records
 * (ordered oldest -> newest). Assisted solves are excluded from official PBs
 * and averages, while still counted in `count`.
 */
export function computeSessionStats(solves) {
  const list = Array.isArray(solves) ? solves : [];
  const clean = list.filter((s) => !s.assisted);

  const times = clean.map((s) => s.timeMs);
  const stms = clean.map((s) => s.stm);
  const mtms = clean.map((s) => s.mtm);
  const tpss = clean.map((s) => (s.timeMs > 0 ? (s.stm * 1000) / s.timeMs : 0));

  const minOrNull = (arr) => (arr.length ? Math.min(...arr) : null);

  const timeStats = summarizeSeries(times, false);
  const tpsStats = summarizeSeries(tpss, true);
  const movesStats = summarizeSeries(stms, false);

  return {
    count: list.length,
    cleanCount: clean.length,
    bestTime: timeStats.best,
    bestSTM: movesStats.best,
    bestMTM: minOrNull(mtms),
    bestTPS: tpsStats.best,
    currentMo3: timeStats.currentMo3,
    currentAo5: timeStats.currentAo5,
    currentAo12: timeStats.currentAo12,
    currentAo50: timeStats.currentAo50,
    currentAo100: timeStats.currentAo100,
    bestAo5: timeStats.bestAo5,
    bestAo12: timeStats.bestAo12,
    meanTime: timeStats.mean,
    meanSTM: movesStats.mean,
    meanMTM: calculateMean(mtms),
    meanTPS: tpsStats.mean,
    byMetric: {
      time: timeStats,
      tps: tpsStats,
      moves: movesStats,
    },
  };
}

/**
 * Format a session stat value according to the selected metric ('time' | 'tps' | 'moves').
 */
export function formatStatValue(val, metric, { isSingle = false } = {}) {
  if (val === null || val === undefined || !Number.isFinite(val)) return ' — ';
  if (metric === 'time') return formatTime(val);
  if (metric === 'tps') return val.toFixed(2);
  if (metric === 'moves') {
    return isSingle && Number.isInteger(val) ? String(val) : val.toFixed(2);
  }
  return String(val);
}

/**
 * Format duration in milliseconds as "0.000" or "M:SS.mmm".
 */
export function formatTime(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ' — ';
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(clamped / 1000);
  const millis = clamped % 1000;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  const msStr = String(millis).padStart(3, '0');
  if (min > 0) {
    return `${min}:${String(sec).padStart(2, '0')}.${msStr}`;
  }
  return `${sec}.${msStr}`;
}

/**
 * Format moves-per-second (TPS).
 */
export function formatTPS(moves, ms) {
  if (moves === null || ms === null || !Number.isFinite(ms) || ms <= 0) return '0.00';
  return ((moves * 1000) / ms).toFixed(2);
}

/**
 * Format a numeric move count (integer or decimal average).
 */
export function formatMoves(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return ' — ';
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

/**
 * Format a timestamp as a concise local date/time string.
 */
export function formatTimestamp(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
