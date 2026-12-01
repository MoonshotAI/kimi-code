import type { Trigger } from '../core/model';
import {
  configStringArray,
  cursorSeen,
  isoWithOverlap,
  nextSeen,
  optionalConfigBoolean,
  optionalConfigString,
  parseIsoTime,
  sourceConfigRecord,
  triggerId,
  SourceConfigError,
  SourceSendError,
  type SourceContext,
  type SourceCursor,
  type SourceIssue,
  type SourceKind,
  type SourceMessage,
  type SourcePollResult,
  type SourcePullRequestOutcome,
  type SourceSendResult,
} from './kind';

export const GITHUB_SOURCE_TYPE = 'github';
export const GITHUB_SOURCE_TITLE = 'GitHub';
export const GITHUB_DEFAULT_BASE_URL = 'https://api.github.com';
export const GITHUB_API_VERSION = '2022-11-28';
export const GITHUB_USER_AGENT = 'kimi-code-superagent';
export const GITHUB_REPLY_MARKER_PREFIX = '<!-- kimi-superagent:';
export const GITHUB_DEFAULT_BACKOFF_MS = 60_000;
export const GITHUB_MAX_BACKOFF_MS = 3_600_000;
export const GITHUB_MIN_BACKOFF_MS = 1_000;
export const GITHUB_CURSOR_OVERLAP_MS = 1_000;
export const GITHUB_INITIAL_OVERLAP_MS = 5_000;
export const GITHUB_DEFAULT_PER_PAGE = 50;
export const GITHUB_MAX_PER_PAGE = 100;
export const GITHUB_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const GITHUB_NO_TOKEN_DETAIL =
  'No GitHub token: set "token" in the github source config, or set GITHUB_TOKEN (or GH_TOKEN) in the environment';

export type GitHubCommentsOn = 'mention' | 'thread' | 'all';

export type GitHubSourceConfig = {
  readonly repo: string;
  readonly token?: string;
  readonly baseUrl: string;
  readonly me?: string;
  readonly mention?: string;
  readonly bots: readonly string[];
  readonly comments: boolean;
  readonly commentsOn: GitHubCommentsOn;
  readonly issues: boolean;
  readonly pullRequests: boolean;
  readonly perPage: number;
  readonly backfill: boolean;
  readonly timeoutMs: number;
};

export type GitHubCheckConclusion = 'failure' | 'timed_out' | 'cancelled' | 'success' | 'pending';

export interface GitHubCheckState {
  readonly sha: string;
  readonly conclusion: GitHubCheckConclusion;
  readonly checks: readonly string[];
}

export type GitHubCursor = {
  readonly commentsSince?: string;
  readonly issuesSince?: string;
  readonly reviewCommentsSince?: string;
  readonly reviewsSince?: string;
  readonly seen?: readonly string[];
  readonly backoffUntil?: number;
  readonly pullRequests?: Readonly<Record<string, GitHubPullRequestState>>;
  readonly checks?: Readonly<Record<string, GitHubCheckState>>;
};

export type GitHubPullRequestState = 'merged' | 'closed';

const FAILING_CHECK_CONCLUSIONS = ['failure', 'timed_out', 'cancelled'] as const;

type FailingCheckConclusion = (typeof FAILING_CHECK_CONCLUSIONS)[number];

const CHECK_CONCLUSIONS: readonly GitHubCheckConclusion[] = [
  ...FAILING_CHECK_CONCLUSIONS,
  'success',
  'pending',
];

const PASSING_CHECK_CONCLUSIONS: ReadonlySet<string> = new Set([
  'success',
  'neutral',
  'skipped',
]);

const REVIEW_STATE_LABELS: Readonly<Record<string, string>> = {
  approved: 'Approved the pull request',
  changes_requested: 'Requested changes',
  commented: 'Left a review comment',
  dismissed: 'Dismissed the review',
};

interface GitHubCommentRecord {
  readonly id: number;
  readonly body: string;
  readonly createdAt?: string;
  readonly login?: string;
  readonly authorType?: string;
  readonly issueNumber?: number;
  readonly url?: string;
}

interface GitHubIssueRecord {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly createdAt?: string;
  readonly login?: string;
  readonly authorType?: string;
  readonly isPullRequest: boolean;
  readonly assignees: readonly string[];
  readonly url?: string;
}

interface GitHubReviewCommentRecord {
  readonly id: number;
  readonly body: string;
  readonly createdAt?: string;
  readonly login?: string;
  readonly authorType?: string;
  readonly url?: string;
  readonly path?: string;
  readonly line?: number;
}

interface GitHubReviewRecord {
  readonly id: number;
  readonly body: string;
  readonly state: string;
  readonly submittedAt?: string;
  readonly login?: string;
  readonly authorType?: string;
  readonly url?: string;
}

interface GitHubCheckRunRecord {
  readonly id: number;
  readonly name: string;
  readonly conclusion?: string;
}

interface ApiResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly json: unknown;
  readonly headers: Headers;
}

