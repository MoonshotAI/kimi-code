import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { abortable } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { WarningIssued } from '#/agent/profile/profileOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type { PermissionPolicyContext } from '#/agent/permissionPolicy/types';
import {
  IBashParserService,
  normalizeBashCommandName,
  type BashParseResult,
  type BashSyntaxNode,
} from '#/app/bashParser/bashParser';
import { IFlagService } from '#/app/flag/flag';
import { userWroteInTurn } from '#/features/project/forwardedWords';
import { IProjectWorktreeService } from '#/features/project/projectWorktrees';
import { isProjectThreadAgent } from '#/features/project/projectTypes';
import { ISessionProjectService } from '#/features/project/projectSession';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentParentAgentId } from '#/session/agentLifecycle/subagentMetadata';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IWireService } from '#/wire/wire';
import type { Message } from '@moonshot-ai/core/llm/message';
import { inputTotal } from '@moonshot-ai/core/llm/usage';

import {
  AutoReviewAncestryRecorded,
  AutoReviewCompleted,
  autoReviewAncestryKey,
  autoReviewCallDecisionsKey,
  type AutoReviewAncestry,
} from './autoReviewEvents';
import { createAutoReviewReviewer, isProjectMerge } from './autoReviewGate';
import { AUTO_REVIEW_FLAG_ID } from './flag';
import {
  buildReviewMessages,
  extractAuthorization,
  renderReviewRequest,
  type ReviewCallDecisions,
  type ReviewGitStatus,
  type ReviewText,
} from './context';
import {
  branchEntries,
  briefMessageIds,
  conversationOf,
  coordinatorHistory,
  projectInstructionsEntries,
  projectThreadHistory,
  type Conversation,
} from './projectChat';
import {
  IAutoReviewService,
  ISessionAutoReviewService,
  type AutoReviewOutcome,
  type SessionReviewResult,
} from './review';

const MAX_GIT_STATUS_ENTRIES = 50;
const BASH_PARSE_OPTIONS = { timeoutMs: 500, maxNodes: 10_000 } as const;
const GIT_STATUS_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'add',
  'stage',
  'commit',
  'push',
  'reset',
  'clean',
  'checkout',
  'restore',
  'switch',
  'rm',
  'mv',
  'stash',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'am',
  'apply',
  'update-index',
  'read-tree',
  'checkout-index',
]);
const FILE_REMOVING_COMMANDS: ReadonlySet<string> = new Set(['rm', 'rmdir']);
const EMPTY_ANCESTRY: AutoReviewAncestry = { authorization: [], callDecisions: {} };

interface WorkToMerge {
  readonly id: string;
  readonly title: string;
  /** The branch it goes into. */
  readonly into: string;
}

export class AutoReviewService extends Service implements IAutoReviewService {
  declare readonly _serviceBrand: undefined;
  private warnedUnavailable = false;

  constructor(
    @IFlagService flags: IFlagService,
    @IAgentPermissionModeService modeService: IAgentPermissionModeService,
    @IAgentPermissionPolicyService policyService: IAgentPermissionPolicyService,
    @IAgentPermissionGate permissionGate: IAgentPermissionGate,
    @IAgentStateService private readonly states: IAgentStateService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @ISessionAutoReviewService private readonly sessionReview: ISessionAutoReviewService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ref(ISessionWorkdir) private readonly workdir: LiveRef<ISessionWorkdir>,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ILogService private readonly log: ILogService,
    @IBashParserService private readonly bashParser: IBashParserService,
    @ref(ISessionThreadsService) private readonly threads?: LiveRef<ISessionThreadsService>,
    @ref(ISessionProjectService) private readonly project?: LiveRef<ISessionProjectService>,
    @ref(IProjectWorktreeService) private readonly worktrees?: LiveRef<IProjectWorktreeService>,
  ) {
    super();
    this._register(this.states.contributeState(autoReviewCallDecisionsKey));
    this._register(this.states.contributeState(autoReviewAncestryKey));
    this._register(dispatcher.afterRestore('autoReview', async () => {
      if (
        flags.enabled(AUTO_REVIEW_FLAG_ID) &&
        this.scopeContext.agentId !== MAIN_AGENT_ID &&
        this.states.get(autoReviewAncestryKey) === undefined &&
        this.loop.history().length === 0
      ) {
        await this.dispatcher.dispatch(new AutoReviewAncestryRecorded({
          agentId: this.scopeContext.agentId,
          ...ancestrySnapshotOf(this.scopeContext, agentLifecycle),
        }));
      }
    }));
    this._register(
      permissionGate.registerReviewer(
        createAutoReviewReviewer(flags, modeService, policyService, this, isProjectThreadAgent(this.scopeContext.meta), (context) =>
          this.userWroteInTurn(context),
        ),
      ),
    );
  }

