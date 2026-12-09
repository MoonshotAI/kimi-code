import { join } from 'node:path';

import { createDecorator } from '#/_base/di/instantiation';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { registerSessionRetentionContribution } from '#/app/sessionManager/sessionRetention';
import {
  IProjectInstanceManager,
  type WorkspaceInstanceRef,
} from '#/project/projectInstance/projectInstanceManager';

import {
  SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
  SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID,
  SUPERAGENT_DEFAULT_INBOX_SOURCE_ID,
  SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID,
  SUPERAGENT_DEFAULT_PER_PAGE,
  SUPERAGENT_DEFAULT_RULES,
  SUPERAGENT_MAX_PER_PAGE,
  SUPERAGENT_OPERATOR_ACTOR_ID,
  SUPERAGENT_SECTION,
  type SuperAgentConfig,
  type SuperAgentFeishuConfig,
  type SuperAgentGitHubConfig,
} from '../configSection';
import type { Policy, SourcePolicy, Trigger, WorkingStateEntry } from '../core/model';
import { policyOriginOf, policyVersion, policyWithOrigin } from '../core/policy';
import { setupProblems, type SetupProblem } from '../core/setup';
import type {
  SuperAgentDrainResult,
  SuperAgentCleanupPort,
  SuperAgentDispatchRequest,
  SuperAgentDispatchResult,
  SuperAgentEndedTicket,
  SuperAgentHealthReport,
  SuperAgentIntakeResult,
  SuperAgentPollSummary,
  SuperAgentPolicyChange,
  SuperAgentServiceStatus,
  SuperAgentSetupReport,
  SuperAgentSourceDefinition,
  SuperAgentSourceView,
  SuperAgentSpaceContextResult,
  SuperAgentSpaceCreateInput,
  SuperAgentSpaceUpdateInput,
  SuperAgentSpaceView,
  SuperAgentSpaceWriteResult,
  SuperAgentStatus,
  SuperAgentTicketFilter,
  SuperAgentTicketView,
  SuperAgentWorktreeCleanupReport,
  SuperAgentWorktreeDiff,
  SuperAgentWorkingStateInput,
} from '../engine/ports';
import { createSuperAgentRuntime, type SuperAgentRuntime } from '../engine/runtime';
import {
  FEISHU_APP_SECRET_ENV,
  FEISHU_SOURCE_TYPE,
  FEISHU_VERIFICATION_TOKEN_ENV,
  feishuSource,
  feishuSourceConfig,
  resolveFeishuSecret,
} from '../sources/feishu';
import { GITHUB_SOURCE_TYPE, githubSource } from '../sources/github';
import type {
  SourceContext,
  SourceKind,
  SourceMessage,
  SourcePollResult,
  SourceSendResult,
} from '../sources/kind';
import { LOCAL_INBOX_TYPE, localInboxSource } from '../sources/localInbox';
import type { SourceCursor } from '../store/state';
import { createSuperAgentStore } from '../store/store';
import { createSuperAgentSessionHost, sessionSlug } from './sessionHost';
import {
  createWorktreeService,
  defaultWorktreeRunner,
  worktreeBranchName,
  worktreePathOf,
  type SuperAgentWorktreeCleanupRequest,
  type SuperAgentWorktreeCleanupResult,
  type SuperAgentWorktreeService,
  type SuperAgentWorktreeServiceOptions,
} from './worktree';

export const SUPERAGENT_STATE_SUBDIR = 'superagent';
export const SUPERAGENT_GITHUB_TOKEN_ENV_KEY = 'tokenEnv';

export class SuperAgentServiceError extends Error {
  readonly code: 'superagent.not_started' | 'superagent.no_workspace';

  constructor(code: SuperAgentServiceError['code'], message: string) {
    super(message);
    this.name = 'SuperAgentServiceError';
    this.code = code;
  }
}

export interface SuperAgentWorkspace {
  readonly workspaceId: string;
  readonly root: string;
}

