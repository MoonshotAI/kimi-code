import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { abortable } from '#/_base/utils/abort';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { WarningIssued } from '#/agent/profile/profileOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import {
  IBashParserService,
  normalizeBashCommandName,
  type BashParseResult,
  type BashSyntaxNode,
} from '#/app/bashParser/bashParser';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentParentAgentId } from '#/session/agentLifecycle/subagentMetadata';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import type { Message } from '@moonshot-ai/core/llm/message';

import {
  AutoReviewAncestryRecorded,
  AutoReviewCompleted,
  AutoReviewStarted,
  autoReviewAncestryKey,
  autoReviewCallDecisionsKey,
  type AutoReviewAncestry,
} from './autoReviewEvents';
import { createAutoReviewReviewer } from './autoReviewGate';
import { AUTO_REVIEW_SECTION, type AutoReviewConfig } from './configSection';
import { AUTO_REVIEW_FLAG_ID } from './flag';
import {
  buildReviewMessages,
  extractAuthorization,
  sameAuthorization,
  type ReviewCallDecision,
  type ReviewCallDecisions,
  type ReviewGitStatus,
  type ReviewText,
} from './context';
import {
  IAutoReviewService,
  ISessionAutoReviewService,
  type AutoReviewOutcome,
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
const AUTHORIZATION_CHANGED_REASON = 'Authorization changed during review.';
const MAX_REVIEW_RUNS = 2;
const EMPTY_ANCESTRY: AutoReviewAncestry = { authorization: [], callDecisions: {} };

interface ReviewSnapshot {
  readonly history: readonly ContextMessage[];
  readonly authorization: readonly ReviewText[];
  readonly callDecisions: Record<string, ReviewCallDecision>;
  readonly cwd: string;
  readonly messages: readonly Message[];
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
    @IConfigService private readonly configService: IConfigService,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @IAgentLifecycleService agentLifecycle: IAgentLifecycleService,
    @ref(ISessionWorkdir) private readonly workdir: LiveRef<ISessionWorkdir>,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ILogService private readonly log: ILogService,
    @IBashParserService private readonly bashParser: IBashParserService,
  ) {
    super();
    this._register(this.states.contributeState(autoReviewCallDecisionsKey));
    this._register(this.states.contributeState(autoReviewAncestryKey));
    this._register(dispatcher.hooks.onDidRestore.register('autoReview', async (_ctx, next) => {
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
      await next();
    }));
    this._register(
      permissionGate.registerReviewer(
        createAutoReviewReviewer(flags, modeService, policyService, this),
      ),
    );
  }

  inheritedAuthorization(): readonly ReviewText[] {
    return this.ancestry().authorization;
  }

  humanAuthorization(): readonly ReviewText[] {
    const own = extractAuthorization(this.loop.history()).filter((entry) => entry.role === 'human-instruction');
    return [...this.inheritedAuthorization(), ...own];
  }

  callDecisions(): ReviewCallDecisions {
    return { ...this.ancestry().callDecisions, ...this.states.get(autoReviewCallDecisionsKey) };
  }

  async review(
    context: ResolvedToolExecutionHookContext,
    trigger: string,
  ): Promise<AutoReviewOutcome> {
    const startedAt = Date.now();
    void this.dispatcher.dispatch(new AutoReviewStarted({
      agentId: this.scopeContext.agentId,
      turnId: context.turnId,
      toolCallId: context.toolCall.id,
      toolName: context.toolCall.name,
    }));
    const timeoutMs = this.configService.get<AutoReviewConfig>(AUTO_REVIEW_SECTION)?.timeoutMs ?? 30000;
    let modelAlias = '';
    let outcome: AutoReviewOutcome;
    try {
      this.sessionReview.assertConfigValid();
      modelAlias = this.loop.resolveModelContext().modelAlias;
      for (let run = 1; ; run += 1) {
        const snapshot = await this.takeSnapshot(context, context.signal);
        const result = await this.sessionReview.execute({
          agentContext: this.scopeContext.agentContext,
          turnId: context.turnId,
          mainModelAlias: modelAlias,
          signal: context.signal,
          timeoutMs,
          messages: snapshot.messages,
        });
        context.signal.throwIfAborted();
        modelAlias = result.modelAlias;
        outcome = result.outcome;
        if (outcome.decision === 'failed') break;
        if (this.states.get(autoReviewCallDecisionsKey) !== snapshot.callDecisions) {
          outcome = {
            decision: 'deny',
            risk: 'medium',
            reason: 'Parallel approval state changed during review.',
          };
          break;
        }
        const history = this.loop.history();
        const changed = this.workspace.workDir !== snapshot.cwd
          || (history !== snapshot.history && !sameAuthorization(snapshot.authorization, this.authorizationOf(history)));
        if (!changed) break;
        if (run === MAX_REVIEW_RUNS) {
          outcome = { decision: 'failed', kind: 'unavailable', reason: AUTHORIZATION_CHANGED_REASON };
          break;
        }
      }
    } catch (error) {
      context.signal.throwIfAborted();
      outcome = {
        decision: 'failed',
        kind: error instanceof Error2 && error.code === ErrorCodes.CONFIG_INVALID ? 'config' : 'unavailable',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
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
      if (outcome.kind === 'unavailable' && !this.warnedUnavailable) {
        this.warnedUnavailable = true;
        void this.dispatcher.dispatch(new WarningIssued({
          agentId: this.scopeContext.agentId,
          code: 'auto_review_unavailable',
          message: `Auto Review is unavailable (${outcome.reason}); falling back to normal permission handling.`,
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
      ...(outcome.decision === 'failed' ? { failure_kind: outcome.kind } : {}),
      duration_ms: durationMs,
    });
    return outcome;
  }

  private ancestry(): AutoReviewAncestry {
    return this.states.get(autoReviewAncestryKey) ?? EMPTY_ANCESTRY;
  }

  private authorizationOf(history: readonly ContextMessage[]): readonly ReviewText[] {
    return [...this.inheritedAuthorization(), ...extractAuthorization(history)];
  }

  private async takeSnapshot(
    context: ResolvedToolExecutionHookContext,
    signal: AbortSignal,
  ): Promise<ReviewSnapshot> {
    const history = this.loop.history();
    const authorization = this.authorizationOf(history);
    const cwd = this.workspace.workDir;
    const projectInstructions = await abortable(this.sessionReview.projectInstructions(), signal);
    const gitStatus = await abortable(this.readGitStatus(cwd, context), signal);
    const callDecisions = this.states.get(autoReviewCallDecisionsKey);
    const messages = buildReviewMessages(
      history,
      this.inheritedAuthorization(),
      projectInstructions.agentsMd,
      projectInstructions.agentsMdPaths,
      cwd,
      context,
      this.bashParser,
      { ...this.ancestry().callDecisions, ...callDecisions },
      gitStatus,
    );
    return { history, authorization, callDecisions, cwd, messages };
  }

  private async readGitStatus(
    cwd: string,
    context: ResolvedToolExecutionHookContext,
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
