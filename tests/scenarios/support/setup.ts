import { useIsolatedTestProcess } from '@moonshot-ai/testkit/vitest/preset';

useIsolatedTestProcess();

import { KapHarness, KapRest } from '@moonshot-ai/testkit/kap';
import { beforeEach, expect } from 'vitest';

let sequence: string[] = [];
let start = -1;
beforeEach(() => { sequence = []; start = -1; });
const descriptor = Object.getOwnPropertyDescriptor(KapHarness.prototype, 'restartCheck')!;
Object.defineProperty(KapHarness.prototype, 'restartCheck', { ...descriptor, get() {
  start = sequence.length;
  return descriptor.get!.call(this);
} });
const raw = Object.getOwnPropertyDescriptor(KapRest.prototype, 'raw')!.value as typeof KapRest.prototype.raw;
KapRest.prototype.raw = function(path, request = {}) {
  if (start >= 0) {
    const verb = request.method ?? 'GET';
    const route = path.replace(/^\/api\/v1\/sessions\/[^/:]+/, 'S').replace(/\/prompts\/[^/:]+/, '/prompts/P').replace(/\/agents\/[^/]+\/turns/, '/agents/A/turns');
    sequence.push(verb + ' ' + route + (request.query?.['before_ordinal'] === undefined ? '' : '?page'));
  }
  return raw.call(this, path, request);
};
const restart = Object.getOwnPropertyDescriptor(KapHarness.prototype, 'restart')!.value as typeof KapHarness.prototype.restart;
KapHarness.prototype.restart = function() {
  if (start >= 0) sequence.push('|');
  return restart.call(this);
};
const close = Object.getOwnPropertyDescriptor(KapHarness.prototype, 'close')!.value as typeof KapHarness.prototype.close;
KapHarness.prototype.close = function() {
  console.log('REPLAY_TRACE', JSON.stringify({ test: expect.getState().currentTestName, sequence }));
  return close.call(this);
};
