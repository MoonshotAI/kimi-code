import { expect, test } from 'vitest';

import { Error2, ErrorCodes, EnvironmentError, KapError, toKapError } from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

test('an engine error becomes a protocol error with the matching code', () => {
  const mapped = toKapError(new Error2(ErrorCodes.AGENT_NOT_FOUND, 'agent a1 does not exist', { details: { agentId: 'a1' } }));

  expect(mapped).toBeInstanceOf(KapError);
  expect(mapped).toMatchObject({ code: ErrorCode.SESSION_NOT_FOUND, message: 'agent a1 does not exist', details: undefined });
});

test('details travel only for the codes clients are meant to read', () => {
  const details = { holder: 'another process' };

  expect(toKapError(new Error2(ErrorCodes.SESSION_OCCUPIED, 'session is occupied', { details }))).toMatchObject({
    code: ErrorCode.SESSION_OCCUPIED,
    details,
  });
});

test('an environment failure is reported with its protocol code', () => {
  expect(toKapError(new EnvironmentError('environment.conflict', 'environment is busy'))).toMatchObject({
    code: ErrorCode.SESSION_BUSY,
    message: 'environment is busy',
  });
  expect(toKapError(new EnvironmentError('environment.not_found', 'no such environment'))).toMatchObject({
    code: ErrorCode.ENVIRONMENT_NOT_FOUND,
  });
});

test('anything without a protocol code is passed through untouched', () => {
  const unexpected = new Error('boom');
  const unmapped = new Error2(ErrorCodes.NOT_IMPLEMENTED, 'not yet');
  const already = new KapError(ErrorCode.PROMPT_NOT_FOUND, 'prompt p1 is not queued');

  expect(toKapError(unexpected)).toBe(unexpected);
  expect(toKapError(unmapped)).toBe(unmapped);
  expect(toKapError(already)).toBe(already);
});
