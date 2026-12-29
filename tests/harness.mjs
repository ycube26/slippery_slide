/**
 * Zero-dependency test harness compatible with both Node.js and macOS JavaScriptCore (jsc).
 */

const suites = [];
let currentSuite = null;

function log(msg) {
  if (typeof console !== 'undefined' && typeof console.log === 'function') {
    console.log(msg);
  } else if (typeof print === 'function') {
    print(msg);
  }
}

export function describe(name, fn) {
  const suite = { name, tests: [] };
  suites.push(suite);
  currentSuite = suite;
  fn();
  currentSuite = null;
}

export function test(name, fn) {
  if (!currentSuite) {
    throw new Error(`test("${name}") must be called inside describe()`);
  }
  currentSuite.tests.push({ name, fn });
}

export function assert(cond, msg = 'Assertion failed') {
  if (!cond) throw new Error(msg);
}

export function assertEqual(actual, expected, msg = '') {
  if (actual !== expected) {
    const prefix = msg ? `${msg}: ` : '';
    throw new Error(`${prefix}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertDeepEqual(actual, expected, msg = '') {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    const prefix = msg ? `${msg}: ` : '';
    throw new Error(`${prefix}expected ${b}, got ${a}`);
  }
}

export function assertClose(actual, expected, eps = 1e-6, msg = '') {
  if (typeof actual !== 'number' || Math.abs(actual - expected) > eps) {
    const prefix = msg ? `${msg}: ` : '';
    throw new Error(`${prefix}expected ${expected} (±${eps}), got ${actual}`);
  }
}

export function runAllSuites() {
  let passed = 0;
  let failed = 0;
  const failures = [];

  for (const suite of suites) {
    log(`\n[${suite.name}]`);
    for (const t of suite.tests) {
      try {
        t.fn();
        passed++;
        log(`  ✓ ${t.name}`);
      } catch (err) {
        failed++;
        const message = err && err.message ? err.message : String(err);
        failures.push({ suite: suite.name, test: t.name, message });
        log(`  ✗ ${t.name}\n    ${message}`);
      }
    }
  }

  log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    if (typeof process !== 'undefined' && typeof process.exit === 'function') {
      process.exit(1);
    }
    if (typeof quit === 'function') {
      quit(1);
    }
    throw new Error(`${failed} test(s) failed.`);
  }
}
