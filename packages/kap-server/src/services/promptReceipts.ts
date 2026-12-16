import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  Error2,
  ErrorCodes,
  IAgentLoopService,
  IBootstrapService,
  ISessionContext,
  ISessionManager,
  IWireService,
  MAIN_AGENT_ID,
  getOrRestoreAgent,
  hasRecordedPrompt,
  resumeSessionById,
  newMessageId,
  type IAgentScopeHandle,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { sessionDirOf } from '@moonshot-ai/agent-core-v2/project/sessionLifecycle/internal/addressing';
import { replaceFile } from '@moonshot-ai/core/utils/fs';
import { z } from 'zod';

import { ErrorCode } from '../protocol/error-codes';
import { ProtocolError } from '../transport/errors';
import { promptItemSchema, promptSubmitResultSchema, type PromptSubmission } from '../protocol/rest-prompt';
import { activateSkillResultSchema, type ActivateSkillRequest } from '../protocol/rest-skill';

type PromptRequest =
  | { route: 'prompts' | 'steer'; body: PromptSubmission }
  | { route: 'skills'; tail: string; body: ActivateSkillRequest };

export interface PromptHandOff {
  readonly handOff: () => boolean;
  readonly reopenHandOff: () => void;
  readonly enqueued: (delivery?: 'queue' | 'turn' | 'steer') => void;
}

export const UNSTOPPABLE_HAND_OFF: PromptHandOff = { handOff: () => false, reopenHandOff: () => {}, enqueued: () => {} };

interface InFlight {
  readonly fingerprint: string;
  readonly response: Promise<unknown>;
  stop(): boolean;
}

const inFlight = new WeakMap<Scope, Map<string, InFlight>>();

function unknownOutcome(message: string, cause?: unknown): ProtocolError {
  const error = new ProtocolError(ErrorCode.INTERNAL_ERROR, message, { reason: 'prompt_outcome_unknown' });
  if (cause !== undefined) error.cause = cause;
  return error;
}

function knowsPrompt(agent: IAgentScopeHandle, promptId: string): boolean {
  return agent.accessor.get(IAgentLoopService).promptSnapshot(promptId) !== undefined ||
    hasRecordedPrompt(agent.accessor.get(IWireService), promptId);
}

export function assertNewPrompt(agent: IAgentScopeHandle, promptId: string): void {
  if (knowsPrompt(agent, promptId)) {
    throw unknownOutcome('This prompt was already submitted but its receipt is unavailable. Check the session before sending again.');
  }
}

async function checkQueueOutcome(core: Scope, sessionId: string, promptId: string, request: PromptRequest): Promise<void> {
  const session = await resumeSessionById(core.accessor, sessionId);
  const agentId = request.route === 'skills' ? MAIN_AGENT_ID : request.body.agent_id ?? MAIN_AGENT_ID;
  const agent = session && await getOrRestoreAgent(session, agentId);
  if (!agent || !knowsPrompt(agent, promptId)) {
    throw unknownOutcome('The queued prompt is no longer tracked. Check the conversation and affected files before sending again.');
  }
}

export function stopBeforeHandOff(core: Scope, sessionId: string, promptId: string): boolean {
  return inFlight.get(core)?.get(JSON.stringify([sessionId, promptId]))?.stop() ?? false;
}

export async function submitPromptOnce(
  core: Scope,
  sessionId: string,
  promptId: string | undefined,
  request: PromptRequest,
  submit: (attempt: PromptHandOff & { id: string }) => Promise<unknown>,
): Promise<unknown> {
  if (promptId === undefined) return submit({ id: newMessageId(), ...UNSTOPPABLE_HAND_OFF });
  if (promptId.length === 0) throw new Error2(ErrorCodes.REQUEST_INVALID, 'prompt_id must not be empty');
  const key = JSON.stringify([sessionId, promptId]);
  const fingerprint = createHash('sha256').update(canonicalJson(request)).digest('hex');
  const attempts = inFlight.get(core) ?? new Map<string, InFlight>();
  inFlight.set(core, attempts);
  const earlier = attempts.get(key);
  if (earlier) {
    if (earlier.fingerprint !== fingerprint) throw promptIdConflict(promptId);
    return earlier.response;
  }

  let stopped = false;
  let handedOff = false;
  let enqueued = false;
  let queued = false;
  const response = claimPromptReceipt(core, sessionId, promptId, fingerprint, request).then(async (claim) => {
    if ('replay' in claim) {
      if (claim.queued) await checkQueueOutcome(core, sessionId, promptId, request);
      return claim.replay;
    }
    let result: unknown;
    try {
      result = await submit({
        id: promptId,
        handOff: () => { handedOff = true; return stopped; },
        reopenHandOff: () => { handedOff = false; },
        enqueued: (delivery) => {
          enqueued = true;
          queued = delivery === 'queue';
        },
      });
    } catch (error) {
      if (!enqueued) await claim.release();
      throw error;
    }
    try {
      await claim.commit(result, queued);
    } catch (cause) {
      throw unknownOutcome('Could not save the prompt receipt. Check the session before sending again.', cause);
    }
    return result;
  });
  attempts.set(key, {
    fingerprint,
    response,
    stop: () => {
      if (request.route !== 'prompts' || handedOff) return false;
      stopped = true;
      return true;
    },
  });
  try {
    return await response;
  } finally {
    attempts.delete(key);
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field !== null && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : field,
  );
}

