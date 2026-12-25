import { afterEach, describe, expect, it, vi } from 'vitest';
import { Writable } from 'node:stream';

import { drainStdio, finalizeHeadlessRun, readerGone, scheduleHeadlessForceExit, tolerateClosedReader } from '#/cli/headless-exit';

describe('scheduleHeadlessForceExit', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('force-exits with the lazily-resolved exit code after the grace period', () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    let code = 0;
    const handle = scheduleHeadlessForceExit({ exit }, () => code, 2000);
    code = 7;

    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(7);

    clearTimeout(handle);
  });

  it('schedules an unref\'d timer so a healthy run still exits naturally', () => {
    const exit = vi.fn();
    const handle = scheduleHeadlessForceExit({ exit }, () => 0, 60_000);
    expect((handle as { hasRef?: () => boolean }).hasRef?.()).toBe(false);
    clearTimeout(handle);
  });

  it('does not fire once cancelled via clearTimeout', () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const handle = scheduleHeadlessForceExit({ exit }, () => 0, 2000);
    clearTimeout(handle);
    vi.advanceTimersByTime(5000);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('tolerateClosedReader', () => {
  function failingWith(code: string): Error {
    return Object.assign(new Error(`write ${code}`), { code });
  }

  it('lets the run go on when the reader of the output has gone', () => {
    const output = new Writable();
    tolerateClosedReader(output);
    expect(readerGone(output)).toBe(false);
    expect(() => output.emit('error', failingWith('EPIPE'))).not.toThrow();
    expect(readerGone(output)).toBe(true);
  });

  it.each(['ENOSPC', 'EIO', 'EBADF'])('still fails on %s', (code) => {
    const output = new Writable();
    tolerateClosedReader(output);
    expect(() => output.emit('error', failingWith(code))).toThrow(code);
    expect(readerGone(output)).toBe(false);
  });

  it('listens once however often it is asked', () => {
    const output = new Writable();
    tolerateClosedReader(output);
    tolerateClosedReader(output);
    expect(output.listenerCount('error')).toBe(1);
  });
});

describe('drainStdio', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves once buffered output has flushed', async () => {
    let flush: (() => void) | undefined;
    const stream = {
      write: vi.fn((_chunk: string, cb: () => void) => {
        flush = cb;
        return false;
      }),
    } as unknown as Writable;

    let resolved = false;
    const done = drainStdio([stream], 5000).then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    flush?.();
    await done;
    expect(resolved).toBe(true);
  });

  it('gives up after the timeout when the consumer never drains', async () => {
    vi.useFakeTimers();
    const stream = { write: vi.fn(() => false) } as unknown as Writable;

    let resolved = false;
    const done = drainStdio([stream], 3000).then(() => {
      resolved = true;
    });
    await vi.advanceTimersByTimeAsync(2999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(resolved).toBe(true);
  });
});

describe('finalizeHeadlessRun', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes stdio before arming the force-exit so buffered output is not truncated', async () => {
    vi.useFakeTimers();
    let flush: (() => void) | undefined;
    const stream = {
      write: vi.fn((_chunk: string, cb: () => void) => {
        flush = cb;
        return false;
      }),
    } as unknown as Writable;
    const exit = vi.fn();

    const done = finalizeHeadlessRun({ exit }, [stream], () => 0, {
      drainTimeoutMs: 5000,
      graceMs: 2000,
    });

    await vi.advanceTimersByTimeAsync(4000);
    expect(exit).not.toHaveBeenCalled();

    flush?.();
    await done;
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
