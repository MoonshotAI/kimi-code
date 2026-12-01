import { describe, expect, it, vi } from 'vitest';

import { closeDevServer } from '../../scripts/dev-shutdown.mjs';

describe('dev server shutdown', () => {
  it('closes the renderer dev server quietly', async () => {
    const close = vi.fn(async () => undefined);
    const write = vi.fn();
    await expect(closeDevServer({ close }, write)).resolves.toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
  });

  it('records a failed close instead of swallowing it', async () => {
    const close = vi.fn(async () => { throw new Error('server.close: EADDRINUSE'); });
    const write = vi.fn();
    await expect(closeDevServer({ close }, write)).resolves.toBe(false);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]![0]).toContain('failed to close the renderer dev server');
    expect(write.mock.calls[0]![0]).toContain('EADDRINUSE');
  });
});
