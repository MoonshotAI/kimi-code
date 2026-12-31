import { appendFileSync } from 'node:fs';

import { createFakeModel, say, type FakeModel, type PromptCacheEntry, type ViewMessage } from '@moonshot-ai/testkit/model';
import { expect } from 'vitest';

import type { TestModelEndpoint } from './model-endpoint';

const CLIENT_METADATA_HEADER = 'x-msh-client-metadata';
const AS_MAIN_REQUEST = JSON.stringify({ agent_role: 'main' });
const JUDGE_REPLY = 'Judged.';
const REPORT_FILE_ENV = 'RESUME_CHECK_REPORT_FILE';
const TWIN_DEADLINE_MS = 5_000;
const TAIL_EXCERPT_CHARS = 240;

export const RESUME_CHECK_PROMPT = 'Continue after the resume.';
export const RESUMED_AGENT_COMPACTED = 'Only the resumed agent ran a compaction before that request.';
export const RESUME_CHECK_REPLY = 'Resumed.';

export type SentRole = 'main' | 'btw' | 'other';

export interface SentRequest {
  readonly index: number;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly role: SentRole;
  rejected: boolean;
}

export class SentRequestLog implements TestModelEndpoint {
  readonly sent: SentRequest[] = [];
  private target: TestModelEndpoint;

  constructor(private readonly original: TestModelEndpoint) {
    this.target = original;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const sent = sentRequestOf(this.sent.length, input, init);
    this.sent.push(sent);
    try {
      const response = await this.target.fetch(input, init);
      if (response.status >= 400) sent.rejected = true;
      return response;
    } catch (error) {
      sent.rejected = true;
      throw error;
    }
  };

  redirect(target: TestModelEndpoint | undefined): void {
    this.target = target ?? this.original;
  }

  lastMain(): SentRequest | undefined {
    return this.sent.findLast((request) => request.role === 'main' && !request.rejected);
  }

  firstMainFrom(index: number): SentRequest | undefined {
    return this.sent.find((request) => request.index >= index && request.role === 'main' && !request.rejected);
  }
}

export const parkedEndpoint: TestModelEndpoint = {
  fetch: (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === undefined || signal === null) {
        reject(new Error('the resume check holds every request the live agent sends after its prompt, and this one cannot be aborted'));
        return;
      }
      const rejectWithAbortReason = (): void => {
        reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
      };
      if (signal.aborted) {
        rejectWithAbortReason();
        return;
      }
      signal.addEventListener('abort', rejectWithAbortReason, { once: true });
    }),
};

export class TwinDeadline {
  private readonly expired: Promise<never>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingFor = 'the resume check';

  constructor() {
    this.expired = new Promise<never>((_resolve, reject) => {
      this.timer = setTimeout(() => {
        reject(new Error(`The resume check waited ${String(TWIN_DEADLINE_MS / 1000)} s for ${this.waitingFor}. Something the test left in place may hold it: a hook that waits, a held step, a pending approval or a paused loop. Release it before the agent closes, or call agent.skipResumeCheck(reason).`));
      }, TWIN_DEADLINE_MS);
    });
    this.expired.catch(() => undefined);
  }

  within<T>(waitingFor: string, work: Promise<T>): Promise<T> {
    this.waitingFor = waitingFor;
    return Promise.race([work, this.expired]);
  }

  clear(): void {
    clearTimeout(this.timer);
  }
}

export function createTwinModel(): FakeModel {
  const model = createFakeModel({ checkMessages: false, checkCalls: false, checkRequests: false, checkPromptCache: false, sideReply: RESUME_CHECK_REPLY });
  for (const lane of ['main', 'subagent', 'compaction']) model.lane(lane).unscripted({ reply: say(RESUME_CHECK_REPLY) });
  return model;
}

export async function resumeBreak(baseline: SentRequest, live: SentRequest, resumed: SentRequest): Promise<string | undefined> {
  const [kept, resumedKept] = await Promise.all([keptFrom(baseline, live), keptFrom(baseline, resumed)]);
  if (resumedKept.segments >= kept.segments) return undefined;
  return [
    `The agent resumed from the wire breaks the prompt cache that the live agent keeps: ${resumedKept.change ?? 'its request changed'}.`,
    `The live agent's next request ${keptPhrase(kept.segments)} of its last request (#${String(baseline.index)}); the resumed agent's keeps ${String(resumedKept.segments)}.`,
  ].join(' ');
}

