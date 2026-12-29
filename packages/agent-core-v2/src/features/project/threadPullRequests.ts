import { resolve } from 'pathe';

import { Disposable } from '#/_base/di/lifecycle';
import type { PullRequestDetailsLookup, IGitService } from '#/app/git/git';
import { ToolCallStarted, ToolResultEvent } from '#/agent/toolExecutor/toolExecutorEvents';
import type { ISessionEventBus } from '#/app/event/eventBus';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';

import {
  ownFolderOf,
  type ProjectThreadPullRequestLink,
  type ProjectThreadPullRequestState,
  type ProjectThreadPullRequestSummary,
  type ProjectThreadRecord,
} from './projectTypes';

export const MAX_LINKED_PULL_REQUESTS = 20;
export const BRANCH_LINK_MAX_RETRIES = 5;
const ACTIVE_TTL_MS = 60_000;
const TERMINAL_TTL_MS = 10 * 60_000;
const UNAVAILABLE_COOLDOWN_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 30_000;
const MAX_CONCURRENCY = 3;
const MAX_RUNNING_CALLS = 512;
const BACKOFF_STEPS_MS = [60_000, 120_000, 300_000, 600_000] as const;

const GH_PR_COMMAND_RE = /(?:^|[\s;&|(])gh\s+pr\s+(?:create|edit|comment|close|ready|merge)(?=\s|$)/;
const GLAB_MR_CREATE_RE = /(?:^|[\s;&|(])glab\s+mr\s+create(?=\s|$)/;
const GH_PR_CHECKOUT_RE = /(?:^|[\s;&|(])gh\s+pr\s+checkout\s+(\d+)(?=\s|$)/;
const GIT_PUSH_RE = /(?:^|[\s;&|(])git(?:\s+-C\s+\S+)?\s+push(?=\s|$)/;
const RETRY_COMMAND_RE = /(?:^|[\s;&|(])(?:git|gh|glab|curl)(?=\s|$)/;
const URL_CANDIDATE_RE = /https?:\/\/[^\s"'<>]+/gi;
const TRAILING_URL_PUNCTUATION_RE = /[.,;:!?)\]}]+$/;

const OUTPUT_PATH_RE = /^output_path:\s*(.+?)\s*$/m;
const UNAVAILABLE_LOOKUP: PullRequestDetailsLookup = { pullRequest: null, status: 'unavailable' };

export interface ThreadPullRequestTrackerOptions {
  readonly eventBus: Pick<ISessionEventBus, 'subscribe'>;
  readonly git: Pick<IGitService, 'pullRequestDetails' | 'mergeRequestDetails'>;
  readonly fs: Pick<IHostFileSystem, 'readText'>;
  readonly sessionCwd: string;
  readonly getThread: (threadId: string) => ProjectThreadRecord | undefined;
  readonly listThreads: () => readonly ProjectThreadRecord[];
  readonly threadIdOf: (agentId: string) => string | undefined;
  readonly persistLinks: (
    threadId: string,
    links: readonly ProjectThreadPullRequestLink[],
  ) => Promise<void>;
  readonly onDidChange: () => void;
}

interface RunningBashCall {
  readonly command: string;
  readonly cwd?: string;
}

interface PendingBranchLink {
  readonly threadId: string;
  readonly cwd: string;
  remainingRetries: number;
}

interface StatusEntry {
  snapshot?: { readonly title?: string; readonly state: ProjectThreadPullRequestState };
  nextAttemptAt: number;
  failures: number;
}

export function parsePullRequestUrlLink(candidate: string): ProjectThreadPullRequestLink | null {
  const stripped = candidate.trim().replace(TRAILING_URL_PUNCTUATION_RE, '');
  let parsed: URL;
  try {
    parsed = new URL(stripped);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const origin = `${parsed.protocol}//${parsed.host}`;
  const segments = parsed.pathname.split('/').filter((part) => part !== '');
  if (
    segments.length === 4 &&
    segments[2] === 'pull' &&
    isDigits(segments[3]!)
  ) {
    const number = Number(segments[3]);
    if (number <= 0) return null;
    return { url: `${origin}/${segments[0]}/${segments[1]}/pull/${number}`, kind: 'pr', number };
  }
  for (let index = 0; index <= segments.length - 3; index += 1) {
    if (segments[index] !== '-' || segments[index + 1] !== 'merge_requests') continue;
    if (index < 2 || index + 3 !== segments.length) return null;
    const iidText = segments[index + 2]!;
    if (!isDigits(iidText)) return null;
    const number = Number(iidText);
    if (number <= 0) return null;
    const repoPath = `/${segments.slice(0, index).join('/')}`;
    return {
      url: `${origin}${repoPath}/-/merge_requests/${number}`,
      kind: 'mr',
      number,
    };
  }
  return null;
}

export function extractPullRequestLinks(text: string): ProjectThreadPullRequestLink[] {
  const candidates = text.match(URL_CANDIDATE_RE) ?? [];
  const links: ProjectThreadPullRequestLink[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const link = parsePullRequestUrlLink(candidate);
    if (link === null || seen.has(link.url)) continue;
    seen.add(link.url);
    links.push(link);
  }
  return links;
}

function isDigits(value: string): boolean {
  return /^\d+$/.test(value);
}

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!Array.isArray(output)) return '';
  return output
    .map((part) =>
      typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : '',
    )
    .filter((part) => part !== '')
    .join('\n');
}

function linkKeyOf(threadId: string, cwd: string): string {
  return `${threadId}\0${cwd}`;
}

export class ThreadPullRequestTracker extends Disposable {
  private readonly runningBash = new Map<string, RunningBashCall>();
  private readonly pendingBranchLinks = new Map<string, PendingBranchLink>();
  private readonly optimisticLinks = new Map<string, ProjectThreadPullRequestLink[]>();
  private readonly statuses = new Map<string, StatusEntry>();
  private readonly knownLinks = new Map<string, ProjectThreadPullRequestLink>();
  private readonly providerCooldownUntil = new Map<string, number>();
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private readonly inFlight = new Set<string>();
  private active = 0;
  private changeScheduled = false;
  private disposedFlag = false;

  constructor(private readonly opts: ThreadPullRequestTrackerOptions) {
    super();
    this._register(opts.eventBus.subscribe(ToolCallStarted, (event) => this.onToolCallStarted(event)));
    this._register(opts.eventBus.subscribe(ToolResultEvent, (event) => this.onToolResult(event)));
    const timer = setInterval(() => {
      this.refreshDue();
    }, SWEEP_INTERVAL_MS);
    timer.unref?.();
    this._register({ dispose: () => clearInterval(timer) });
  }

  override dispose(): void {
    this.disposedFlag = true;
    this.queue.length = 0;
    this.queued.clear();
    this.runningBash.clear();
    this.pendingBranchLinks.clear();
    super.dispose();
  }

  summariesOf(threadId: string): readonly ProjectThreadPullRequestSummary[] | undefined {
    const links = this.linksOf(threadId);
    if (links.length === 0) return undefined;
    return links.map((link) => {
      const snapshot = this.statuses.get(link.url)?.snapshot;
      return {
        url: link.url,
        kind: link.kind,
        number: link.number,
        ...(snapshot?.title !== undefined ? { title: snapshot.title } : {}),
        state: snapshot?.state ?? null,
      };
    });
  }

  refreshDue(): void {
    if (this.disposedFlag) return;
    const seen = new Set<string>();
    for (const thread of this.opts.listThreads()) {
      for (const link of thread.linkedPullRequests ?? []) {
        this.knownLinks.set(link.url, link);
        if (seen.has(link.url)) continue;
        seen.add(link.url);
        this.schedule(link, false);
      }
    }
    for (const links of this.optimisticLinks.values()) {
      for (const link of links) {
        if (seen.has(link.url)) continue;
        seen.add(link.url);
        this.schedule(link, false);
      }
    }
  }

  private linksOf(threadId: string): ProjectThreadPullRequestLink[] {
    const persisted = this.opts.getThread(threadId)?.linkedPullRequests ?? [];
    const optimistic = this.optimisticLinks.get(threadId) ?? [];
    if (optimistic.length === 0) return persisted.slice(0, MAX_LINKED_PULL_REQUESTS);
    const merged = [...persisted];
    const urls = new Set(persisted.map((link) => link.url));
    for (const link of optimistic) {
      if (urls.has(link.url)) continue;
      urls.add(link.url);
      merged.push(link);
      if (merged.length >= MAX_LINKED_PULL_REQUESTS) break;
    }
    return merged;
  }

  private onToolCallStarted(event: ToolCallStarted): void {
    if (this.disposedFlag || event.name !== 'Bash') return;
    if (this.opts.threadIdOf(event.agentId) === undefined) return;
    const args = event.args as { command?: unknown; cwd?: unknown } | null | undefined;
    if (typeof args?.command !== 'string' || args.command.trim() === '') return;
    const key = `${event.agentId}\0${event.toolCallId}`;
    this.runningBash.delete(key);
    this.runningBash.set(key, {
      command: args.command,
      ...(typeof args.cwd === 'string' ? { cwd: args.cwd } : {}),
    });
    while (this.runningBash.size > MAX_RUNNING_CALLS) {
      const oldest = this.runningBash.keys().next().value;
      if (oldest === undefined) break;
      this.runningBash.delete(oldest);
    }
  }

  private onToolResult(event: ToolResultEvent): void {
    const key = `${event.agentId}\0${event.toolCallId}`;
    const call = this.runningBash.get(key);
    this.runningBash.delete(key);
    if (this.disposedFlag || call === undefined || event.isError === true) return;
    const threadId = this.opts.threadIdOf(event.agentId);
    if (threadId === undefined) return;
    const base = this.cwdOfThread(threadId);
    const cwd = call.cwd === undefined ? base : resolve(base, call.cwd);
    const relevant =
      GH_PR_COMMAND_RE.test(call.command) ||
      GLAB_MR_CREATE_RE.test(call.command) ||
      GH_PR_CHECKOUT_RE.test(call.command) ||
      GIT_PUSH_RE.test(call.command) ||
      this.pendingBranchLinks.has(linkKeyOf(threadId, cwd));
    if (!relevant) return;
    void this.handleBashSuccess(threadId, call.command, cwd, event.output).catch(() => undefined);
  }

  private cwdOfThread(threadId: string): string {
    const thread = this.opts.getThread(threadId);
    return (thread === undefined ? undefined : ownFolderOf(thread.workspace)) ?? this.opts.sessionCwd;
  }

  private async handleBashSuccess(
    threadId: string,
    command: string,
    cwd: string,
    output: unknown,
  ): Promise<void> {
    let text = outputText(output);
    const outputPath = OUTPUT_PATH_RE.exec(text)?.[1];
    if (outputPath !== undefined && outputPath !== '') {
      const full = await this.opts.fs.readText(outputPath).catch(() => '');
      if (full !== '') text = `${full}\n${text}`;
    }
    if (this.disposedFlag) return;

    const isPush = GIT_PUSH_RE.test(command);
    const isMrCreate = GLAB_MR_CREATE_RE.test(command);
    const captured: ProjectThreadPullRequestLink[] = [];
    for (const link of extractPullRequestLinks(text)) {
      if (link.kind === 'pr' && (GH_PR_COMMAND_RE.test(command) || isPush)) captured.push(link);
      if (link.kind === 'mr' && (isMrCreate || isPush)) captured.push(link);
    }

    if (isPush) {
      for (const link of this.linksOf(threadId)) this.schedule(link, true);
      const lookup = (await this.opts.git.pullRequestDetails?.(cwd)) ?? UNAVAILABLE_LOOKUP;
      if (this.disposedFlag) return;
      if (lookup.status === 'found' && lookup.pullRequest !== null) {
        const link = parsePullRequestUrlLink(lookup.pullRequest.url);
        if (link !== null) captured.push({ ...link, kind: 'pr' });
        this.pendingBranchLinks.delete(linkKeyOf(threadId, cwd));
      } else if (lookup.status === 'none' || lookup.status === 'failed') {
        this.pendingBranchLinks.set(linkKeyOf(threadId, cwd), {
          threadId,
          cwd,
          remainingRetries: BRANCH_LINK_MAX_RETRIES,
        });
      }
    }

    const checkout = GH_PR_CHECKOUT_RE.exec(command);
    if (checkout !== null) {
      const lookup = (await this.opts.git.pullRequestDetails?.(cwd, checkout[1]!)) ?? UNAVAILABLE_LOOKUP;
      if (this.disposedFlag) return;
      if (lookup.status === 'found' && lookup.pullRequest !== null) {
        const link = parsePullRequestUrlLink(lookup.pullRequest.url);
        if (link !== null) captured.push({ ...link, kind: 'pr' });
      }
    }

    if (captured.length > 0) await this.bindLinks(threadId, captured);

    if (!isPush && RETRY_COMMAND_RE.test(command)) {
      await this.retryPendingBranchLink(threadId, cwd);
    }
  }

  private async retryPendingBranchLink(threadId: string, cwd: string): Promise<void> {
    const key = linkKeyOf(threadId, cwd);
    const pending = this.pendingBranchLinks.get(key);
    if (pending === undefined || this.disposedFlag) return;
    if (pending.remainingRetries <= 0) {
      this.pendingBranchLinks.delete(key);
      return;
    }
    pending.remainingRetries -= 1;
    const lookup = (await this.opts.git.pullRequestDetails?.(pending.cwd)) ?? UNAVAILABLE_LOOKUP;
    if (this.disposedFlag) return;
    if (lookup.status === 'found' && lookup.pullRequest !== null) {
      this.pendingBranchLinks.delete(key);
      const link = parsePullRequestUrlLink(lookup.pullRequest.url);
      if (link !== null) await this.bindLinks(threadId, [{ ...link, kind: 'pr' }]);
      return;
    }
    if (pending.remainingRetries <= 0) this.pendingBranchLinks.delete(key);
  }

  private async bindLinks(
    threadId: string,
    incoming: readonly ProjectThreadPullRequestLink[],
  ): Promise<void> {
    if (this.disposedFlag || incoming.length === 0) return;
    if (this.opts.getThread(threadId) === undefined) return;
    const current = this.linksOf(threadId);
    const urls = new Set(current.map((link) => link.url));
    const merged = [...current];
    const added: ProjectThreadPullRequestLink[] = [];
    for (const link of incoming) {
      if (urls.has(link.url) || merged.length >= MAX_LINKED_PULL_REQUESTS) continue;
      urls.add(link.url);
      merged.push(link);
      added.push(link);
    }
    for (const link of merged) this.knownLinks.set(link.url, link);
    if (added.length === 0) {
      for (const link of incoming) this.schedule(link, false);
      return;
    }
    this.optimisticLinks.set(threadId, merged);
    for (const link of added) this.schedule(link, true);
    this.emitChange();
    try {
      await this.opts.persistLinks(threadId, merged);
    } finally {
      const persisted = new Set(
        (this.opts.getThread(threadId)?.linkedPullRequests ?? []).map((link) => link.url),
      );
      const remaining = (this.optimisticLinks.get(threadId) ?? []).filter((link) => !persisted.has(link.url));
      if (remaining.length > 0) this.optimisticLinks.set(threadId, remaining);
      else this.optimisticLinks.delete(threadId);
    }
  }

  private isProviderCoolingDown(kind: 'pr' | 'mr'): boolean {
    const provider = kind === 'pr' ? 'gh' : 'glab';
    return (this.providerCooldownUntil.get(provider) ?? 0) > Date.now();
  }

  private schedule(link: ProjectThreadPullRequestLink, force: boolean): void {
    if (this.disposedFlag) return;
    this.knownLinks.set(link.url, link);
    if (this.inFlight.has(link.url) || this.queued.has(link.url)) return;
    if (this.isProviderCoolingDown(link.kind)) return;
    const entry = this.statuses.get(link.url);
    if (!force && entry !== undefined && Date.now() < entry.nextAttemptAt) return;
    this.queued.add(link.url);
    this.queue.push(link.url);
    this.pump();
  }

  private pump(): void {
    while (!this.disposedFlag && this.active < MAX_CONCURRENCY && this.queue.length > 0) {
      const url = this.queue.shift()!;
      this.queued.delete(url);
      const link = this.knownLinks.get(url);
      if (link === undefined) continue;
      if (this.isProviderCoolingDown(link.kind)) continue;
      this.inFlight.add(url);
      this.active += 1;
      void this.fetchStatus(link)
        .catch(() => undefined)
        .finally(() => {
          this.inFlight.delete(url);
          this.active -= 1;
          this.pump();
        });
    }
  }

  private async fetchStatus(link: ProjectThreadPullRequestLink): Promise<void> {
    const owner = this.opts
      .listThreads()
      .find((thread) => (thread.linkedPullRequests ?? []).some((item) => item.url === link.url));
    const cwd = (owner === undefined ? undefined : ownFolderOf(owner.workspace)) ?? this.opts.sessionCwd;
    const lookup: PullRequestDetailsLookup =
      (link.kind === 'pr'
        ? await this.opts.git.pullRequestDetails?.(cwd, link.url)
        : await this.opts.git.mergeRequestDetails?.(cwd, link.url)) ?? UNAVAILABLE_LOOKUP;
    if (this.disposedFlag) return;

    const now = Date.now();
    const previous = this.statuses.get(link.url);
    if (lookup.status === 'unavailable') {
      const provider = link.kind === 'pr' ? 'gh' : 'glab';
      this.providerCooldownUntil.set(provider, now + UNAVAILABLE_COOLDOWN_MS);
      this.statuses.set(link.url, {
        ...(previous?.snapshot === undefined ? {} : { snapshot: previous.snapshot }),
        nextAttemptAt: now + UNAVAILABLE_COOLDOWN_MS,
        failures: previous?.failures ?? 0,
      });
      return;
    }
    if (lookup.status === 'found' && lookup.pullRequest !== null) {
      const pr = lookup.pullRequest;
      const title = pr.title ?? previous?.snapshot?.title;
      const snapshot = {
        ...(title === undefined ? {} : { title }),
        state: pr.state,
      };
      const changed = JSON.stringify(previous?.snapshot ?? null) !== JSON.stringify(snapshot);
      this.statuses.set(link.url, {
        snapshot,
        nextAttemptAt: now + (pr.state === 'merged' || pr.state === 'closed' ? TERMINAL_TTL_MS : ACTIVE_TTL_MS),
        failures: 0,
      });
      if (changed) this.emitChange();
      return;
    }
    const failures = (previous?.failures ?? 0) + 1;
    const delay = BACKOFF_STEPS_MS[Math.min(failures - 1, BACKOFF_STEPS_MS.length - 1)]!;
    this.statuses.set(link.url, {
      ...(previous?.snapshot === undefined ? {} : { snapshot: previous.snapshot }),
      nextAttemptAt: now + delay,
      failures,
    });
  }

  private emitChange(): void {
    if (this.disposedFlag || this.changeScheduled) return;
    this.changeScheduled = true;
    queueMicrotask(() => {
      this.changeScheduled = false;
      if (this.disposedFlag) return;
      this.opts.onDidChange();
    });
  }
}
