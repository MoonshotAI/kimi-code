import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { ignoreDeadTerminalErrorsDuringExit, isDeadTerminalError } from '#/tui/utils/dead-terminal';

describe('isDeadTerminalError', () => {
  it('returns false for null', () => {
    expect(isDeadTerminalError(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isDeadTerminalError(undefined)).toBe(false);
  });

  it('returns false for a primitive', () => {
    expect(isDeadTerminalError('EIO')).toBe(false);
    expect(isDeadTerminalError(42)).toBe(false);
  });

  it('returns false for an object without a code field', () => {
    expect(isDeadTerminalError(new Error('boom'))).toBe(false);
    expect(isDeadTerminalError({})).toBe(false);
  });

  it('returns true for EIO', () => {
    expect(isDeadTerminalError(Object.assign(new Error('write EIO'), { code: 'EIO' }))).toBe(true);
  });

  it('returns true for EPIPE', () => {
    expect(isDeadTerminalError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toBe(
      true,
    );
  });

  it('returns true for ENOTCONN', () => {
    expect(
      isDeadTerminalError(Object.assign(new Error('write ENOTCONN'), { code: 'ENOTCONN' })),
    ).toBe(true);
  });

  it('returns false for unrelated error codes', () => {
    expect(isDeadTerminalError(Object.assign(new Error('not found'), { code: 'ENOENT' }))).toBe(
      false,
    );
    expect(isDeadTerminalError({ code: 'EACCES' })).toBe(false);
  });

  it('returns false when code is undefined', () => {
    expect(isDeadTerminalError({ code: undefined })).toBe(false);
  });
});

describe('ignoreDeadTerminalErrorsDuringExit', () => {
  const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });
  const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' });

  it('swallows dead-terminal errors and rethrows anything else when it is the only listener', () => {
    const stream = new EventEmitter();
    ignoreDeadTerminalErrorsDuringExit([stream]);

    expect(() => stream.emit('error', eio)).not.toThrow();
    expect(() => stream.emit('error', enoent)).toThrow(enoent);
  });

  it('leaves other errors to listeners that were already handling them', () => {
    const stream = new EventEmitter();
    const seen: unknown[] = [];
    stream.on('error', (error: unknown) => {
      seen.push(error);
    });
    ignoreDeadTerminalErrorsDuringExit([stream]);

    expect(() => stream.emit('error', enoent)).not.toThrow();
    expect(seen).toEqual([enoent]);
  });

  it('installs a single listener per stream however often it is called', () => {
    const stream = new EventEmitter();
    const release = ignoreDeadTerminalErrorsDuringExit([stream]);
    const releaseAgain = ignoreDeadTerminalErrorsDuringExit([stream, stream]);

    expect(stream.listenerCount('error')).toBe(1);
    releaseAgain();
    expect(stream.listenerCount('error')).toBe(1);
    release();
    expect(stream.listenerCount('error')).toBe(0);
  });

  it('removes its listeners when released so the streams can be guarded again', () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const release = ignoreDeadTerminalErrorsDuringExit([stdout, stderr]);
    release();
    release();

    expect(stdout.listenerCount('error')).toBe(0);
    expect(stderr.listenerCount('error')).toBe(0);
    expect(() => stdout.emit('error', eio)).toThrow(eio);

    const releaseAgain = ignoreDeadTerminalErrorsDuringExit([stdout]);
    expect(() => stdout.emit('error', eio)).not.toThrow();
    releaseAgain();
  });
});