interface PollCollector {
  readonly seen: Set<string>;
  readonly triggers: Trigger[];
  readonly emitted: string[];
  readonly checks: Record<string, GitHubCheckState>;
  commentsSince?: string;
  issuesSince?: string;
  reviewCommentsSince?: string;
  reviewsSince?: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function queryString(params: Readonly<Record<string, string | number | undefined>>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

function commentsOnOf(value: unknown): GitHubCommentsOn {
  if (value === undefined) return 'thread';
  if (value === 'mention' || value === 'thread' || value === 'all') return value;
  throw new SourceConfigError('github config "commentsOn" must be "mention", "thread" or "all"');
}

export function githubSourceConfig(raw: unknown): GitHubSourceConfig {
  const config = sourceConfigRecord(raw, GITHUB_SOURCE_TYPE);
  const repo = optionalConfigString(config, 'repo', GITHUB_SOURCE_TYPE);
  if (repo === undefined || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || repo.includes('..')) {
    throw new SourceConfigError('github source config requires "repo" in "owner/name" form');
  }
  const perPage = config['perPage'];
  if (
    perPage !== undefined &&
    (typeof perPage !== 'number' ||
      !Number.isSafeInteger(perPage) ||
      perPage <= 0 ||
      perPage > GITHUB_MAX_PER_PAGE)
  ) {
    throw new SourceConfigError(
      `github config "perPage" must be an integer between 1 and ${String(GITHUB_MAX_PER_PAGE)}`,
    );
  }
  const me = optionalConfigString(config, 'me', GITHUB_SOURCE_TYPE);
  const mention = optionalConfigString(config, 'mention', GITHUB_SOURCE_TYPE);
  const baseUrl = optionalConfigString(config, 'baseUrl', GITHUB_SOURCE_TYPE);
  const token = optionalConfigString(config, 'token', GITHUB_SOURCE_TYPE);
  const timeoutMs = config['timeoutMs'];
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
  ) {
    throw new SourceConfigError('github config "timeoutMs" must be a positive integer');
  }
  return {
    repo,
    ...(token === undefined ? {} : { token }),
    baseUrl: (baseUrl ?? GITHUB_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    ...(me === undefined ? {} : { me }),
    ...(mention === undefined
      ? me === undefined
        ? {}
        : { mention: `@${me}` }
      : { mention: mention.startsWith('@') ? mention : `@${mention}` }),
    bots: configStringArray(config, 'bots', GITHUB_SOURCE_TYPE),
    comments: optionalConfigBoolean(config, 'comments', GITHUB_SOURCE_TYPE) ?? true,
    commentsOn: commentsOnOf(config['commentsOn']),
    issues: optionalConfigBoolean(config, 'issues', GITHUB_SOURCE_TYPE) ?? true,
    pullRequests: optionalConfigBoolean(config, 'pullRequests', GITHUB_SOURCE_TYPE) ?? true,
    perPage: typeof perPage === 'number' ? perPage : GITHUB_DEFAULT_PER_PAGE,
    backfill: optionalConfigBoolean(config, 'backfill', GITHUB_SOURCE_TYPE) ?? false,
    timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : GITHUB_DEFAULT_REQUEST_TIMEOUT_MS,
  };
}

export function resolveGitHubToken(
  config: GitHubSourceConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (config.token !== undefined) return config.token;
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const value = env[name];
    if (value !== undefined && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

export function githubCursor(raw: SourceCursor | undefined): GitHubCursor {
  if (raw === undefined) return {};
  const commentsSince = raw['commentsSince'];
  const issuesSince = raw['issuesSince'];
  const reviewCommentsSince = raw['reviewCommentsSince'];
  const reviewsSince = raw['reviewsSince'];
  const seen = raw['seen'];
  const backoffUntil = raw['backoffUntil'];
  const pullRequests = raw['pullRequests'];
  const states: Record<string, GitHubPullRequestState> = {};
  if (isRecord(pullRequests)) {
    for (const [key, value] of Object.entries(pullRequests)) {
      if (value === 'merged' || value === 'closed') states[key] = value;
    }
  }
  const checksRaw = raw['checks'];
  const checks: Record<string, GitHubCheckState> = {};
  if (isRecord(checksRaw)) {
    for (const [key, value] of Object.entries(checksRaw)) {
      if (!isRecord(value)) continue;
      const sha = value['sha'];
      const conclusion = value['conclusion'];
      if (typeof sha !== 'string' || !isCheckConclusion(conclusion)) continue;
      const ids = value['checks'];
      checks[key] = {
        sha,
        conclusion,
        checks: Array.isArray(ids)
          ? ids.filter((entry): entry is string => typeof entry === 'string')
          : [],
      };
    }
  }
  return {
    ...(typeof commentsSince === 'string' ? { commentsSince } : {}),
    ...(typeof issuesSince === 'string' ? { issuesSince } : {}),
    ...(typeof reviewCommentsSince === 'string' ? { reviewCommentsSince } : {}),
    ...(typeof reviewsSince === 'string' ? { reviewsSince } : {}),
    ...(Array.isArray(seen)
      ? { seen: seen.filter((entry): entry is string => typeof entry === 'string') }
      : {}),
    ...(typeof backoffUntil === 'number' && Number.isFinite(backoffUntil) ? { backoffUntil } : {}),
    ...(Object.keys(states).length === 0 ? {} : { pullRequests: states }),
    ...(Object.keys(checks).length === 0 ? {} : { checks }),
  };
}

function isCheckConclusion(value: unknown): value is GitHubCheckConclusion {
  return (
    typeof value === 'string' && (CHECK_CONCLUSIONS as readonly string[]).includes(value)
  );
}

function isFailingCheckConclusion(value: string | undefined): value is FailingCheckConclusion {
  return value !== undefined && (FAILING_CHECK_CONCLUSIONS as readonly string[]).includes(value);
}

async function apiRequest(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse> {
  const url = `${config.baseUrl}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': GITHUB_USER_AGENT,
  };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const controller = new AbortController();
  const detail = `the GitHub request ${method} ${path} timed out after ${String(config.timeoutMs)} ms`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(detail));
    }, config.timeoutMs);
    timer.unref?.();
  });
  try {
    const response = await Promise.race([
      context.fetch(url, { ...init, signal: controller.signal }),
      timeout,
    ]);
    const text = await Promise.race([response.text(), timeout]);
    let json: unknown;
    try {
      json = text.length === 0 ? undefined : JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      json = undefined;
    }
    return { status: response.status, ok: response.ok, json, headers: response.headers };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(detail, { cause: error });
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function clampBackoff(now: number, at: number): number {
  return Math.min(Math.max(at, now + GITHUB_MIN_BACKOFF_MS), now + GITHUB_MAX_BACKOFF_MS);
}

function backoffOf(response: ApiResponse, now: number): number | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return clampBackoff(now, now + Math.round(seconds * 1000));
    }
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return clampBackoff(now, at);
  }
  const reset = response.headers.get('x-ratelimit-reset');
  if (reset !== null) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds) && epochSeconds > 0) {
      return clampBackoff(now, Math.round(epochSeconds * 1000));
    }
  }
  return clampBackoff(now, now + GITHUB_DEFAULT_BACKOFF_MS);
}

function userOf(record: Readonly<Record<string, unknown>>): {
  readonly login?: string;
  readonly type?: string;
} {
  const user = record['user'];
  if (!isRecord(user)) return {};
  const login = user['login'];
  const type = user['type'];
  return {
    ...(typeof login === 'string' && login.length > 0 ? { login } : {}),
    ...(typeof type === 'string' && type.length > 0 ? { type } : {}),
  };
}

function issueNumberFrom(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /(\d+)$/.exec(value);
  if (match === null) return undefined;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function commentsOf(json: unknown, issues: SourceIssue[]): readonly GitHubCommentRecord[] {
  if (!Array.isArray(json)) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:comments-payload`,
      detail: 'the GitHub comments response was not a JSON array',
    });
    return [];
  }
  const comments: GitHubCommentRecord[] = [];
  for (const entry of json) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
    const user = userOf(entry);
    const issueNumber = issueNumberFrom(entry['issue_url']);
    const url = entry['html_url'];
    const createdAt = entry['created_at'];
    comments.push({
      id,
      body: typeof entry['body'] === 'string' ? entry['body'] : '',
      ...(typeof createdAt === 'string' ? { createdAt } : {}),
      ...(user.login === undefined ? {} : { login: user.login }),
      ...(user.type === undefined ? {} : { authorType: user.type }),
      ...(issueNumber === undefined ? {} : { issueNumber }),
      ...(typeof url === 'string' ? { url } : {}),
    });
  }
  return comments;
}

function assigneesOf(entry: Readonly<Record<string, unknown>>): readonly string[] {
  const logins = new Set<string>();
  const single = entry['assignee'];
  if (isRecord(single) && typeof single['login'] === 'string' && single['login'].length > 0) {
    logins.add(single['login']);
  }
  const list = entry['assignees'];
  if (Array.isArray(list)) {
    for (const item of list) {
      if (!isRecord(item)) continue;
      const login = item['login'];
      if (typeof login === 'string' && login.length > 0) logins.add(login);
    }
  }
  return [...logins];
}

function issuesOf(json: unknown, issues: SourceIssue[]): readonly GitHubIssueRecord[] {
  if (!Array.isArray(json)) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:issues-payload`,
      detail: 'the GitHub issues response was not a JSON array',
    });
    return [];
  }
  const items: GitHubIssueRecord[] = [];
  for (const entry of json) {
    if (!isRecord(entry)) continue;
    const number = entry['number'];
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) continue;
    const user = userOf(entry);
    const createdAt = entry['created_at'];
    const url = entry['html_url'];
    items.push({
      number,
      title: typeof entry['title'] === 'string' ? entry['title'] : '',
      body: typeof entry['body'] === 'string' ? entry['body'] : '',
      ...(typeof createdAt === 'string' ? { createdAt } : {}),
      ...(user.login === undefined ? {} : { login: user.login }),
      ...(user.type === undefined ? {} : { authorType: user.type }),
      isPullRequest: entry['pull_request'] !== undefined && entry['pull_request'] !== null,
      assignees: assigneesOf(entry),
      ...(typeof url === 'string' ? { url } : {}),
    });
  }
  return items;
}

function reviewCommentsOf(
  json: unknown,
  issues: SourceIssue[],
): readonly GitHubReviewCommentRecord[] {
  if (!Array.isArray(json)) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:review-comments-payload`,
      detail: 'the GitHub pull request review comments response was not a JSON array',
    });
    return [];
  }
  const comments: GitHubReviewCommentRecord[] = [];
  for (const entry of json) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
    const user = userOf(entry);
    const createdAt = entry['created_at'];
    const url = entry['html_url'];
    const path = entry['path'];
    const line = entry['line'];
    comments.push({
      id,
      body: typeof entry['body'] === 'string' ? entry['body'] : '',
      ...(typeof createdAt === 'string' ? { createdAt } : {}),
      ...(user.login === undefined ? {} : { login: user.login }),
      ...(user.type === undefined ? {} : { authorType: user.type }),
      ...(typeof url === 'string' ? { url } : {}),
      ...(typeof path === 'string' && path.length > 0 ? { path } : {}),
      ...(typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? { line } : {}),
    });
  }
  return comments;
}

