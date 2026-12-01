import { describe, expect, it } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defaultStartupTraceLogPath } from '#/utils/startup-trace';

describe('startup trace', () => {
  it('defaults the log under the OS temp directory instead of the drive root', () => {
    expect(defaultStartupTraceLogPath()).toBe(join(tmpdir(), 'kimi-startup-trace.log'));
  });
});
