import { describe, expect, it } from 'vitest';

import { resolveEngineProcessMode } from '../../../src/main/server/engine-mode';

describe('resolveEngineProcessMode', () => {
  it.each([
    [undefined, 'inline'],
    ['', 'inline'],
    ['inline', 'inline'],
    ['separate', 'inline'],
    ['utility', 'utility'],
    [' Utility ', 'utility'],
  ])('reads KIMI_DESKTOP_ENGINE_PROCESS=%j as %s', (value, mode) => {
    expect(resolveEngineProcessMode(value === undefined ? {} : { KIMI_DESKTOP_ENGINE_PROCESS: value })).toBe(mode);
  });
});
