/**
 * Web Worker wrapper for non-blocking optimal IDA* and constructive Fringe solving.
 */

import { solvePuzzle } from './solver.js';

let cancelledId = null;

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'cancel') {
    cancelledId = msg.id;
    return;
  }

  if (msg.type === 'solve') {
    const { id, board, cols, rows, mode, maxTimeMs, allowFallback } = msg;
    cancelledId = null;

    try {
      const result = solvePuzzle(board, cols, rows, {
        mode: mode || 'optimal',
        maxTimeMs: maxTimeMs ?? 8000,
        allowFallback: allowFallback !== false,
        isCancelled: () => cancelledId === id,
        onProgress: (progress) => {
          self.postMessage({
            type: 'progress',
            id,
            bound: progress.bound,
            nodes: progress.nodes,
            elapsedMs: progress.elapsedMs,
          });
        },
      });

      self.postMessage({
        type: 'result',
        id,
        result,
      });
    } catch (err) {
      self.postMessage({
        type: 'error',
        id,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
});