  inheritedAuthorization(): readonly ReviewText[] {
    return this.ancestry().authorization;
  }

  humanAuthorization(): readonly ReviewText[] {
    const briefIds = this.briefIds();
    const history = this.loop.history();
    const written = briefIds.size === 0 ? history : history.filter(({ id }) => id === undefined || !briefIds.has(id));
    const own = extractAuthorization(written).filter((entry) => entry.role === 'human-instruction');
    return [...this.inheritedAuthorization(), ...own];
  }

  callDecisions(): ReviewCallDecisions {
    return { ...this.ancestry().callDecisions, ...this.states.get(autoReviewCallDecisionsKey) };
  }

  async review(
    context: PermissionPolicyContext,
    trigger: string,
  ): Promise<AutoReviewOutcome> {
    const startedAt = Date.now();
    let modelAlias = '';
    let result: SessionReviewResult;
    try {
      this.sessionReview.assertConfigValid();
      modelAlias = this.loop.resolveModelContext().modelAlias;
      const binding = await this.sessionReview.resolveBinding(modelAlias, context.signal);
      context.signal.throwIfAborted();
      modelAlias = binding.modelAlias;
      const messages = await this.buildMessages(context, context.signal);
      result = await this.sessionReview.execute({
        agentContext: this.scopeContext.agentContext,
        turnId: context.turnId,
        binding,
        signal: context.signal,
        messages,
        ...(isProjectThreadAgent(this.scopeContext.meta) ? { projectChat: true as const } : {}),
        ...(isProjectMerge(context) ? { projectMerge: true as const } : {}),
      });
      context.signal.throwIfAborted();
    } catch (error) {
      context.signal.throwIfAborted();
      const config = error instanceof Error2 && error.code === ErrorCodes.CONFIG_INVALID;
      result = {
        outcome: {
          decision: 'failed',
          kind: config ? 'config' : 'unavailable',
          failureReason: config ? 'config' : 'other',
          reason: error instanceof Error ? error.message : String(error),
        },
      };
    }
    const { outcome, usage, requestId } = result;
    const durationMs = Date.now() - startedAt;
    const risk = 'risk' in outcome ? outcome.risk : undefined;
    const reason = 'reason' in outcome ? outcome.reason : undefined;
    void this.dispatcher.dispatch(new AutoReviewCompleted({
      agentId: this.scopeContext.agentId,
      turnId: context.turnId,
      toolCallId: context.toolCall.id,
      toolName: context.toolCall.name,
      triggerPolicy: trigger,
      model: modelAlias,
      decision: outcome.decision,
      ...(risk === undefined ? {} : { risk }),
      ...(outcome.decision === 'failed' ? { failureKind: outcome.kind } : {}),
      ...(reason === undefined ? {} : { reason }),
      durationMs,
    }));
    if (outcome.decision === 'failed') {
      this.log.warn('auto review failed', {
        model: modelAlias,
        tool: context.toolCall.name,
        kind: outcome.kind,
        reason: outcome.reason,
      });
      if (outcome.kind === 'unavailable' && outcome.failureReason !== 'deadline' && !this.warnedUnavailable) {
        this.warnedUnavailable = true;
        void this.dispatcher.dispatch(new WarningIssued({
          agentId: this.scopeContext.agentId,
          code: 'auto_review_unavailable',
          message: `Tool approval review is unavailable (${outcome.reason}); falling back to normal permission handling.`,
        }));
      }
    } else {
      this.warnedUnavailable = false;
    }
    this.telemetry.track2('auto_review_decision', {
      turn_id: context.turnId,
      tool_call_id: context.toolCall.id,
      tool_name: context.toolCall.name,
      trigger_policy: trigger,
      model: modelAlias,
      decision: outcome.decision,
      ...(risk === undefined ? {} : { risk }),
      ...(outcome.decision === 'failed'
        ? { failure_kind: outcome.kind, failure_reason: outcome.failureReason }
        : {}),
      duration_ms: durationMs,
      ...(usage === undefined
        ? {}
        : {
            input_tokens: inputTotal(usage),
            output_tokens: usage.output,
            input_cache_read: usage.inputCacheRead,
            input_cache_creation: usage.inputCacheCreation,
          }),
      ...(requestId === undefined ? {} : { request_id: requestId }),
    });
    return outcome;
  }

