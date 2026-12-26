// @vitest-environment jsdom
import { beforeAll, expect, it, vi } from 'vitest';

import { openApp, takeAppErrors, type RunningApp } from './support/app';

let app: RunningApp;
beforeAll(async () => {
  app = await openApp();
}, 180_000);

function selectionTimers() {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  try {
    document.dispatchEvent(new Event('selectionchange'));
    return timers.mock.results.map(result => result.value);
  } finally {
    timers.mockRestore();
  }
}

it('cancels pending selection work and stops listening before jsdom goes away', async () => {
  const clear = vi.spyOn(globalThis, 'clearTimeout');
  try {
    let pending;
    try {
      pending = selectionTimers();
    } finally {
      await app.close();
    }
    expect(pending.length).toBeGreaterThan(0);
    for (const timer of pending) {
      expect(clear.mock.calls.some(([id]) => id === timer), '关闭时取消选区事件安排的回调').toBe(true);
    }
    expect(selectionTimers()).toHaveLength(0);
    expect(takeAppErrors()).toEqual([]);
  } finally {
    clear.mockRestore();
  }
});