export interface ISuperAgentService {
  readonly _serviceBrand: undefined;
  readonly workspace: SuperAgentWorkspace;
  resolveWorkspace(): Promise<SuperAgentWorkspace>;
  readonly runtime: SuperAgentRuntime;
  start(): Promise<void>;
  ensureStarted(): Promise<void>;
  stop(): Promise<void>;
  status(): SuperAgentServiceStatus;
  tickets(filter?: SuperAgentTicketFilter): readonly SuperAgentTicketView[];
  ticket(ticketId: string): SuperAgentTicketView | undefined;
  spaces(): readonly SuperAgentSpaceView[];
  space(spaceId: string): SuperAgentSpaceView | undefined;
  spaceContext(spaceId: string): SuperAgentSpaceContextResult;
  writeSpaceContext(
    spaceId: string,
    context: string,
    revision: string,
  ): Promise<SuperAgentSpaceContextResult>;
  createSpace(input: SuperAgentSpaceCreateInput): Promise<SuperAgentSpaceWriteResult>;
  updateSpace(
    spaceId: string,
    input: SuperAgentSpaceUpdateInput,
  ): Promise<SuperAgentSpaceWriteResult>;
  worktreeDiff(ticketId: string): Promise<SuperAgentWorktreeDiff | undefined>;
  sources(): readonly SuperAgentSourceView[];
  health(): SuperAgentHealthReport;
  policy(): Policy;
  updatePolicy(policy: Policy): Promise<SuperAgentPolicyChange>;
  resetPolicy(): Promise<SuperAgentPolicyChange>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stopTicket(ticketId: string, reason?: string): Promise<boolean>;
  retryTicket(ticketId: string): Promise<boolean>;
  resumeTicket(ticketId: string): Promise<boolean>;
  answerAttention(ticketId: string, answer: string, attentionId?: string): Promise<boolean>;
  workingState(ticketId?: string): readonly WorkingStateEntry[];
  rememberWorkingState(
    input: SuperAgentWorkingStateInput,
  ): Promise<WorkingStateEntry | undefined>;
  closeWorkingState(entryId: string): Promise<boolean>;
  intake(trigger: Trigger): Promise<SuperAgentIntakeResult>;
  dispatch(request: SuperAgentDispatchRequest): Promise<SuperAgentDispatchResult>;
  pollSource(sourceId: string): Promise<SuperAgentPollSummary>;
  recordSourceCursor(sourceId: string, cursor: SourceCursor): Promise<boolean>;
  drain(): Promise<SuperAgentDrainResult>;
}

export const ISuperAgentService = createDecorator<ISuperAgentService>('superAgentService');

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function superAgentStateDir(homeDir: string, workspaceId: string): string {
  return join(homeDir, SUPERAGENT_STATE_SUBDIR, sessionSlug(workspaceId));
}

export function superAgentSessionIsRetained(
  tickets: readonly SuperAgentTicketView[],
  sessionId: string,
): boolean {
  if (sessionId.length === 0) return false;
  return tickets.some(
    (view) =>
      view.ticket.ended === undefined &&
      view.ticket.assignment?.state === 'running' &&
      view.ticket.assignment.workerSessionId === sessionId,
  );
}

function sourceConfigWithToken(
  config: Readonly<Record<string, unknown>>,
  getEnv: (name: string) => string | undefined,
): Readonly<Record<string, unknown>> {
  const name = config[SUPERAGENT_GITHUB_TOKEN_ENV_KEY];
  if (typeof name !== 'string' || name.trim().length === 0) return config;
  const token = getEnv(name.trim());
  if (token === undefined || token.trim().length === 0) return config;
  return { ...config, token: token.trim() };
}

export function tokenizedGitHubSource(getEnv: (name: string) => string | undefined): SourceKind {
  return {
    type: githubSource.type,
    title: githubSource.title,
    parseConfig: githubSource.parseConfig,
    poll: (context: SourceContext): Promise<SourcePollResult> =>
      githubSource.poll({
        ...context,
        config: sourceConfigWithToken(context.config, getEnv),
      }),
    send: (context: SourceContext, message: SourceMessage): Promise<SourceSendResult> => {
      const send = githubSource.send;
      if (send === undefined) {
        return Promise.reject(new Error('the github source has no outgoing channel'));
      }
      return send({ ...context, config: sourceConfigWithToken(context.config, getEnv) }, message);
    },
  };
}