  private ancestry(): AutoReviewAncestry {
    return this.states.get(autoReviewAncestryKey) ?? EMPTY_ANCESTRY;
  }

  private async buildMessages(
    context: PermissionPolicyContext,
    signal: AbortSignal,
  ): Promise<readonly Message[]> {
    const history = this.loop.history();
    const cwd = this.workspace.workDir;
    const projectInstructions = await abortable(this.sessionReview.projectInstructions(), signal);
    const gitStatus = await abortable(this.readGitStatus(cwd, context), signal);
    if (isProjectThreadAgent(this.scopeContext.meta)) {
      const standing = await abortable(this.projectEntries(), signal);
      return renderReviewRequest(
        [...standing, ...this.projectThreadHistory()],
        projectInstructions.agentsMd,
        projectInstructions.agentsMdPaths,
        cwd,
        context,
        gitStatus,
      );
    }
    if (isProjectMerge(context)) {
      const [standing, work] = await abortable(Promise.all([this.instructionsEntries(), this.workToMerge(context)]), signal);
      return renderReviewRequest(
        [...standing, ...this.coordinatorHistory(context, work)],
        projectInstructions.agentsMd,
        projectInstructions.agentsMdPaths,
        cwd,
        { ...context, args: { ...(context.args as object), work: work.map(({ title, into }) => ({ title, into })) } },
        gitStatus,
      );
    }
    return buildReviewMessages(
      history,
      this.inheritedAuthorization(),
      projectInstructions.agentsMd,
      projectInstructions.agentsMdPaths,
      cwd,
      context,
      this.bashParser,
      this.callDecisions(),
      gitStatus,
    );
  }

  /** Read for each review, so a change of the Instructions counts at once. */
  private async projectEntries(): Promise<readonly unknown[]> {
    const [instructions, threads] = await Promise.all([
      this.instructionsEntries(),
      this.threads?.current?.list().catch(() => []),
    ]);
    return [...instructions, ...branchEntries(threads ?? [], this.scopeContext.agentId)];
  }

  private async instructionsEntries(): Promise<readonly unknown[]> {
    return projectInstructionsEntries(await this.project?.current?.instructionsForReview?.().catch(() => undefined));
  }

  private userWroteInTurn({ turnId, toolCall }: PermissionPolicyContext): boolean {
    return userWroteInTurn(this.loop, turnId, toolCall.id);
  }

  private async workToMerge({ args }: PermissionPolicyContext): Promise<readonly WorkToMerge[]> {
    const ids = (args as { readonly thread_ids?: readonly string[] }).thread_ids ?? [];
    const projectId = this.project?.current?.projectId;
    const records = projectId === undefined ? [] : await this.worktrees?.current?.list(projectId).catch(() => []);
    return ids.map((id) => ({
      id,
      title: this.threads?.current?.getSync(id)?.title ?? id,
      into: records?.find((record) => (record.threadId ?? record.lastThreadId) === id)?.targetBranch ?? 'unknown',
    }));
  }

  /** When the user has just written, that message is the newest word; otherwise a restriction may stand in a sub-session. */
  private coordinatorHistory(context: PermissionPolicyContext, work: readonly WorkToMerge[]): readonly unknown[] {
    const own = this.conversationOf(MAIN_AGENT_ID) ?? { messages: this.loop.history(), waiting: [], times: new Map() };
    const subSessions = this.userWroteInTurn(context)
      ? []
      : work.map(({ id, title }) => ({ title, conversation: this.conversationOf(id), briefIds: this.briefIdsOf(id) }));
    return coordinatorHistory(own, subSessions, this.bashParser, this.callDecisions());
  }

  private conversationOf(agentId: string): Conversation | undefined {
    const agent = this.agentLifecycle.handleOf(agentId)?.accessor;
    return agent === undefined ? undefined : conversationOf(agent.get(IAgentLoopService), agent.get(IWireService));
  }