function reviewsOf(json: unknown, issues: SourceIssue[]): readonly GitHubReviewRecord[] {
  if (!Array.isArray(json)) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:reviews-payload`,
      detail: 'the GitHub pull request reviews response was not a JSON array',
    });
    return [];
  }
  const reviews: GitHubReviewRecord[] = [];
  for (const entry of json) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
    const state = entry['state'];
    if (typeof state !== 'string' || state.length === 0) continue;
    const user = userOf(entry);
    const submittedAt = entry['submitted_at'];
    const url = entry['html_url'];
    reviews.push({
      id,
      body: typeof entry['body'] === 'string' ? entry['body'] : '',
      state,
      ...(typeof submittedAt === 'string' ? { submittedAt } : {}),
      ...(user.login === undefined ? {} : { login: user.login }),
      ...(user.type === undefined ? {} : { authorType: user.type }),
      ...(typeof url === 'string' ? { url } : {}),
    });
  }
  return reviews;
}

function checkRunsOf(
  json: unknown,
  issues: SourceIssue[],
): readonly GitHubCheckRunRecord[] | undefined {
  if (!isRecord(json) || !Array.isArray(json['check_runs'])) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:checks-payload`,
      detail: 'the GitHub check-runs response has no check_runs array',
    });
    return undefined;
  }
  const runs: GitHubCheckRunRecord[] = [];
  for (const entry of json['check_runs']) {
    if (!isRecord(entry)) continue;
    const id = entry['id'];
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
    const name = entry['name'];
    if (typeof name !== 'string' || name.length === 0) continue;
    const conclusion = entry['conclusion'];
    runs.push({
      id,
      name,
      ...(typeof conclusion === 'string' ? { conclusion } : {}),
    });
  }
  return runs;
}

function isSelfLogin(login: string, config: GitHubSourceConfig): boolean {
  return config.me !== undefined && login.toLowerCase() === config.me.toLowerCase();
}