export function gitHubSourceConfig(
  config: SuperAgentGitHubConfig,
): Readonly<Record<string, unknown>> {
  return {
    repo: config.repo,
    ...(config.tokenEnv === undefined ? {} : { tokenEnv: config.tokenEnv }),
    ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    ...(config.me === undefined ? {} : { me: config.me }),
    ...(config.mention === undefined ? {} : { mention: config.mention }),
    ...(config.bots === undefined ? {} : { bots: config.bots }),
    ...(config.comments === undefined ? {} : { comments: config.comments }),
    ...(config.commentsOn === undefined ? {} : { commentsOn: config.commentsOn }),
    ...(config.issues === undefined ? {} : { issues: config.issues }),
    ...(config.pullRequests === undefined ? {} : { pullRequests: config.pullRequests }),
    perPage: Math.min(config.perPage ?? SUPERAGENT_DEFAULT_PER_PAGE, SUPERAGENT_MAX_PER_PAGE),
    ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
    ...(config.backfill === undefined ? {} : { backfill: config.backfill }),
  };
}

export function feishuSourceDefinitionConfig(
  config: SuperAgentFeishuConfig,
): Readonly<Record<string, unknown>> {
  return {
    appId: config.appId,
    ...(config.appSecretEnv === undefined ? {} : { appSecretEnv: config.appSecretEnv }),
    ...(config.verificationTokenEnv === undefined
      ? {}
      : { verificationTokenEnv: config.verificationTokenEnv }),
    ...(config.encryptKeyEnv === undefined ? {} : { encryptKeyEnv: config.encryptKeyEnv }),
    ...(config.mention === undefined ? {} : { mention: config.mention }),
    ...(config.allowedChats === undefined ? {} : { allowedChats: config.allowedChats }),
    ...(config.allowedUsers === undefined ? {} : { allowedUsers: config.allowedUsers }),
    ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
    ...(config.timestampToleranceMs === undefined
      ? {}
      : { timestampToleranceMs: config.timestampToleranceMs }),
  };
}

function feishuContextWithSecrets(
  context: SourceContext,
  config: SuperAgentFeishuConfig,
  getEnv: (name: string) => string | undefined,
): SourceContext {
  const parsed = feishuSourceConfig(config);
  const appSecret = resolveFeishuSecret('appSecret', parsed, getEnv);
  return appSecret === undefined
    ? context
    : { ...context, config: { ...context.config, appSecret } };
}

export function superAgentFeishuKind(
  config: SuperAgentFeishuConfig | undefined,
  getEnv: (name: string) => string | undefined,
): SourceKind {
  const enrich = (context: SourceContext): SourceContext =>
    config === undefined ? context : feishuContextWithSecrets(context, config, getEnv);
  return {
    type: feishuSource.type,
    title: feishuSource.title,
    parseConfig: feishuSource.parseConfig,
    poll: (context: SourceContext): Promise<SourcePollResult> => feishuSource.poll(enrich(context)),
    send: (context: SourceContext, message: SourceMessage): Promise<SourceSendResult> => {
      const send = feishuSource.send;
      if (send === undefined) {
        return Promise.reject(new Error('the feishu source has no outgoing channel'));
      }
      return send(enrich(context), message);
    },
  };
}

export function superAgentPolicy(config: SuperAgentConfig): Policy {
  const inboxAllowed = config.allowed.map((id) => ({
    source: SUPERAGENT_DEFAULT_INBOX_SOURCE_ID,
    id,
  }));
  const githubAllowed = (config.github?.allowed ?? config.allowed).map((id) => ({
    source: SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID,
    id,
  }));
  const githubBots = (config.github?.bots ?? []).map((id) => ({
    source: SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID,
    id,
  }));
  const feishuAllowed = (config.feishu?.allowedUsers ?? config.allowed).map((id) => ({
    source: SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
    id,
  }));
  const sources: Record<string, SourcePolicy> = {
    [SUPERAGENT_DEFAULT_INBOX_SOURCE_ID]: { allowed: inboxAllowed, bots: [], admission: {} },
  };
  if (config.github?.repo !== undefined && config.github.repo.trim().length > 0) {
    sources[SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID] = {
      allowed: githubAllowed,
      bots: githubBots,
      admission: {},
    };
  }
  if (config.feishu?.appId !== undefined && config.feishu.appId.trim().length > 0) {
    sources[SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID] = {
      allowed: feishuAllowed,
      bots: [],
      admission: {},
    };
  }
  const base = {
    acceptMode: config.acceptMode,
    rules: config.rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      enabled: rule.enabled,
      instruction: rule.instruction,
    })),
    sources,
  };
  return { version: policyVersion(base), ...base };
}

