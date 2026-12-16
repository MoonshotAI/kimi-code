import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  Error2,
  ErrorCodes,
  IBootstrapService,
  ISessionContext,
  ISessionManager,
  newMessageId,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import { sessionDirOf } from '@moonshot-ai/agent-core-v2/project/sessionLifecycle/internal/addressing';
import { replaceFile } from '@moonshot-ai/core/utils/fs';
import { z } from 'zod';

import { promptItemSchema, promptSubmitResultSchema, type PromptSubmission } from '../protocol/rest-prompt';
import { activateSkillResultSchema, type ActivateSkillRequest } from '../protocol/rest-skill';

type PromptRequest =
  | { route: 'prompts' | 'steer'; body: PromptSubmission }
  | { route: 'skills'; tail: string; body: ActivateSkillRequest };

export interface PromptHandOff {
  readonly handOff: () => boolean;
  readonly reopenHandOff: () => void;
  readonly enqueued: () => void;
}

export const UNSTOPPABLE_HAND_OFF: PromptHandOff = { handOff: () => false, reopenHandOff: () => {}, enqueued: () => {} };

interface InFlight {
  readonly fingerprint: string;
  readonly response: Promise<unknown>;
  stop(): boolean;
}

const inFlight = new WeakMap<Scope, Map<string, InFlight>>();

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
  const response = claimPromptReceipt(core, sessionId, promptId, fingerprint, request).then(async (claim) => {
    if ('replay' in claim) return claim.replay;
    let result: unknown;
    try {
      result = await submit({
        id: promptId,
        handOff: () => { handedOff = true; return stopped; },
        reopenHandOff: () => { handedOff = false; },
        enqueued: () => { enqueued = true; },
      });
    } catch (error) {
      if (!enqueued) await claim.release();
      throw error;
    }
    await claim.commit(result);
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
  | { readonly replay: unknown }
  | { commit(response: unknown): Promise<void>; release(): Promise<void> };

const storedReceipt = z.object({
  fingerprint: z.string(),
  result: z.record(z.string(), z.unknown()).optional(),
  echoContent: z.boolean().optional(),
  echoMetadata: z.boolean().optional(),
});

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
    await writeFile(file, JSON.stringify({ fingerprint }), options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return { replay: await replayReceipt(file, promptId, fingerprint, request) };
  }
  return {
    async commit(response) {
      const result = { ...response as Record<string, unknown> };
      const echoContent = request.route !== 'skills' && JSON.stringify(result['content']) === JSON.stringify(request.body.content);
      const echoMetadata = result['metadata'] !== undefined && JSON.stringify(result['metadata']) === JSON.stringify(request.body.metadata);
      if (echoContent) delete result['content'];
      if (echoMetadata) delete result['metadata'];
      const tmp = file + '.' + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify({ fingerprint, result, echoContent, echoMetadata }), options);
        await replaceFile(tmp, file);
      } catch (error) {
        await unlink(tmp).catch(() => {});
        throw error;
      }
    },
    release: () => unlink(file),
  };
}

async function replayReceipt(file: string, promptId: string, fingerprint: string, request: PromptRequest): Promise<unknown> {
  const bytes = await readFile(file, 'utf8');
  let stored: z.infer<typeof storedReceipt>;
  try {
    stored = storedReceipt.parse(JSON.parse(bytes));
  } catch (cause) {
    throw new Error('Cannot read the saved prompt receipt. Check the session before sending again.', { cause });
  }
  if (stored.fingerprint !== fingerprint) throw promptIdConflict(promptId);
  if (!stored.result) throw new Error('Prompt submission outcome is unknown. Check the session before sending again.');
  if (request.route === 'skills') return activateSkillResultSchema.parse(stored.result);
  const schema = request.route === 'steer' ? promptItemSchema : promptSubmitResultSchema;
  const replay = schema.parse({
    ...stored.result,
    ...(stored.echoContent ? { content: request.body.content } : {}),
    ...(stored.echoMetadata ? { metadata: request.body.metadata } : {}),
  });
  if (replay.prompt_id !== promptId) throw new Error('Unexpected prompt receipt ID');
  return replay;
}
