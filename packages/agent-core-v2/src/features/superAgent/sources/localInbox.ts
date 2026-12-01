import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { Addressed, Trigger } from '../core/model';
import {
  cursorSeen,
  nextSeen,
  optionalConfigString,
  sourceConfigRecord,
  triggerId,
  SourceConfigError,
  SourceSendError,
  SOURCE_SEEN_LIMIT,
  type SourceContext,
  type SourceIssue,
  type SourceKind,
  type SourceMessage,
  type SourcePollResult,
  type SourceSendResult,
} from './kind';

export const LOCAL_INBOX_TYPE = 'local-inbox';
export const LOCAL_INBOX_TITLE = 'Local inbox';
export const LOCAL_INBOX_DIR = 'inbox';
export const LOCAL_INBOX_PROCESSED_DIR = 'processed';
export const LOCAL_INBOX_FAILED_DIR = 'failed';
export const LOCAL_INBOX_OUTBOX_DIR = 'outbox';
export const LOCAL_INBOX_OUTBOX_SUFFIX = '.json';

export type LocalInboxConfig = {
  readonly dir: string;
  readonly seenLimit: number;
};

export type LocalInboxCursor = {
  readonly seen?: readonly string[];
};

export type LocalInboxActor = {
  readonly id: string;
  readonly name?: string;
};

export type LocalInboxRequest = {
  readonly actor: LocalInboxActor;
  readonly text: string;
  readonly threadKey?: string;
  readonly externalId?: string;
  readonly addressed?: Addressed | false;
};

class MalformedInboxRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedInboxRequest';
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function localInboxConfig(raw: unknown): LocalInboxConfig {
  const config = sourceConfigRecord(raw, LOCAL_INBOX_TYPE);
  const dir = optionalConfigString(config, 'dir', LOCAL_INBOX_TYPE);
  if (dir === undefined) {
    throw new SourceConfigError('local-inbox source config requires a non-empty "dir"');
  }
  const seenLimit = config['seenLimit'];
  if (seenLimit !== undefined) {
    if (typeof seenLimit !== 'number' || !Number.isSafeInteger(seenLimit) || seenLimit <= 0) {
      throw new SourceConfigError('local-inbox config "seenLimit" must be a positive integer');
    }
  }
  return { dir, seenLimit: typeof seenLimit === 'number' ? seenLimit : SOURCE_SEEN_LIMIT };
}

function parseActor(raw: unknown): LocalInboxActor {
  if (!isRecord(raw)) throw new MalformedInboxRequest('"actor" must be an object');
  const id = raw['id'];
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new MalformedInboxRequest('"actor.id" must be a non-empty string');
  }
  const name = raw['name'];
  if (name !== undefined && typeof name !== 'string') {
    throw new MalformedInboxRequest('"actor.name" must be a string when present');
  }
  return {
    id: id.trim(),
    ...(typeof name === 'string' && name.trim().length > 0 ? { name: name.trim() } : {}),
  };
}

function parseAddressed(raw: unknown): Addressed | false | undefined {
  if (raw === undefined) return undefined;
  if (raw === false || raw === 'mention' || raw === 'direct') return raw;
  throw new MalformedInboxRequest('"addressed" must be false, "mention" or "direct"');
}

export function parseLocalInboxRequest(raw: unknown): LocalInboxRequest {
  if (!isRecord(raw)) throw new MalformedInboxRequest('the request must be a JSON object');
  const text = raw['text'];
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new MalformedInboxRequest('"text" must be a non-empty string');
  }
  const threadKey = raw['threadKey'];
  if (threadKey !== undefined && (typeof threadKey !== 'string' || threadKey.trim().length === 0)) {
    throw new MalformedInboxRequest('"threadKey" must be a non-empty string when present');
  }
  const externalId = raw['externalId'];
  if (
    externalId !== undefined &&
    (typeof externalId !== 'string' || externalId.trim().length === 0)
  ) {
    throw new MalformedInboxRequest('"externalId" must be a non-empty string when present');
  }
  const addressed = parseAddressed(raw['addressed']);
  return {
    actor: parseActor(raw['actor']),
    text,
    ...(typeof threadKey === 'string' ? { threadKey: threadKey.trim() } : {}),
    ...(typeof externalId === 'string' ? { externalId: externalId.trim() } : {}),
    ...(addressed === undefined ? {} : { addressed }),
  };
}