export interface SuperAgentWorktreeCleanupOptions {
  readonly worktrees: SuperAgentWorktreeService;
  readonly repoRoot: string;
  readonly stateDir: string;
}

export class SuperAgentWorktreeCleanup implements SuperAgentCleanupPort {
  private readonly worktrees: SuperAgentWorktreeService;
  private readonly repoRoot: string;
  private readonly stateDir: string;

  constructor(options: SuperAgentWorktreeCleanupOptions) {
    this.worktrees = options.worktrees;
    this.repoRoot = options.repoRoot;
    this.stateDir = options.stateDir;
  }

  async cleanupEndedTickets(
    tickets: readonly SuperAgentEndedTicket[],
  ): Promise<SuperAgentWorktreeCleanupReport> {
    if (tickets.length === 0) {
      return { offered: 0, removed: 0, kept: 0, failed: 0 };
    }
    const requests: SuperAgentWorktreeCleanupRequest[] = tickets.map((ticket) => ({
      repoRoot: this.repoRoot,
      stateDir: this.stateDir,
      ticketId: ticket.ticketId,
      title: ticket.title,
      ended: true,
    }));
    let results: readonly SuperAgentWorktreeCleanupResult[];
    try {
      results = await this.worktrees.cleanupWorktrees(requests);
    } catch (error) {
      return {
        offered: tickets.length,
        removed: 0,
        kept: 0,
        failed: tickets.length,
        detail: `worktree cleanup failed: ${messageOf(error)}`,
      };
    }
    let removed = 0;
    let failed = 0;
    let detail: string | undefined;
    for (const result of results) {
      if (result.removed) removed += 1;
      if (result.reason !== 'failed') continue;
      failed += 1;
      detail ??= result.detail ?? `${result.path}: cleanup failed`;
    }
    return {
      offered: tickets.length,
      removed,
      kept: tickets.length - removed,
      failed,
      ...(detail === undefined ? {} : { detail }),
    };
  }
}

export function superAgentSourceDefinitions(
  stateDir: string,
  config: SuperAgentConfig,
): readonly SuperAgentSourceDefinition[] {
  const definitions: SuperAgentSourceDefinition[] = [
    {
      id: SUPERAGENT_DEFAULT_INBOX_SOURCE_ID,
      kind: LOCAL_INBOX_TYPE,
      config: { dir: config.inboxDir ?? stateDir },
    },
  ];
  const github = config.github;
  if (github?.repo !== undefined && github.repo.trim().length > 0) {
    definitions.push({
      id: SUPERAGENT_DEFAULT_GITHUB_SOURCE_ID,
      kind: GITHUB_SOURCE_TYPE,
      config: gitHubSourceConfig(github),
    });
  }
  const feishu = config.feishu;
  if (feishu?.appId !== undefined && feishu.appId.trim().length > 0) {
    definitions.push({
      id: SUPERAGENT_DEFAULT_FEISHU_SOURCE_ID,
      kind: FEISHU_SOURCE_TYPE,
      config: feishuSourceDefinitionConfig(feishu),
    });
  }
  return definitions;
}

export class SuperAgentService implements ISuperAgentService {
  declare readonly _serviceBrand: undefined;