function isBotLogin(
  login: string,
  authorType: string | undefined,
  configured: readonly string[],
): boolean {
  if (authorType === 'Bot') return true;
  if (/\[bot\]$/i.test(login)) return true;
  const lower = login.toLowerCase();
  return configured.some((entry) => entry.toLowerCase() === lower);
}

function mentions(body: string, config: GitHubSourceConfig): boolean {
  const target = config.mention;
  if (target === undefined) return false;
  const escaped = target.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\w@])${escaped}(?![\\w-])`, 'i').test(body);
}

function threadKeyOf(repo: string, number: number): string {
  return `${repo}#${String(number)}`;
}

function threadNumber(threadKey: string): number | undefined {
  const match = /#(\d+)$/.exec(threadKey);
  if (match === null) return undefined;
  const number = Number(match[1]);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function initialSince(now: number): string {
  return new Date(now - GITHUB_INITIAL_OVERLAP_MS).toISOString();
}

function accept(collector: PollCollector, trigger: Trigger): void {
  if (collector.seen.has(trigger.externalId)) return;
  collector.seen.add(trigger.externalId);
  collector.triggers.push(trigger);
  collector.emitted.push(trigger.externalId);
}

function commentTriggerOf(
  comment: GitHubCommentRecord,
  config: GitHubSourceConfig,
  context: SourceContext,
): Trigger | undefined {
  if (comment.body.includes(GITHUB_REPLY_MARKER_PREFIX)) return undefined;
  const login = comment.login;
  if (login === undefined || isSelfLogin(login, config)) return undefined;
  const body = comment.body.trim();
  if (body.length === 0) return undefined;
  const bot = isBotLogin(login, comment.authorType, config.bots);
  const externalId = `comment:${String(comment.id)}`;
  const threadKey =
    comment.issueNumber === undefined
      ? `${config.repo}#comment-${String(comment.id)}`
      : threadKeyOf(config.repo, comment.issueNumber);
  return {
    id: triggerId(context.instanceId, externalId),
    source: context.instanceId,
    externalId,
    threadKey,
    actor: { source: context.instanceId, id: login, name: login },
    human: !bot,
    addressed: mentions(body, config) ? 'mention' : false,
    body,
    receivedAt: parseIsoTime(comment.createdAt) ?? context.now,
    meta: {
      kind: 'comment',
      url: comment.url ?? '',
      issue: comment.issueNumber ?? 0,
      bot,
    },
  };
}

function commentInScope(
  trigger: Trigger,
  config: GitHubSourceConfig,
  threads: readonly string[] | undefined,
): boolean {
  if (trigger.addressed === 'mention') return true;
  if (config.commentsOn === 'all') return true;
  if (config.commentsOn === 'mention') return false;
  return threads?.includes(trigger.threadKey) === true;
}

function assignedToMe(item: GitHubIssueRecord, config: GitHubSourceConfig): boolean {
  if (config.me === undefined) return false;
  const me = config.me.toLowerCase();
  return item.assignees.some((login) => login.toLowerCase() === me);
}

function reviewTextOf(state: string, body: string): string {
  const label = REVIEW_STATE_LABELS[state] ?? `Left a review (${state})`;
  return body.length === 0 ? label : `${label}:\n\n${body}`;
}

function issueTriggerOf(
  item: GitHubIssueRecord,
  config: GitHubSourceConfig,
  context: SourceContext,
): Trigger | undefined {
  const login = item.login;
  if (login === undefined || isSelfLogin(login, config)) return undefined;
  const title = item.title.trim();
  const body = item.body.trim();
  const text = title.length > 0 && body.length > 0 ? `${title}\n\n${body}` : title || body;
  if (text.length === 0) return undefined;
  const bot = isBotLogin(login, item.authorType, config.bots);
  const assigned = assignedToMe(item, config);
  const externalId = item.isPullRequest
    ? `pr:${String(item.number)}:opened`
    : `issue:${String(item.number)}:opened`;
  return {
    id: triggerId(context.instanceId, externalId),
    source: context.instanceId,
    externalId,
    threadKey: threadKeyOf(config.repo, item.number),
    actor: { source: context.instanceId, id: login, name: login },
    human: !bot,
    addressed: mentions(`${title}\n${body}`, config)
      ? 'mention'
      : assigned
        ? 'direct'
        : false,
    body: text,
    receivedAt: parseIsoTime(item.createdAt) ?? context.now,
    meta: {
      kind: item.isPullRequest ? 'pull_request' : 'issue',
      url: item.url ?? '',
      number: item.number,
      bot,
      ...(assigned ? { assigned: true } : {}),
    },
  };
}

function reviewCommentTriggerOf(
  comment: GitHubReviewCommentRecord,
  threadKey: string,
  config: GitHubSourceConfig,
  context: SourceContext,
): Trigger | undefined {
  if (comment.body.includes(GITHUB_REPLY_MARKER_PREFIX)) return undefined;
  const login = comment.login;
  if (login === undefined || isSelfLogin(login, config)) return undefined;
  const body = comment.body.trim();
  if (body.length === 0) return undefined;
  const bot = isBotLogin(login, comment.authorType, config.bots);
  const externalId = `review-comment:${String(comment.id)}`;
  return {
    id: triggerId(context.instanceId, externalId),
    source: context.instanceId,
    externalId,
    threadKey,
    actor: { source: context.instanceId, id: login, name: login },
    human: !bot,
    addressed: mentions(body, config) ? 'mention' : false,
    body,
    receivedAt: parseIsoTime(comment.createdAt) ?? context.now,
    meta: {
      kind: 'review_comment',
      url: comment.url ?? '',
      issue: threadNumber(threadKey) ?? 0,
      ...(comment.path === undefined ? {} : { path: comment.path }),
      ...(comment.line === undefined ? {} : { line: comment.line }),
      bot,
    },
  };
}

function reviewTriggerOf(
  review: GitHubReviewRecord,
  threadKey: string,
  config: GitHubSourceConfig,
  context: SourceContext,
): Trigger | undefined {
  const login = review.login;
  if (login === undefined || isSelfLogin(login, config)) return undefined;
  const state = review.state.toLowerCase();
  if (state === 'pending') return undefined;
  const summary = review.body.trim();
  if (state === 'commented' && summary.length === 0) return undefined;
  const bot = isBotLogin(login, review.authorType, config.bots);
  const body = reviewTextOf(state, summary);
  const externalId = `review:${String(review.id)}`;
  return {
    id: triggerId(context.instanceId, externalId),
    source: context.instanceId,
    externalId,
    threadKey,
    actor: { source: context.instanceId, id: login, name: login },
    human: !bot,
    addressed: mentions(body, config) ? 'mention' : false,
    body,
    receivedAt: parseIsoTime(review.submittedAt) ?? context.now,
    meta: {
      kind: 'review',
      url: review.url ?? '',
      issue: threadNumber(threadKey) ?? 0,
      state,
      bot,
    },
  };
}

function failedCheckRunsOf(runs: readonly GitHubCheckRunRecord[]): readonly GitHubCheckRunRecord[] {
  return runs.filter((run) => isFailingCheckConclusion(run.conclusion));
}

function failingConclusionOf(
  runs: readonly GitHubCheckRunRecord[],
): FailingCheckConclusion | undefined {
  for (const conclusion of FAILING_CHECK_CONCLUSIONS) {
    if (runs.some((run) => run.conclusion === conclusion)) return conclusion;
  }
  return undefined;
}

function checkTriggerOf(
  context: SourceContext,
  threadKey: string,
  sha: string,
  conclusion: GitHubCheckConclusion,
  failed: readonly GitHubCheckRunRecord[],
): Trigger {
  const ids = failed.map((run) => String(run.id)).toSorted();
  const externalId = `checks:${sha}:${conclusion}:${ids.join(',')}`;
  const short = sha.slice(0, 7);
  const body =
    conclusion === 'success'
      ? `GitHub Actions checks passed for ${threadKey} at ${short}`
      : `GitHub Actions reported ${conclusion} for ${threadKey} at ${short}: ${failed
          .map((run) => `${run.name} (${run.conclusion ?? 'unknown'})`)
          .join(', ')}`;
  return {
    id: triggerId(context.instanceId, externalId),
    source: context.instanceId,
    externalId,
    threadKey,
    actor: { source: context.instanceId, id: 'github-actions', name: 'GitHub Actions' },
    human: false,
    addressed: false,
    body,
    receivedAt: context.now,
    meta: {
      kind: 'check_run',
      sha,
      conclusion,
      failed: failed.map((run) => run.name),
    },
  };
}

function laterIso(current: string | undefined, candidate: string): string {
  return current === undefined || candidate > current ? candidate : current;
}

async function pollComments(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  cursor: GitHubCursor,
  collector: PollCollector,
  issues: SourceIssue[],
): Promise<number | undefined> {
  const path = `/repos/${config.repo}/issues/comments${queryString({
    per_page: config.perPage,
    sort: 'created',
    direction: 'asc',
    since: cursor.commentsSince,
  })}`;
  let response: ApiResponse;
  try {
    response = await apiRequest(context, config, token, 'GET', path);
  } catch (error) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:comments`,
      detail: `the GitHub comments poll failed: ${messageOf(error)}`,
    });
    return undefined;
  }
  const backoff = backoffOf(response, context.now);
  if (backoff !== undefined) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:rate-limit`,
      detail: `GitHub rate limited the comments poll with HTTP ${String(response.status)}`,
    });
    return backoff;
  }
  if (!response.ok) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:comments`,
      detail: `the GitHub comments poll failed with HTTP ${String(response.status)}`,
    });
    return undefined;
  }
  const comments = commentsOf(response.json, issues);
  if (cursor.commentsSince === undefined && !config.backfill) {
    collector.commentsSince = initialSince(context.now);
    return undefined;
  }
  const cursorSince =
    cursor.commentsSince === undefined ? undefined : parseIsoTime(cursor.commentsSince);
  let newest: string | undefined;
  for (const comment of comments) {
    if (comment.createdAt !== undefined && (newest === undefined || comment.createdAt > newest)) {
      newest = comment.createdAt;
    }
    if (cursorSince !== undefined) {
      const created = parseIsoTime(comment.createdAt);
      if (created !== undefined && created < cursorSince) continue;
    }
    const trigger = commentTriggerOf(comment, config, context);
    if (trigger === undefined) continue;
    if (!commentInScope(trigger, config, context.threads)) continue;
    accept(collector, trigger);
  }
  if (newest !== undefined) {
    collector.commentsSince = isoWithOverlap(newest, GITHUB_CURSOR_OVERLAP_MS);
  } else if (cursor.commentsSince !== undefined) {
    collector.commentsSince = cursor.commentsSince;
  } else {
    collector.commentsSince = initialSince(context.now);
  }
  return undefined;
}

async function pollIssues(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  cursor: GitHubCursor,
  collector: PollCollector,
  issues: SourceIssue[],
): Promise<number | undefined> {
  const path = `/repos/${config.repo}/issues${queryString({
    per_page: config.perPage,
    state: 'all',
    sort: 'created',
    direction: 'desc',
    since: cursor.issuesSince,
  })}`;
  let response: ApiResponse;
  try {
    response = await apiRequest(context, config, token, 'GET', path);
  } catch (error) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:issues`,
      detail: `the GitHub issues poll failed: ${messageOf(error)}`,
    });
    return undefined;
  }
  const backoff = backoffOf(response, context.now);
  if (backoff !== undefined) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:rate-limit`,
      detail: `GitHub rate limited the issues poll with HTTP ${String(response.status)}`,
    });
    return backoff;
  }
  if (!response.ok) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:issues`,
      detail: `the GitHub issues poll failed with HTTP ${String(response.status)}`,
    });
    return undefined;
  }
  const items = issuesOf(response.json, issues);
  const cursorSince =
    cursor.issuesSince === undefined ? undefined : parseIsoTime(cursor.issuesSince);
  const initial = cursor.issuesSince === undefined;
  let newest: string | undefined;
  for (const item of items) {
    if (item.createdAt !== undefined && (newest === undefined || item.createdAt > newest)) {
      newest = item.createdAt;
    }
    if (initial && !config.backfill) continue;
    if (item.isPullRequest ? !config.pullRequests : !config.issues) continue;
    if (cursorSince !== undefined) {
      const created = parseIsoTime(item.createdAt);
      if (created !== undefined && created < cursorSince) continue;
    }
    const trigger = issueTriggerOf(item, config, context);
    if (trigger === undefined) continue;
    accept(collector, trigger);
  }
  if (newest !== undefined) {
    collector.issuesSince = isoWithOverlap(newest, GITHUB_CURSOR_OVERLAP_MS);
  } else if (cursor.issuesSince !== undefined) {
    collector.issuesSince = cursor.issuesSince;
  } else {
    collector.issuesSince = initialSince(context.now);
  }
  return undefined;
}