type PromptReceipt =
  | { readonly replay: unknown; readonly queued: boolean }
  | { commit(response: unknown, queued: boolean): Promise<void>; release(): Promise<void> };

const storedReceipt = z.object({
  checksum: z.string(),
  queued: z.boolean().optional(),
  fingerprint: z.string(),
  result: z.record(z.string(), z.unknown()).optional(),
  echoContent: z.boolean().optional(),
  echoMetadata: z.boolean().optional(),
});

function encodeReceipt(key: string, value: Omit<z.infer<typeof storedReceipt>, 'checksum'>): string {
  return JSON.stringify({ ...value, checksum: receiptChecksum(key, value) });
}

function receiptChecksum(key: string, value: Omit<z.infer<typeof storedReceipt>, 'checksum'>): string {
  return createHash('sha256').update(key).update(canonicalJson(value)).digest('hex');
}

function promptIdConflict(id: string): Error2 {
  return new Error2(ErrorCodes.PROMPT_ID_CONFLICT, `prompt_id '${id}' is already used by a different request`);
}

async function sessionDirectory(core: Scope, sessionId: string): Promise<string> {
  const sessions = core.accessor.get(ISessionManager);
  const live = sessions.get(sessionId);
  if (live) return live.accessor.get(ISessionContext).sessionDir;
  const summary = await sessions.status(sessionId);
  if (!summary) throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
  const bootstrap = core.accessor.get(IBootstrapService);
  return sessionDirOf(bootstrap.homeDir, join(bootstrap.scope('sessions'), summary.projectId), summary.id);
}

async function claimPromptReceipt(
  core: Scope,
  sessionId: string,
  promptId: string,
  fingerprint: string,
  request: PromptRequest,
): Promise<PromptReceipt> {
  const dir = join(await sessionDirectory(core, sessionId), 'kap-receipts');
  const key = createHash('sha256').update(JSON.stringify([sessionId, promptId])).digest('hex');
  const file = join(dir, key + '.json');
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(dir)).isDirectory()) throw error;
  }
  const options = { flag: 'wx', mode: 0o600, flush: true };
  try {
    await writeFile(file, encodeReceipt(key, { fingerprint }), options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return replayReceipt(file, key, promptId, fingerprint, request);
  }
  return {
    async commit(response, queued) {
      const result = { ...response as Record<string, unknown> };
      const echoContent = request.route !== 'skills' && JSON.stringify(result['content']) === JSON.stringify(request.body.content);
      const echoMetadata = result['metadata'] !== undefined && JSON.stringify(result['metadata']) === JSON.stringify(request.body.metadata);
      if (echoContent) delete result['content'];
      if (echoMetadata) delete result['metadata'];
      const tmp = file + '.' + randomUUID();
      try {
        await writeFile(tmp, encodeReceipt(key, { fingerprint, result, echoContent, echoMetadata, queued }), options);
        await replaceFile(tmp, file);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
    },
    release: () => unlink(file),
  };
}

async function replayReceipt(file: string, key: string, promptId: string, fingerprint: string, request: PromptRequest): Promise<PromptReceipt> {
  let stored: z.infer<typeof storedReceipt>;
  try {
    stored = storedReceipt.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (cause) {
    throw unknownOutcome('Cannot read the saved prompt receipt. Check the session before sending again.', cause);
  }
  const { checksum, ...payload } = stored;
  if (receiptChecksum(key, payload) !== checksum) throw unknownOutcome('The prompt receipt does not match its session or contents. Check the session before sending again.');
  if (stored.fingerprint !== fingerprint) throw promptIdConflict(promptId);
  if (!stored.result) throw unknownOutcome('Prompt submission outcome is unknown. Check the session before sending again.');
  if (request.route === 'skills') return { replay: activateSkillResultSchema.parse(stored.result), queued: false };
  const schema = request.route === 'steer' ? promptItemSchema : promptSubmitResultSchema;
  const replay = schema.parse({
    ...stored.result,
    ...(stored.echoContent ? { content: request.body.content } : {}),
    ...(stored.echoMetadata ? { metadata: request.body.metadata } : {}),
  });
  if (replay.prompt_id !== promptId) throw new Error('Unexpected prompt receipt ID');
  return { replay, queued: stored.queued === true };
}