  private readonly bootstrap: IBootstrapService;
  private readonly config: IConfigService;
  private readonly sessions: ISessionManager;
  private readonly projects: IProjectInstanceManager;
  private readonly retention = registerSessionRetentionContribution({
    id: 'superagent',
    retains: (handle) => {
      const runtime = this.runtimeValue;
      if (runtime === undefined) return false;
      return superAgentSessionIsRetained(runtime.listTickets({ limit: 1_000 }), handle.id);
    },
  });
  private runtimeValue: SuperAgentRuntime | undefined;
  private worktreesValue: SuperAgentWorktreeService | undefined;
  private workspaceValue: SuperAgentWorkspace | undefined;
  private startPromise: Promise<void> | undefined;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @ISessionManager sessions: ISessionManager,
    @IProjectInstanceManager projects: IProjectInstanceManager,
  ) {
    this.bootstrap = bootstrap;
    this.config = config;
    this.sessions = sessions;
    this.projects = projects;
  }

  get workspace(): SuperAgentWorkspace {
    return this.ensureWorkspace();
  }

  get runtime(): SuperAgentRuntime {
    return this.ensureRuntime();
  }

  start(): Promise<void> {
    if (this.startPromise === undefined) {
      this.startPromise = this.startOnce().catch((error: unknown) => {
        this.startPromise = undefined;
        throw error;
      });
    }
    return this.startPromise;
  }

  ensureStarted(): Promise<void> {
    return this.start();
  }

  async stop(): Promise<void> {
    this.startPromise = undefined;
    const runtime = this.runtimeValue;
    this.runtimeValue = undefined;
    this.workspaceValue = undefined;
    this.worktreesValue = undefined;
    if (runtime !== undefined) await runtime.stop();
  }

  status(): SuperAgentServiceStatus {
    const runtime = this.runtimeValue;
    const base = runtime !== undefined ? runtime.status() : this.unstartedStatus();
    return { ...base, setup: this.setupReport() };
  }

  private setupReport(): SuperAgentSetupReport {
    const config = this.configValue();
    const policy =
      this.runtimeValue !== undefined
        ? this.runtimeValue.policy()
        : superAgentPolicy(config);
    const problems = setupProblems({ policy, sourceIssues: this.sourceIssues(config) });
    return { ready: problems.length === 0, problems };
  }

  private sourceIssues(config: SuperAgentConfig): readonly SetupProblem[] {
    const issues: SetupProblem[] = [];
    const hasEnv = (name: string | undefined): boolean => {
      if (name === undefined) return false;
      const value = this.bootstrap.getEnv(name);
      return value !== undefined && value.length > 0;
    };
    const github = config.github;
    if (github?.repo !== undefined && github.repo.trim().length > 0) {
      const ready = hasEnv(github.tokenEnv) || hasEnv('GITHUB_TOKEN') || hasEnv('GH_TOKEN');
      if (!ready) {
        issues.push({
          code: 'github_token_missing',
          detail: `The GitHub source has no token: set ${github.tokenEnv ?? 'its token_env variable'} (or GITHUB_TOKEN / GH_TOKEN) in the environment.`,
          setting: 'superagent.github.token_env',
        });
      }
    }
    const feishu = config.feishu;
    if (feishu?.appId !== undefined && feishu.appId.trim().length > 0) {
      const secretName = feishu.appSecretEnv ?? FEISHU_APP_SECRET_ENV;
      const verificationName = feishu.verificationTokenEnv ?? FEISHU_VERIFICATION_TOKEN_ENV;
      const secretReady = hasEnv(secretName);
      const verificationReady = hasEnv(verificationName);
      if (!secretReady || !verificationReady) {
        issues.push({
          code: 'feishu_secret_missing',
          detail: `The Feishu source is missing its ${secretReady ? 'verification token' : 'app secret'}: set ${secretReady ? verificationName : secretName} in the environment.`,
          setting: 'superagent.feishu',
        });
      }
    }
    return issues;
  }

  tickets(filter: SuperAgentTicketFilter = {}): readonly SuperAgentTicketView[] {
    return this.runtime.listTickets(filter).map((view) => this.withWorktree(view));
  }

  ticket(ticketId: string): SuperAgentTicketView | undefined {
    const view = this.runtime.getTicket(ticketId);
    return view === undefined ? undefined : this.withWorktree(view);
  }

  spaces(): readonly SuperAgentSpaceView[] {
    return this.runtime.engine.spaces();
  }

  space(spaceId: string): SuperAgentSpaceView | undefined {
    return this.runtime.engine.space(spaceId);
  }

  spaceContext(spaceId: string): SuperAgentSpaceContextResult {
    return this.runtime.engine.spaceContext(spaceId);
  }

  writeSpaceContext(
    spaceId: string,
    context: string,
    revision: string,
  ): Promise<SuperAgentSpaceContextResult> {
    return this.runtime.engine.writeSpaceContext(spaceId, context, revision);
  }

  createSpace(input: SuperAgentSpaceCreateInput): Promise<SuperAgentSpaceWriteResult> {
    return this.runtime.engine.createSpace(input);
  }

  updateSpace(
    spaceId: string,
    input: SuperAgentSpaceUpdateInput,
  ): Promise<SuperAgentSpaceWriteResult> {
    return this.runtime.engine.updateSpace(spaceId, input);
  }

  async worktreeDiff(ticketId: string): Promise<SuperAgentWorktreeDiff | undefined> {
    const view = this.ticket(ticketId);
    const worktrees = this.worktreesValue;
    if (view?.worktree === undefined || worktrees === undefined || worktrees.diff === undefined) {
      return undefined;
    }
    const diff = await worktrees.diff({ path: view.worktree.path });
    return diff;
  }

  private withWorktree(view: SuperAgentTicketView): SuperAgentTicketView {
    const workspace = this.ensureWorkspace();
    const request = {
      repoRoot: workspace.root,
      stateDir: superAgentStateDir(this.bootstrap.homeDir, workspace.workspaceId),
      ticketId: view.ticket.id,
      title: view.ticket.title,
    };
    return {
      ...view,
      worktree: { path: worktreePathOf(request), branch: worktreeBranchName(request) },
    };
  }

  sources(): readonly SuperAgentSourceView[] {
    return this.runtime.sources();
  }

  health(): SuperAgentHealthReport {
    return this.runtime.health();
  }

  policy(): Policy {
    return this.runtime.policy();
  }

  updatePolicy(policy: Policy): Promise<SuperAgentPolicyChange> {
    return this.runtime.updatePolicy(policy);
  }

  resetPolicy(): Promise<SuperAgentPolicyChange> {
    return this.runtime.updatePolicy(superAgentPolicy(this.configValue()), 'config');
  }

  pause(): Promise<void> {
    return this.runtime.pause();
  }

  resume(): Promise<void> {
    return this.runtime.resume();
  }

  stopTicket(ticketId: string, reason?: string): Promise<boolean> {
    return this.runtime.stopTicket(ticketId, reason);
  }

  retryTicket(ticketId: string): Promise<boolean> {
    return this.runtime.retryTicket(ticketId);
  }

  resumeTicket(ticketId: string): Promise<boolean> {
    return this.runtime.resumeTicket(ticketId);
  }

  answerAttention(ticketId: string, answer: string, attentionId?: string): Promise<boolean> {
    return this.runtime.answerAttention(ticketId, answer, attentionId);
  }

  workingState(ticketId?: string): readonly WorkingStateEntry[] {
    return this.runtime.engine.workingState(ticketId);
  }

  rememberWorkingState(
    input: SuperAgentWorkingStateInput,
  ): Promise<WorkingStateEntry | undefined> {
    return this.runtime.engine.rememberWorkingState(input);
  }

  closeWorkingState(entryId: string): Promise<boolean> {
    return this.runtime.engine.closeWorkingState(entryId);
  }

  intake(trigger: Trigger): Promise<SuperAgentIntakeResult> {
    return this.runtime.intake(trigger);
  }

  dispatch(request: SuperAgentDispatchRequest): Promise<SuperAgentDispatchResult> {
    return this.runtime.dispatch({
      title: request.title,
      scope: request.scope,
      instruction: request.instruction,
      actor: {
        source: SUPERAGENT_DEFAULT_OPERATOR_SOURCE_ID,
        id: SUPERAGENT_OPERATOR_ACTOR_ID,
      },
      ...(request.sessionId === undefined ? {} : { sessionId: request.sessionId }),
      ...(request.space === undefined ? {} : { space: request.space }),
    });
  }

  pollSource(sourceId: string): Promise<SuperAgentPollSummary> {
    return this.runtime.pollSource(sourceId);
  }

  recordSourceCursor(sourceId: string, cursor: SourceCursor): Promise<boolean> {
    return this.runtime.recordSourceCursor(sourceId, cursor);
  }

  drain(): Promise<SuperAgentDrainResult> {
    return this.runtime.drain();
  }

  private async startOnce(): Promise<void> {
    await this.config.ready;
    const workspace = await this.resolveWorkspace();
    const config = this.configValue();
    const policy = superAgentPolicy(config);
    const existing = this.runtimeValue;
    if (existing !== undefined && this.runtimeIsStale(existing, workspace, policy)) {
      this.runtimeValue = undefined;
      await existing.stop();
    }
    const runtime = this.runtimeFor(workspace, config, policy);
    await runtime.start();
  }

  private runtimeIsStale(
    runtime: SuperAgentRuntime,
    workspace: SuperAgentWorkspace,
    policy: Policy,
  ): boolean {
    if (runtime.status().workspaceId !== workspace.workspaceId) return true;
    const live = runtime.policy();
    if (policyOriginOf(live) === 'api') return false;
    return policyVersion(live) !== policyVersion(policy);
  }

  private configValue(): SuperAgentConfig {
    const value = this.config.get<Partial<SuperAgentConfig> | undefined>(SUPERAGENT_SECTION);
    if (value === undefined) {
      return {
        acceptMode: 'observe',
        maxWorkers: 3,
        reviewReady: false,
        allowed: [],
        rules: [...SUPERAGENT_DEFAULT_RULES],
      };
    }
    return {
      acceptMode: value.acceptMode ?? 'observe',
      maxWorkers: value.maxWorkers ?? 3,
      reviewReady: value.reviewReady ?? false,
      ...(value.routerModel === undefined ? {} : { routerModel: value.routerModel }),
      ...(value.workerModel === undefined ? {} : { workerModel: value.workerModel }),
      allowed: value.allowed ?? [],
      rules: value.rules ?? [...SUPERAGENT_DEFAULT_RULES],
      ...(value.workspaceId === undefined ? {} : { workspaceId: value.workspaceId }),
      ...(value.pollIntervalMs === undefined ? {} : { pollIntervalMs: value.pollIntervalMs }),
      ...(value.drainIntervalMs === undefined ? {} : { drainIntervalMs: value.drainIntervalMs }),
      ...(value.sourceStaleMs === undefined ? {} : { sourceStaleMs: value.sourceStaleMs }),
      ...(value.workerInactiveMs === undefined
        ? {}
        : { workerInactiveMs: value.workerInactiveMs }),
      ...(value.attentionTtlMs === undefined ? {} : { attentionTtlMs: value.attentionTtlMs }),
      ...(value.inboxDir === undefined ? {} : { inboxDir: value.inboxDir }),
      ...(value.worktreeSetupScript === undefined
        ? {}
        : { worktreeSetupScript: value.worktreeSetupScript }),
      ...(value.github === undefined ? {} : { github: value.github }),
      ...(value.feishu === undefined ? {} : { feishu: value.feishu }),
    };
  }

  async resolveWorkspace(): Promise<SuperAgentWorkspace> {
    if (this.workspaceValue !== undefined) return this.workspaceValue;
    await this.config.ready;
    const cwd = this.bootstrap.cwd;
    const configured = this.configValue().workspaceId;
    try {
      const workspace =
        configured === undefined ? await this.workspaceForCwd(cwd) : await this.workspaceById(configured);
      this.workspaceValue = workspace;
      return workspace;
    } catch (error) {
      if (error instanceof SuperAgentServiceError) throw error;
      throw new SuperAgentServiceError(
        'superagent.no_workspace',
        `superagent found no project to attach to (cwd ${cwd}): ${messageOf(error)}`,
      );
    }
  }

  private async workspaceById(workspaceId: string): Promise<SuperAgentWorkspace> {
    const live = this.projects.get(workspaceId);
    if (live !== undefined) return { workspaceId: live.id, root: live.root };
    try {
      return await this.acquireWorkspace({ workspaceId });
    } catch (error) {
      throw new SuperAgentServiceError(
        'superagent.no_workspace',
        `superagent workspace_id "${workspaceId}" does not name a project: ${messageOf(error)}`,
      );
    }
  }

  private async workspaceForCwd(cwd: string): Promise<SuperAgentWorkspace> {
    const live = this.projects.findContaining(cwd);
    if (live !== undefined) return { workspaceId: live.id, root: live.root };
    return this.acquireWorkspace({ root: cwd });
  }

  private async acquireWorkspace(ref: WorkspaceInstanceRef): Promise<SuperAgentWorkspace> {
    const lease = await this.projects.acquire(ref);
    try {
      return { workspaceId: lease.instance.id, root: lease.instance.root };
    } finally {
      lease.dispose();
    }
  }

  private ensureWorkspace(): SuperAgentWorkspace {
    if (this.workspaceValue !== undefined) return this.workspaceValue;
    const configured = this.configValue().workspaceId;
    const cwd = this.bootstrap.cwd;
    const chosen =
      (configured === undefined ? undefined : this.projects.get(configured)) ??
      this.projects.findContaining(cwd) ??
      this.projects.list()[0];
    if (chosen === undefined) {
      throw new SuperAgentServiceError(
        'superagent.no_workspace',
        `superagent has no workspace yet; start the service or open a repository first (cwd ${cwd})`,
      );
    }
    this.workspaceValue = { workspaceId: chosen.id, root: chosen.root };
    return this.workspaceValue;
  }

  private ensureRuntime(): SuperAgentRuntime {
    if (this.runtimeValue !== undefined) return this.runtimeValue;
    const workspace = this.ensureWorkspace();
    const config = this.configValue();
    this.runtimeValue = this.runtimeFor(workspace, config, superAgentPolicy(config));
    return this.runtimeValue;
  }

  private runtimeFor(
    workspace: SuperAgentWorkspace,
    config: SuperAgentConfig,
    policy: Policy,
  ): SuperAgentRuntime {
    if (this.runtimeValue !== undefined) return this.runtimeValue;
    const stateDir = superAgentStateDir(this.bootstrap.homeDir, workspace.workspaceId);
    const setupOptions: SuperAgentWorktreeServiceOptions =
      config.worktreeSetupScript === undefined
        ? {}
        : { setupScript: config.worktreeSetupScript };
    const worktrees = createWorktreeService(defaultWorktreeRunner, setupOptions);
    this.worktreesValue = worktrees;
    const sessionHost = createSuperAgentSessionHost({
      workspaceId: workspace.workspaceId,
      sessions: this.sessions,
      worktrees,
      stateDir: () => stateDir,
      ...(config.routerModel === undefined ? {} : { routerModel: config.routerModel }),
      ...(config.workerModel === undefined ? {} : { workerModel: config.workerModel }),
      workspaceRoot: (workspaceId) =>
        workspaceId === workspace.workspaceId
          ? workspace.root
          : this.projects.get(workspaceId)?.root,
    });
    const runtime = createSuperAgentRuntime({
      workspaceId: workspace.workspaceId,
      store: createSuperAgentStore({ dir: stateDir }),
      sessions: sessionHost,
      cleanup: new SuperAgentWorktreeCleanup({
        worktrees,
        repoRoot: workspace.root,
        stateDir,
      }),
      kinds: [
        localInboxSource,
        tokenizedGitHubSource((name) => this.bootstrap.getEnv(name)),
        superAgentFeishuKind(config.feishu, (name) => this.bootstrap.getEnv(name)),
      ],
      sources: superAgentSourceDefinitions(stateDir, config),
      policy,
      maxWorkers: config.maxWorkers,
      reviewReady: config.reviewReady,
      ...(config.pollIntervalMs === undefined ? {} : { pollIntervalMs: config.pollIntervalMs }),
      ...(config.drainIntervalMs === undefined ? {} : { drainIntervalMs: config.drainIntervalMs }),
      ...(config.sourceStaleMs === undefined ? {} : { sourceStaleMs: config.sourceStaleMs }),
      ...(config.workerInactiveMs === undefined
        ? {}
        : { workerInactiveMs: config.workerInactiveMs }),
      ...(config.attentionTtlMs === undefined ? {} : { attentionTtlMs: config.attentionTtlMs }),
    });
    this.runtimeValue = runtime;
    return runtime;
  }

  private unstartedStatus(): SuperAgentStatus {
    const config = this.configValue();
    return {
      workspaceId: this.workspaceValue?.workspaceId ?? config.workspaceId ?? '',
      started: false,
      paused: false,
      policyVersion: policyWithOrigin(superAgentPolicy(config), 'config').version,
      acceptMode: config.acceptMode,
      tickets: { open: 0, ended: 0, attention: 0, review: 0, working: 0, idle: 0 },
      evaluations: 0,
      effects: 0,
      sources: 0,
      health: { ok: true, errors: 0 },
      lastEventSeq: 0,
      updatedAt: Date.now(),
    };
  }
}

export function describeSuperAgentError(error: unknown): string {
  if (error instanceof SuperAgentServiceError) return `${error.code}: ${error.message}`;
  return messageOf(error);
}

export * from '../sources/feishu';
