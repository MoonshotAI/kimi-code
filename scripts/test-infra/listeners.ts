import { getEventListeners } from 'node:events';

import { afterAll, beforeAll, expect } from 'vitest';

const watches = [
  ...['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGCONT'].map(event => ({ emitter: process, event, name: event })),
  { emitter: process.stdin, event: 'data', name: 'stdin data' },
  { emitter: process.stdout, event: 'error', name: 'stdout error' },
  { emitter: process.stderr, event: 'error', name: 'stderr error' },
];

const snapshot = () => watches.map(({ emitter, event }) => getEventListeners(emitter, event));
let baseline: ReturnType<typeof snapshot>;

beforeAll(() => { baseline = snapshot(); });
afterAll(() => {
  const leaks = snapshot().flatMap((listeners, index) => {
    const before = [...baseline[index]!];
    return listeners.flatMap(listener => {
      const found = before.indexOf(listener);
      if (found < 0) return [watches[index]!.name];
      before.splice(found, 1);
      return [];
    });
  });
  expect(leaks, 'TUI startup fixtures left process listeners behind').toEqual([]);
});
