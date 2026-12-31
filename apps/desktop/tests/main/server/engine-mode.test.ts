import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveEngineProcessMode } from '../../../src/main/server/engine-mode';

describe('resolveEngineProcessMode', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('runs the engine in a utility process when the variable is not set', () => {
    expect(resolveEngineProcessMode({})).toBe('utility');
  });

  it.each([
    ['inline', 'inline'],
    ['INLINE', 'inline'],
    [' Inline ', 'inline'],
    ['utility', 'utility'],
    [' Utility ', 'utility'],
    ['', 'utility'],
    ['separate', 'utility'],
    ['0', 'utility'],
  ] as const)('reads KIMI_DESKTOP_ENGINE_PROCESS=%j as %s', (value, mode) => {
    expect(resolveEngineProcessMode({ KIMI_DESKTOP_ENGINE_PROCESS: value })).toBe(mode);
  });

  it('reads the variable from the environment of the running app', () => {
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', '');
    expect(resolveEngineProcessMode()).toBe('utility');
    vi.stubEnv('KIMI_DESKTOP_ENGINE_PROCESS', 'inline');
    expect(resolveEngineProcessMode()).toBe('inline');
  });
});