export async function forkBreaks(log: SentRequestLog, forkStarts: readonly number[]): Promise<string[]> {
  const breaks: string[] = [];
  for (const start of forkStarts) {
    const first = log.sent.find((request) => request.index >= start && request.role === 'btw');
    const baseline = log.sent.findLast((request) => request.index < start && request.role === 'main' && !request.rejected);
    const next = log.firstMainFrom(start);
    if (first === undefined || first.rejected || baseline === undefined || next === undefined) continue;
    const [kept, forkKept] = await Promise.all([keptFrom(baseline, next), keptFrom(baseline, first)]);
    if (forkKept.segments >= kept.segments) continue;
    breaks.push([
      `A /btw child does not inherit the history the main agent sent: ${forkKept.change ?? 'its first request changed'}.`,
      `The main agent's next request ${keptPhrase(kept.segments)} of request #${String(baseline.index)}; the child's first request keeps ${String(forkKept.segments)}.`,
    ].join(' '));
  }
  return breaks;
}

export function reportingResumeChecks(): boolean {
  const file = process.env[REPORT_FILE_ENV];
  return file !== undefined && file !== '';
}

export function reportResumeCheck(entry: Readonly<Record<string, unknown>>): void {
  const file = process.env[REPORT_FILE_ENV];
  if (file === undefined || file === '') return;
  const { currentTestName, testPath } = expect.getState();
  appendFileSync(file, `${JSON.stringify({ file: testPath, test: currentTestName, ...entry })}\n`);
}

export interface TailDifference {
  readonly resumed: string;
  readonly live: string;
  readonly firstDifferentMessage?: {
    readonly index: number;
    readonly live: string;
    readonly resumed: string;
  };
}

export async function tailDifference(live: SentRequest, resumed: SentRequest): Promise<TailDifference | undefined> {
  const [resumedKept, liveKept] = await Promise.all([keptFrom(live, resumed), keptFrom(resumed, live)]);
  if (resumedKept.segments === Number.POSITIVE_INFINITY && liveKept.segments === Number.POSITIVE_INFINITY) return undefined;
  const index = firstDifferenceIndex(liveKept.messages, resumedKept.messages);
  return {
    resumed: resumedKept.change ?? 'extends the live request',
    live: liveKept.change ?? 'extends the resumed request',
    ...(index === undefined
      ? {}
      : { firstDifferentMessage: { index, live: excerptOf(liveKept.messages[index]), resumed: excerptOf(resumedKept.messages[index]) } }),
  };
}

function firstDifferenceIndex(live: readonly ViewMessage[], resumed: readonly ViewMessage[]): number | undefined {
  for (let index = 0; index < Math.max(live.length, resumed.length); index += 1) {
    if (JSON.stringify(live[index]) !== JSON.stringify(resumed[index])) return index;
  }
  return undefined;
}

function excerptOf(message: ViewMessage | undefined): string {
  if (message === undefined) return '(no message)';
  const calls = message.calls.map((call) => ` [calls ${call.name}]`).join('');
  return `${message.role}: ${message.text.slice(0, TAIL_EXCERPT_CHARS)}${calls}`;
}

interface Kept {
  readonly segments: number;
  readonly change?: string;
  readonly messages: readonly ViewMessage[];
}

async function keptFrom(baseline: SentRequest, next: SentRequest): Promise<Kept> {
  const judge = createFakeModel({ checkMessages: false, checkCalls: false, checkRequests: false, sideReply: JUDGE_REPLY });
  judge.lane('main').unscripted({ reply: say(JUDGE_REPLY) });
  try {
    await replay(judge, baseline);
    await replay(judge, next);
    const problems = judge.problems();
    if (problems.length > 0) throw new Error(`the resume check could not read requests #${String(baseline.index)} and #${String(next.index)}: ${problems.join('; ')}`);
    const [first, second] = judge.promptCache();
    if (second?.break !== undefined) judge.allowCacheBreak(second.request, 'The resume check compares this break with the live turn.');
    judge.verify();
    return { ...keptOf(first, second), messages: judge.requests('main')[1]?.view.messages ?? [] };
  } finally {
    await judge.close();
  }
}

