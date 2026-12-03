export const TEST_TIMEOUT_EXIT_CODE = 125;

/**
 * The per-test budget a runner passes when the caller names none.
 *
 * The budget exists to turn a hang into a report, not to bound how long a
 * legitimate test may take: the runner fans several files out at once, and on
 * a loaded host a composer mount that costs 0.4s idle can take 13.6s. A tight
 * default aborts the whole package run at whichever test the machine slowed
 * down. Callers lower it with `--timeout=MS` (split runner) or
 * `--test-timeout=MS` (package runner) when a package needs a tighter bound.
 */
export const DEFAULT_TEST_TIMEOUT_MS = 30_000;

const TEST_TIMEOUT_MARKERS = [
  /this test timed out after \d+ms/,
  /hook timed out for this test/,
  /Test timed out in \d+ms/,
];

export function detectTestTimeout(output) {
  return TEST_TIMEOUT_MARKERS.some((marker) => marker.test(output));
}
