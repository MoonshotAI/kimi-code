export const TEST_TIMEOUT_EXIT_CODE = 125;

const TEST_TIMEOUT_MARKERS = [
  /this test timed out after \d+ms/,
  /hook timed out for this test/,
  /Test timed out in \d+ms/,
];

export function detectTestTimeout(output) {
  return TEST_TIMEOUT_MARKERS.some((marker) => marker.test(output));
}