function keptOf(first: PromptCacheEntry | undefined, second: PromptCacheEntry | undefined): Omit<Kept, 'messages'> {
  if (first === undefined || second === undefined) throw new Error('the resume check found no prompt cache entry for a replayed request');
  if (second.baseline === undefined) {
    return {
      segments: 0,
      change: `it starts another prompt cache (protocol ${first.protocol} → ${second.protocol}, prompt cache key ${String(first.cacheKey)} → ${String(second.cacheKey)}, model ${String(first.model)} → ${String(second.model)})`,
    };
  }
  if (second.break === undefined) return { segments: Number.POSITIVE_INFINITY };
  return { segments: second.break.index, change: second.break.detail };
}

async function replay(judge: FakeModel, request: SentRequest): Promise<void> {
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name !== 'content-length'));
  const response = await judge.fetch(request.url, {
    method: 'POST',
    headers: { ...headers, [CLIENT_METADATA_HEADER]: AS_MAIN_REQUEST },
    body: request.body,
  });
  await response.text();
}

export function turnEndOf(events: readonly unknown[]): string {
  const last = recordOf(events.findLast(isTurnEnded));
  const args = recordOf(last?.['args']);
  if (last?.['type'] === '[wire]') {
    const reason = typeof args?.['reason'] === 'string' ? args['reason'] : 'without a reason';
    const error = recordOf(args?.['error']);
    const message = error?.['message'] ?? error?.['code'];
    return typeof message === 'string' && message !== '' ? `${reason} (${message})` : reason;
  }
  const event = recordOf(args?.['event']);
  const outcome = recordOf(event?.['outcome']);
  const type = outcome?.['type'];
  const reason = type === 'done'
    ? 'completed'
    : type === 'aborted'
      ? 'cancelled'
      : type === 'blocked'
        ? (recordOf(outcome?.['cause'])?.['reason'] === 'blocked' ? 'blocked' : 'failed')
        : type === 'failed'
          ? 'failed'
          : 'without a reason';
  const cause = recordOf(outcome?.['cause']);
  const failure = recordOf(outcome?.['error']) ?? recordOf(cause?.['error']);
  const message = failure?.['message'] ?? cause?.['message'] ?? failure?.['code'];
  return typeof message === 'string' && message !== '' ? `${reason} (${message})` : reason;
}

function isTurnEnded(entry: unknown): boolean {
  const record = recordOf(entry);
  if (record?.['type'] === '[wire]') return record['event'] === 'turn.ended';
  if (record?.['type'] !== '[rpc]' || record['event'] !== 'agent.loop.event') return false;
  const args = recordOf(record['args']);
  return recordOf(args?.['event'])?.['type'] === 'turn.ended';
}

function keptPhrase(segments: number): string {
  return segments === Number.POSITIVE_INFINITY ? 'keeps every segment' : `keeps ${String(segments)} segments`;
}

function sentRequestOf(index: number, input: Parameters<typeof fetch>[0], init: RequestInit | undefined): SentRequest {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const body = bodyText(init?.body);
  return {
    index,
    url: input instanceof Request ? input.url : input.toString(),
    headers: Object.fromEntries(headers),
    body,
    role: roleOf(headers.get(CLIENT_METADATA_HEADER), body),
    rejected: false,
  };
}

function bodyText(body: RequestInit['body']): string {
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
  return '';
}

function roleOf(metadataHeader: string | null, body: string): SentRole {
  const metadata = parsedObject(metadataHeader);
  if (metadata === undefined) return hasTools(body) ? 'main' : 'other';
  if (metadata['step_reason'] === 'compact') return 'other';
  const agentRole = metadata['agent_role'];
  if (agentRole === undefined || agentRole === 'main') return 'main';
  return agentRole === 'btw' ? 'btw' : 'other';
}

function hasTools(body: string): boolean {
  const tools = parsedObject(body)?.['tools'];
  return Array.isArray(tools) && tools.length > 0;
}

function parsedObject(text: string | null): Record<string, unknown> | undefined {
  if (text === null || text === '') return undefined;
  try {
    return recordOf(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
