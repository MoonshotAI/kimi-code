import { createHash } from 'node:crypto';

import { newMessageId } from '#/agent/contextMemory/messageId';
import { Error2, ErrorCodes } from '#/errors';

export interface PromptAttempt {
  readonly id: string;
  readonly earlier?: Promise<unknown>;
  enqueued(): void;
  succeed(response: unknown): void;
  fail(error: unknown): void;
}

interface PromptAttemptRecord {
  readonly fingerprint: string;
  readonly response: Promise<unknown>;
  settled: boolean;
}

const PROMPT_ATTEMPTS_PER_SESSION = 256;
const promptAttempts = new Map<string, Map<string, PromptAttemptRecord>>();

const UNTRACKED_ATTEMPT = { enqueued: () => {}, succeed: () => {}, fail: () => {} };

export function beginPromptAttempt(
  sessionId: string,
  promptId: string | undefined,
  request: unknown,
): PromptAttempt {
  if (promptId === undefined) return { id: newMessageId(), ...UNTRACKED_ATTEMPT };
  if (promptId.length === 0) throw new Error2(ErrorCodes.REQUEST_INVALID, 'prompt_id must not be empty');
  let attempts = promptAttempts.get(sessionId);
  if (attempts === undefined) {
    attempts = new Map();
    promptAttempts.set(sessionId, attempts);
  }
  const fingerprint = createHash('sha256').update(canonicalJson(request)).digest('hex');
  const earlier = attempts.get(promptId);
  if (earlier !== undefined) {
    if (earlier.fingerprint !== fingerprint) {
      throw new Error2(ErrorCodes.PROMPT_ID_CONFLICT, `prompt_id '${promptId}' is already used by a different request`);
    }
    return { id: promptId, earlier: earlier.response, ...UNTRACKED_ATTEMPT };
  }
  let resolve!: (response: unknown) => void;
  let reject!: (error: unknown) => void;
  const response = new Promise<unknown>((settleOk, settleError) => {
    resolve = settleOk;
    reject = settleError;
  });
  const record: PromptAttemptRecord = { fingerprint, response, settled: false };
  const settle = (): void => {
    record.settled = true;
  };
  response.then(settle, settle);
  attempts.set(promptId, record);
  for (const [oldest, candidate] of attempts) {
    if (attempts.size <= PROMPT_ATTEMPTS_PER_SESSION) break;
    if (candidate.settled) attempts.delete(oldest);
  }
  let enqueued = false;
  return {
    id: promptId,
    enqueued: () => {
      enqueued = true;
    },
    succeed: resolve,
    fail: (error) => {
      if (!enqueued && attempts.get(promptId)?.response === response) {
        attempts.delete(promptId);
        if (attempts.size === 0 && promptAttempts.get(sessionId) === attempts) promptAttempts.delete(sessionId);
      }
      reject(error);
    },
  };
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field !== null && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field,
  );
}

export function forgetPromptAttempts(sessionId: string): void {
  promptAttempts.delete(sessionId);
}