export function localInboxTrigger(
  request: LocalInboxRequest,
  instanceId: string,
  fileName: string,
  now: number,
): Trigger {
  const externalId = request.externalId ?? `inbox:${fileName}`;
  return {
    id: triggerId(instanceId, externalId),
    source: instanceId,
    externalId,
    threadKey: request.threadKey ?? `inbox:${fileName}`,
    actor: {
      source: instanceId,
      id: request.actor.id,
      ...(request.actor.name === undefined ? {} : { name: request.actor.name }),
    },
    human: true,
    addressed: request.addressed ?? 'direct',
    body: request.text,
    receivedAt: now,
    meta: { file: fileName },
  };
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function uniqueTarget(dir: string, name: string, now: number): Promise<string> {
  const direct = join(dir, name);
  if (!(await exists(direct))) return direct;
  const stem = name.toLowerCase().endsWith('.json') ? name.slice(0, -'.json'.length) : name;
  for (let counter = 0; ; counter += 1) {
    const suffix = counter === 0 ? '' : `-${String(counter)}`;
    const candidate = join(dir, `${stem}.${String(now)}${suffix}.json`);
    if (!(await exists(candidate))) return candidate;
  }
}

async function moveFile(
  sourceDir: string,
  targetDir: string,
  name: string,
  now: number,
  stage: 'processed' | 'failed',
  issues: SourceIssue[],
): Promise<void> {
  try {
    const target = await uniqueTarget(targetDir, name, now);
    await rename(join(sourceDir, name), target);
  } catch (error) {
    issues.push({
      key: `${LOCAL_INBOX_TYPE}:${stage}:${name}`,
      detail: `could not move ${name} to ${stage}: ${messageOf(error)}`,
    });
  }
}

async function inboxFiles(inboxDir: string): Promise<readonly string[]> {
  const entries = await readdir(inboxDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
    .map((entry) => entry.name)
    .toSorted();
}

async function pollLocalInbox(context: SourceContext): Promise<SourcePollResult> {
  const config = localInboxConfig(context.config);
  const inboxDir = join(config.dir, LOCAL_INBOX_DIR);
  const processedDir = join(config.dir, LOCAL_INBOX_PROCESSED_DIR);
  const failedDir = join(config.dir, LOCAL_INBOX_FAILED_DIR);
  await mkdir(inboxDir, { recursive: true });
  await mkdir(processedDir, { recursive: true });
  await mkdir(failedDir, { recursive: true });

  const previous = cursorSeen(context.cursor);
  const seen = new Set(previous);
  const triggers: Trigger[] = [];
  const emitted: string[] = [];
  const issues: SourceIssue[] = [];
  const pending: string[] = [];

  for (const name of await inboxFiles(inboxDir)) {
    const path = join(inboxDir, name);
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      issues.push({
        key: `${LOCAL_INBOX_TYPE}:read:${name}`,
        detail: `could not read ${name}: ${messageOf(error)}`,
      });
      continue;
    }
    let request: LocalInboxRequest;
    try {
      request = parseLocalInboxRequest(JSON.parse(text) as unknown);
    } catch (error) {
      const parsed = error instanceof SyntaxError ? 'invalid JSON' : messageOf(error);
      issues.push({ key: `${LOCAL_INBOX_TYPE}:malformed:${name}`, detail: `${name}: ${parsed}` });
      await moveFile(inboxDir, failedDir, name, context.now, 'failed', issues);
      continue;
    }
    const externalId = request.externalId ?? `inbox:${name}`;
    if (!seen.has(externalId)) {
      seen.add(externalId);
      triggers.push(localInboxTrigger(request, context.instanceId, name, context.now));
      emitted.push(externalId);
    }
    pending.push(name);
  }

  const ack =
    pending.length === 0
      ? undefined
      : async (): Promise<void> => {
          const failures: string[] = [];
          for (const name of pending) {
            try {
              const target = await uniqueTarget(processedDir, name, context.now);
              await rename(join(inboxDir, name), target);
            } catch (error) {
              failures.push(`${name}: ${messageOf(error)}`);
            }
          }
          if (failures.length > 0) {
            throw new Error(`could not move ${failures.join(', ')} to processed`);
          }
        };

  const cursor: LocalInboxCursor = {
    seen: nextSeen(previous, emitted, config.seenLimit),
  };
  return {
    triggers,
    cursor,
    issues,
    ...(ack === undefined ? {} : { ack }),
    polledAt: context.now,
  };
}

async function sendLocalInbox(
  context: SourceContext,
  message: SourceMessage,
): Promise<SourceSendResult> {
  const config = localInboxConfig(context.config);
  const body = message.body.trim();
  if (body.length === 0) {
    throw new SourceSendError('the local inbox reply body is empty', { retryable: false });
  }
  const digest = createHash('sha256').update(message.idempotencyKey, 'utf8').digest('hex');
  const outboxDir = join(config.dir, LOCAL_INBOX_OUTBOX_DIR);
  const target = join(outboxDir, `${digest}${LOCAL_INBOX_OUTBOX_SUFFIX}`);
  const externalId = `outbox:${digest}`;
  if (await exists(target)) return { externalId, duplicate: true, at: context.now };
  const record = {
    idempotencyKey: message.idempotencyKey,
    threadKey: message.threadKey,
    body,
    at: context.now,
  };
  let temp: string | undefined;
  try {
    await mkdir(outboxDir, { recursive: true });
    temp = join(outboxDir, `${digest}.tmp-${randomUUID()}`);
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    const cleanup =
      temp === undefined
        ? ''
        : await rm(temp, { force: true }).then(
            () => '',
            (cleanupError: unknown) => `; removing ${temp} also failed: ${messageOf(cleanupError)}`,
          );
    throw new SourceSendError(
      `writing the local inbox reply ${target} failed: ${messageOf(error)}${cleanup}`,
      { retryable: true },
    );
  }
  return { externalId, duplicate: false, at: context.now };
}

export const localInboxSource: SourceKind = {
  type: LOCAL_INBOX_TYPE,
  title: LOCAL_INBOX_TITLE,
  parseConfig: (raw: unknown) => {
    const config = localInboxConfig(raw);
    return { dir: config.dir, seenLimit: config.seenLimit };
  },
  poll: pollLocalInbox,
  send: sendLocalInbox,
};