interface PullRequestPollResult {
  readonly outcomes: readonly SourcePullRequestOutcome[];
  readonly backoffUntil?: number;
}

interface PullRequestReviewPoll {
  readonly newestComment?: string;
  readonly newestReview?: string;
  readonly backoffUntil?: number;
}

interface PolledResponse {
  readonly response?: ApiResponse;
  readonly backoffUntil?: number;
}

async function pollJson(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  path: string,
  key: string,
  label: string,
  issues: SourceIssue[],
): Promise<PolledResponse> {
  let response: ApiResponse;
  try {
    response = await apiRequest(context, config, token, 'GET', path);
  } catch (error) {
    issues.push({ key, detail: `the GitHub ${label} failed: ${messageOf(error)}` });
    return {};
  }
  const backoff = backoffOf(response, context.now);
  if (backoff !== undefined) {
    issues.push({
      key: `${GITHUB_SOURCE_TYPE}:rate-limit`,
      detail: `GitHub rate limited the ${label} with HTTP ${String(response.status)}`,
    });
    return { backoffUntil: backoff };
  }
  if (!response.ok) {
    if (response.status !== 404) {
      issues.push({
        key,
        detail: `the GitHub ${label} failed with HTTP ${String(response.status)}`,
      });
    }
    return {};
  }
  return { response };
}

