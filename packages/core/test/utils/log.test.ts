import { afterEach, describe, expect, it, jest, spyOn } from 'bun:test';

import { log, setLog, type LogImpl } from '#/utils/log';

const noop = (): void => {};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('utils log', () => {
  it('is silent by default', () => {
    setLog();
    const stdout = spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = spyOn(process.stderr, 'write').mockReturnValue(true);
    log.debug('zeroth');
    log.info({ provider: 'kimi' }, 'first');
    log.warn('second');
    log.error('third');
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('routes plain and structured calls through the injected implementation', () => {
    const received: unknown[][] = [];
    setLog({
      debug: (...args) => received.push(['debug', ...args]),
      info: (...args) => received.push(['info', ...args]),
      warn: (...args) => received.push(['warn', ...args]),
      error: (...args) => received.push(['error', ...args]),
    });
    log.debug('plain');
    log.info({ provider: 'kimi', attempt: 2 }, 'structured');
    log.warn('plain warn');
    log.error({ kind: 'provider' }, 'structured error');
    expect(received).toEqual([
      ['debug', 'plain'],
      ['info', { provider: 'kimi', attempt: 2 }, 'structured'],
      ['warn', 'plain warn'],
      ['error', { kind: 'provider' }, 'structured error'],
    ]);
  });

  it('restores the silent default when reset', () => {
    const received: unknown[][] = [];
    setLog({
      debug: () => {},
      info: () => {},
      warn: (...args) => received.push([...args]),
      error: () => {},
    });
    log.warn('before reset');
    setLog();
    log.warn('after reset');
    expect(received).toEqual([['before reset']]);
  });

  it('returns the previous implementation so a caller can restore it', () => {
    setLog();
    const first: LogImpl = { debug: noop, info: noop, warn: noop, error: noop };
    const second: LogImpl = { debug: noop, info: noop, warn: noop, error: noop };

    const beforeFirst = setLog(first);
    expect(beforeFirst).not.toBe(first);
    expect(setLog(second)).toBe(first);
    expect(setLog()).toBe(second);
    expect(setLog()).not.toBe(second);
  });

  it('restores the implementation a previous setLog returned', () => {
    const received: unknown[][] = [];
    const first: LogImpl = {
      debug: noop,
      info: noop,
      warn: (...args) => received.push(['first', ...args]),
      error: noop,
    };
    const second: LogImpl = {
      debug: noop,
      info: noop,
      warn: (...args) => received.push(['second', ...args]),
      error: noop,
    };

    const previous = setLog(first);
    const installed = setLog(second);
    log.warn('while installed');
    setLog(installed);
    log.warn('after restore');
    setLog(previous);

    expect(received).toEqual([
      ['second', 'while installed'],
      ['first', 'after restore'],
    ]);
  });
});