  /** The coordinator's brief where it is stored as a message of the user; empty for agents that are no thread. */
  private briefIds(): ReadonlySet<string> {
    const { agentId, meta } = this.scopeContext;
    return isProjectThreadAgent(meta) ? this.briefIdsOf(agentId) : new Set();
  }

  private briefIdsOf(agentId: string): ReadonlySet<string> {
    const brief = this.threads?.current?.getSync(agentId)?.brief;
    const wire = this.agentLifecycle.handleOf(agentId)?.accessor.get(IWireService);
    return brief === undefined || wire === undefined ? new Set() : briefMessageIds(wire, brief);
  }

  /** The user's words in the project chat are read for each review: the snapshot of the start gets out of date. */
  private projectThreadHistory(): readonly unknown[] {
    const threadId = this.scopeContext.agentId;
    return projectThreadHistory(
      { ...(this.conversationOf(threadId) ?? { messages: this.loop.history(), times: new Map() }), threadId, briefIds: this.briefIds() },
      this.conversationOf(MAIN_AGENT_ID),
      this.bashParser,
      this.callDecisions(),
    );
  }

  private async readGitStatus(
    cwd: string,
    context: PermissionPolicyContext,
  ): Promise<ReviewGitStatus | undefined> {
    const git = this.workdir?.current?.git;
    if (git === undefined) return undefined;
    if (context.toolCall.name !== 'Bash') return undefined;
    if (!isRecord(context.args) || typeof context.args['command'] !== 'string') return undefined;
    if (!commandNeedsGitStatus(this.bashParser.parse(context.args['command'], BASH_PARSE_OPTIONS))) {
      return undefined;
    }
    const argCwd = typeof context.args['cwd'] === 'string' && context.args['cwd'].length > 0
      ? context.args['cwd']
      : undefined;
    const targetCwd = argCwd === undefined ? cwd : this.workspace.resolve(argCwd);
    if (!this.workspace.isWithin(targetCwd)) return undefined;
    try {
      const status = await git.statusAt(targetCwd, { includePullRequest: false, includeStats: false });
      const keys = Object.keys(status.entries);
      if (keys.length === 0) return { cwd: targetCwd, branch: status.branch, clean: true };
      const entries = Object.fromEntries(
        keys.slice(0, MAX_GIT_STATUS_ENTRIES).map((key) => [key, status.entries[key]!]),
      );
      return { cwd: targetCwd, branch: status.branch, clean: false, entries };
    } catch {
      return undefined;
    }
  }
}

export function ancestrySnapshotOf(
  scope: Pick<IAgentScopeContext, 'meta' | 'forkedFrom'>,
  agentLifecycle: Pick<IAgentLifecycleService, 'handleOf'>,
): AutoReviewAncestry {
  const forkSourceId = scope.meta?.forkedFrom ?? scope.forkedFrom;
  if (forkSourceId !== undefined) {
    const source = agentLifecycle.handleOf(forkSourceId)?.accessor.get(IAutoReviewService);
    return source === undefined
      ? EMPTY_ANCESTRY
      : { authorization: source.inheritedAuthorization(), callDecisions: source.callDecisions() };
  }
  const parentId = subagentParentAgentId(scope.meta) ?? scope.meta?.parentAgentId ?? MAIN_AGENT_ID;
  const parent = agentLifecycle.handleOf(parentId)?.accessor.get(IAutoReviewService);
  return parent === undefined ? EMPTY_ANCESTRY : { authorization: parent.humanAuthorization(), callDecisions: {} };
}

function commandNeedsGitStatus(result: BashParseResult): boolean {
  if (!result.ok || result.hasError) return true;
  const stack: BashSyntaxNode[] = [result.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'command' && invocationNeedsGitStatus(node)) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

function invocationNeedsGitStatus(node: BashSyntaxNode): boolean {
  const nameIndex = node.children.findIndex((child) => child.type === 'command_name');
  const nameNode = nameIndex < 0 ? undefined : node.children[nameIndex]!;
  if (nameNode?.children.length !== 1) return true;
  const name = normalizeBashCommandName(nameNode.children[0]!.text);
  if (FILE_REMOVING_COMMANDS.has(name)) return true;
  if (name !== 'git') return false;
  return node.children
    .slice(nameIndex + 1)
    .some((child) => child.type === 'word' && GIT_STATUS_SUBCOMMANDS.has(child.text));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