async function pollPullRequestReviews(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  number: number,
  threadKey: string,
  cursor: GitHubCursor,
  collector: PollCollector,
  issues: SourceIssue[],
): Promise<PullRequestReviewPoll> {
  let newestComment: string | undefined;
  let newestReview: string | undefined;
  if (cursor.reviewCommentsSince === undefined && !config.backfill) {
    collector.reviewCommentsSince ??= initialSince(context.now);
  } else {
    const path = `/repos/${config.repo}/pulls/${String(number)}/comments${queryString({
      per_page: config.perPage,
      sort: 'created',
      direction: 'asc',
      since: cursor.reviewCommentsSince,
    })}`;
    const polled = await pollJson(
      context,
      config,
      token,
      path,
      `${GITHUB_SOURCE_TYPE}:review-comments`,
      'pull request review comments poll',
      issues,
    );
    if (polled.backoffUntil !== undefined) return { backoffUntil: polled.backoffUntil };
    if (polled.response !== undefined) {
      const cursorSince =
        cursor.reviewCommentsSince === undefined
          ? undefined
          : parseIsoTime(cursor.reviewCommentsSince);
      for (const comment of reviewCommentsOf(polled.response.json, issues)) {
        if (
          comment.createdAt !== undefined &&
          (newestComment === undefined || comment.createdAt > newestComment)
        ) {
          newestComment = comment.createdAt;
        }
        if (cursorSince !== undefined) {
          const created = parseIsoTime(comment.createdAt);
          if (created !== undefined && created < cursorSince) continue;
        }
        const trigger = reviewCommentTriggerOf(comment, threadKey, config, context);
        if (trigger === undefined) continue;
        if (!commentInScope(trigger, config, context.threads)) continue;
        accept(collector, trigger);
      }
    }
  }
  if (cursor.reviewsSince === undefined && !config.backfill) {
    collector.reviewsSince ??= initialSince(context.now);
  } else {
    const path = `/repos/${config.repo}/pulls/${String(number)}/reviews${queryString({
      per_page: GITHUB_MAX_PER_PAGE,
    })}`;
    const polled = await pollJson(
      context,
      config,
      token,
      path,
      `${GITHUB_SOURCE_TYPE}:reviews`,
      'pull request reviews poll',
      issues,
    );
    if (polled.backoffUntil !== undefined) {
      return {
        ...(newestComment === undefined ? {} : { newestComment }),
        backoffUntil: polled.backoffUntil,
      };
    }
    if (polled.response !== undefined) {
      const cursorSince =
        cursor.reviewsSince === undefined ? undefined : parseIsoTime(cursor.reviewsSince);
      for (const review of reviewsOf(polled.response.json, issues)) {
        if (
          review.submittedAt !== undefined &&
          (newestReview === undefined || review.submittedAt > newestReview)
        ) {
          newestReview = review.submittedAt;
        }
        if (cursorSince !== undefined) {
          const submitted = parseIsoTime(review.submittedAt);
          if (submitted !== undefined && submitted < cursorSince) continue;
        }
        const trigger = reviewTriggerOf(review, threadKey, config, context);
        if (trigger === undefined) continue;
        if (!commentInScope(trigger, config, context.threads)) continue;
        accept(collector, trigger);
      }
    }
  }
  return {
    ...(newestComment === undefined ? {} : { newestComment }),
    ...(newestReview === undefined ? {} : { newestReview }),
  };
}

