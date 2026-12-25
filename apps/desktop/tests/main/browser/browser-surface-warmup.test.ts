import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StartupStep } from '../../../src/main/diagnostics/log';

describe('browser surface warm-up', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function setup() {
    const { startWarmUpsAfter, warmUpAfterStartup } = await import('../../../src/main/browser/browser-surface-warmup');
    const listeners = new Set<(entry: StartupStep) => void>();
    startWarmUpsAfter((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    const step = (name: string): void => {
      for (const listener of listeners) listener({ step: name, atMs: 0 });
    };
    return { warmUpAfterStartup, step, listeners };
  }

  it('creates the surfaces only after the page has been usable for a while', async () => {
    const { warmUpAfterStartup, step, listeners } = await setup();
    const create = vi.fn();
    warmUpAfterStartup(create);

    step('ui-mounted');
    vi.runAllTimers();
    expect(create).not.toHaveBeenCalled();

    step('ui-usable');
    expect(create).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    vi.runAllTimers();
    expect(create).toHaveBeenCalledOnce();
  });

  it('creates the surfaces of a window opened after startup at once', async () => {
    const { warmUpAfterStartup, step } = await setup();
    step('ui-usable');
    vi.runAllTimers();
    const create = vi.fn();
    warmUpAfterStartup(create);
    expect(create).toHaveBeenCalledOnce();
  });
});
