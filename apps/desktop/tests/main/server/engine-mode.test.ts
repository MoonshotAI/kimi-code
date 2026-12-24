import { describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ version: '1.2.3', isPackaged: true }));

vi.mock('electron', () => ({
  app: {
    getVersion: () => electron.version,
    get isPackaged() {
      return electron.isPackaged;
    },
  },
}));

import { resolveEngineProcessMode } from '../../../src/main/server/engine-mode';

describe('resolveEngineProcessMode', () => {
  it.each([
    ['stable', 'inline'],
    ['canary', 'utility'],
    ['preview', 'utility'],
    ['dev', 'utility'],
  ] as const)('defaults %s builds to %s', (channel, mode) => {
    expect(resolveEngineProcessMode({}, channel)).toBe(mode);
  });

  it.each([
    ['utility', 'stable', 'utility'],
    [' Utility ', 'stable', 'utility'],
    ['inline', 'canary', 'inline'],
    ['INLINE', 'dev', 'inline'],
    ['', 'stable', 'inline'],
    ['', 'canary', 'utility'],
    ['separate', 'stable', 'inline'],
    ['separate', 'canary', 'utility'],
  ] as const)('reads KIMI_DESKTOP_ENGINE_PROCESS=%j on %s builds as %s', (value, channel, mode) => {
    expect(resolveEngineProcessMode({ KIMI_DESKTOP_ENGINE_PROCESS: value }, channel)).toBe(mode);
  });

  it.each([
    ['1.2.3', true, 'inline'],
    ['1.3.0-canary.20261221', true, 'utility'],
    ['1.3.0-preview.2', true, 'utility'],
    ['1.2.3', false, 'utility'],
  ] as const)('reads the channel of version %s (packaged: %s) from the running app as %s', (version, isPackaged, mode) => {
    electron.version = version;
    electron.isPackaged = isPackaged;
    expect(resolveEngineProcessMode({})).toBe(mode);
  });
});