async function pollCheckRuns(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  threadKey: string,
  sha: string,
  collector: PollCollector,
  issues: SourceIssue[],
): Promise<number | undefined> {
  const path = `/repos/${config.repo}/commits/${encodeURIComponent(sha)}/check-runs${queryString({
    per_page: GITHUB_MAX_PER_PAGE,
    filter: 'latest',
  })}`;
  const polled = await pollJson(
    context,
    config,
    token,
    path,
    `${GITHUB_SOURCE_TYPE}:checks`,
    'check-runs poll',
    issues,
  );
  if (polled.backoffUntil !== undefined) return polled.backoffUntil;
  if (polled.response === undefined) return undefined;
  const runs = checkRunsOf(polled.response.json, issues);
  if (runs === undefined) return undefined;
  if (runs.length === 0) {
    delete collector.checks[threadKey];
    return undefined;
  }
  const failed = failedCheckRunsOf(runs);
  const failing = failingConclusionOf(failed);
  const passing =
    failing === undefined &&
    runs.every((run) => PASSING_CHECK_CONCLUSIONS.has(run.conclusion ?? ''));
  const conclusion: GitHubCheckConclusion = failing ?? (passing ? 'success' : 'pending');
  const ids = failed.map((run) => String(run.id)).toSorted();
  const previous = collector.checks[threadKey];
  const changed =
    previous === undefined ||
    previous.sha !== sha ||
    previous.conclusion !== conclusion ||
    [...previous.checks].toSorted().join(',') !== ids.join(',');
  if (changed) {
    const recovered =
      conclusion === 'success' &&
      previous !== undefined &&
      previous.sha === sha &&
      isFailingCheckConclusion(previous.conclusion);
    if (isFailingCheckConclusion(conclusion) || recovered) {
      accept(collector, checkTriggerOf(context, threadKey, sha, conclusion, failed));
    }
  }
  collector.checks[threadKey] = { sha, conclusion, checks: ids };
  return undefined;
}

async function pollPullRequestStates(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  cursor: GitHubCursor,
  collector: PollCollector,
  known: Record<string, GitHubPullRequestState>,
  issues: SourceIssue[],
): Promise<PullRequestPollResult> {
  const prefix = `${config.repo}#`;
  const numbers = new Set<number>();
  for (const threadKey of context.threads ?? []) {
    if (!threadKey.startsWith(prefix)) continue;
    const number = threadNumber(threadKey);
    if (number !== undefined) numbers.add(number);
  }
  const outcomes: SourcePullRequestOutcome[] = [];
  let newestComment: string | undefined;
  let newestReview: string | undefined;
  let backoffUntil: number | undefined;
  for (const number of numbers) {
    const threadKey = threadKeyOf(config.repo, number);
    const path = `/repos/${config.repo}/pulls/${String(number)}`;
    let response: ApiResponse;
    try {
      response = await apiRequest(context, config, token, 'GET', path);
    } catch (error) {
      issues.push({
        key: `${GITHUB_SOURCE_TYPE}:pulls`,
        detail: `the GitHub pull request poll for #${String(number)} failed: ${messageOf(error)}`,
      });
      continue;
    }
    if (response.status === 404) continue;
    const backoff = backoffOf(response, context.now);
    if (backoff !== undefined) {
      issues.push({
        key: `${GITHUB_SOURCE_TYPE}:rate-limit`,
        detail: `GitHub rate limited the pull request poll with HTTP ${String(response.status)}`,
      });
      backoffUntil = backoff;
      break;
    }
    if (!response.ok) {
      issues.push({
        key: `${GITHUB_SOURCE_TYPE}:pulls`,
        detail: `the GitHub pull request poll for #${String(number)} failed with HTTP ${String(response.status)}`,
      });
      continue;
    }
    if (!isRecord(response.json)) {
      issues.push({
        key: `${GITHUB_SOURCE_TYPE}:pulls-payload`,
        detail: 'the GitHub pull request response was not a JSON object',
      });
      continue;
    }
    const state: GitHubPullRequestState | undefined =
      response.json['merged'] === true || typeof response.json['merged_at'] === 'string'
        ? 'merged'
        : response.json['state'] === 'closed'
          ? 'closed'
          : undefined;
    if (state !== undefined) {
      if (known[threadKey] === state) continue;
      known[threadKey] = state;
      outcomes.push({ threadKey, state });
      continue;
    }
    delete known[threadKey];
    if (config.comments) {
      const reviewed = await pollPullRequestReviews(
        context,
        config,
        token,
        number,
        threadKey,
        cursor,
        collector,
        issues,
      );
      if (reviewed.newestComment !== undefined) {
        newestComment = laterIso(newestComment, reviewed.newestComment);
      }
      if (reviewed.newestReview !== undefined) {
        newestReview = laterIso(newestReview, reviewed.newestReview);
      }
      if (reviewed.backoffUntil !== undefined) {
        backoffUntil = reviewed.backoffUntil;
        break;
      }
    }
    const head = response.json['head'];
    const sha = isRecord(head) ? head['sha'] : undefined;
    if (typeof sha === 'string' && sha.length > 0) {
      const checkBackoff = await pollCheckRuns(
        context,
        config,
        token,
        threadKey,
        sha,
        collector,
        issues,
      );
      if (checkBackoff !== undefined) {
        backoffUntil = checkBackoff;
        break;
      }
    }
  }
  if (config.comments) {
    const commentSince = cursor.reviewCommentsSince ?? initialSince(context.now);
    collector.reviewCommentsSince =
      newestComment === undefined
        ? commentSince
        : isoWithOverlap(newestComment, GITHUB_CURSOR_OVERLAP_MS);
    const reviewSince = cursor.reviewsSince ?? initialSince(context.now);
    collector.reviewsSince =
      newestReview === undefined
        ? reviewSince
        : isoWithOverlap(newestReview, GITHUB_CURSOR_OVERLAP_MS);
  }
  return { outcomes, ...(backoffUntil === undefined ? {} : { backoffUntil }) };
}

async function pollGitHub(context: SourceContext): Promise<SourcePollResult> {
  const config = githubSourceConfig(context.config);
  const cursor = githubCursor(context.cursor);
  const token = resolveGitHubToken(config);
  const issues: SourceIssue[] = [];
  if (token === undefined) {
    issues.push({ key: `${GITHUB_SOURCE_TYPE}:token`, detail: GITHUB_NO_TOKEN_DETAIL });
    return { triggers: [], cursor: { ...cursor }, issues, polledAt: context.now };
  }
  if (cursor.backoffUntil !== undefined && cursor.backoffUntil > context.now) {
    return {
      triggers: [],
      cursor: { ...cursor },
      issues,
      backoffUntil: cursor.backoffUntil,
      polledAt: context.now,
    };
  }
  const collector: PollCollector = {
    seen: new Set(cursorSeen(cursor)),
    triggers: [],
    emitted: [],
    checks: { ...cursor.checks },
  };
  const pullRequestStates: Record<string, GitHubPullRequestState> = {
    ...cursor.pullRequests,
  };
  let backoffUntil: number | undefined;
  if (config.comments) {
    backoffUntil = await pollComments(context, config, token, cursor, collector, issues);
  }
  if (backoffUntil === undefined && (config.issues || config.pullRequests)) {
    backoffUntil = await pollIssues(context, config, token, cursor, collector, issues);
  }
  let pullRequests: readonly SourcePullRequestOutcome[] = [];
  if (
    backoffUntil === undefined &&
    config.pullRequests &&
    (context.threads ?? []).length > 0
  ) {
    const pulled = await pollPullRequestStates(
      context,
      config,
      token,
      cursor,
      collector,
      pullRequestStates,
      issues,
    );
    pullRequests = pulled.outcomes;
    backoffUntil = pulled.backoffUntil;
  }
  const nextCursor: GitHubCursor = {
    ...((collector.commentsSince ?? cursor.commentsSince) === undefined
      ? {}
      : { commentsSince: collector.commentsSince ?? cursor.commentsSince }),
    ...((collector.issuesSince ?? cursor.issuesSince) === undefined
      ? {}
      : { issuesSince: collector.issuesSince ?? cursor.issuesSince }),
    ...((collector.reviewCommentsSince ?? cursor.reviewCommentsSince) === undefined
      ? {}
      : { reviewCommentsSince: collector.reviewCommentsSince ?? cursor.reviewCommentsSince }),
    ...((collector.reviewsSince ?? cursor.reviewsSince) === undefined
      ? {}
      : { reviewsSince: collector.reviewsSince ?? cursor.reviewsSince }),
    seen: nextSeen(cursorSeen(cursor), collector.emitted),
    ...(Object.keys(pullRequestStates).length === 0
      ? {}
      : { pullRequests: pullRequestStates }),
    ...(Object.keys(collector.checks).length === 0 ? {} : { checks: collector.checks }),
    ...(backoffUntil === undefined ? {} : { backoffUntil }),
  };
  return {
    triggers: collector.triggers,
    cursor: { ...nextCursor },
    issues,
    ...(pullRequests.length === 0 ? {} : { pullRequests }),
    ...(backoffUntil === undefined ? {} : { backoffUntil }),
    polledAt: context.now,
  };
}

async function findExistingReply(
  context: SourceContext,
  config: GitHubSourceConfig,
  token: string,
  number: number,
  marker: string,
): Promise<{ readonly id: number } | undefined> {
  let response: ApiResponse;
  try {
    response = await apiRequest(
      context,
      config,
      token,
      'GET',
      `/repos/${config.repo}/issues/${String(number)}/comments${queryString({
        per_page: GITHUB_MAX_PER_PAGE,
        sort: 'created',
        direction: 'desc',
      })}`,
    );
  } catch (error) {
    throw new SourceSendError(`checking for an existing GitHub reply failed: ${messageOf(error)}`, {
      retryable: true,
    });
  }
  if (!response.ok) {
    const backoff = backoffOf(response, context.now);
    throw new SourceSendError(
      `checking for an existing GitHub reply failed with HTTP ${String(response.status)}`,
      {
        retryable: response.status >= 500 || response.status === 403 || response.status === 429,
        ...(backoff === undefined ? {} : { retryAfterMs: backoff - context.now }),
      },
    );
  }
  const found = commentsOf(response.json, []).find((comment) => {
    if (!comment.body.includes(marker)) return false;
    const login = comment.login;
    if (login === undefined) return false;
    if (isSelfLogin(login, config)) return true;
    const lower = login.toLowerCase();
    return config.bots.some((entry) => entry.toLowerCase() === lower);
  });
  return found === undefined ? undefined : { id: found.id };
}

async function sendGitHubReply(
  context: SourceContext,
  message: SourceMessage,
): Promise<SourceSendResult> {
  const config = githubSourceConfig(context.config);
  const token = resolveGitHubToken(config);
  if (token === undefined) {
    throw new SourceSendError(GITHUB_NO_TOKEN_DETAIL, { retryable: false });
  }
  const number = threadNumber(message.threadKey);
  if (number === undefined) {
    throw new SourceSendError(
      `cannot reply to GitHub thread "${message.threadKey}": expected "${config.repo}#<number>"`,
      { retryable: false },
    );
  }
  const marker = `${GITHUB_REPLY_MARKER_PREFIX}${message.idempotencyKey} -->`;
  const existing = await findExistingReply(context, config, token, number, marker);
  if (existing !== undefined) {
    return { externalId: `comment:${String(existing.id)}`, duplicate: true, at: context.now };
  }
  const body = `${message.body.trimEnd()}\n\n${marker}`;
  let response: ApiResponse;
  try {
    response = await apiRequest(
      context,
      config,
      token,
      'POST',
      `/repos/${config.repo}/issues/${String(number)}/comments`,
      { body },
    );
  } catch (error) {
    throw new SourceSendError(`posting the GitHub reply failed: ${messageOf(error)}`, {
      retryable: true,
    });
  }
  if (!response.ok) {
    const backoff = backoffOf(response, context.now);
    throw new SourceSendError(`GitHub rejected the reply with HTTP ${String(response.status)}`, {
      retryable: response.status >= 500 || response.status === 403 || response.status === 429,
      ...(backoff === undefined ? {} : { retryAfterMs: backoff - context.now }),
    });
  }
  const id = isRecord(response.json) ? response.json['id'] : undefined;
  return {
    externalId:
      typeof id === 'number' ? `comment:${String(id)}` : `reply:${message.idempotencyKey}`,
    duplicate: false,
    at: context.now,
  };
}

export const githubSource: SourceKind = {
  type: GITHUB_SOURCE_TYPE,
  title: GITHUB_SOURCE_TITLE,
  parseConfig: (raw: unknown) => ({ ...githubSourceConfig(raw) }),
  poll: pollGitHub,
  send: sendGitHubReply,
};
