import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { agentTaskInfo } from '#/features/task/agent/handler';
import {
  type AgentCoreTool,
  type AgentToolContext,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { ISessionEventBus } from '#/app/event/eventBus';
import { BROADCAST_NAME, TOWER_NAME, TowerProtocolError } from '#/features/tower/protocol/index';
import type { TowerSendResult, TowerState } from '#/features/tower/protocol/index';
import { TowerInboxSent } from '#/features/tower/towerOps';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';

import {
  TowerCompleteInputSchema,
  TowerReviewInputSchema,
  TowerSendInputSchema,
  type TowerCompleteInput,
  type TowerReviewInput,
  type TowerSendInput,
} from '../schemas';
import { runTowerCallerTool, runTowerMessagingTool, runningTowerAgentIds, towerOpPreparation } from './support';

function notificationToolReturn(output: string, ...errors: (string | undefined)[]): ToolReturn {
  return errors.some((error) => error !== undefined) ? failedToolReturn(output) : textToolReturn(output);
}

const STEER_SUBJECT_PREVIEW_MAX = 120;

interface TowerDeliveryServices {
  readonly sessionBus: ISessionEventBus | undefined;
  readonly toolExecutor: IAgentToolExecutorService | undefined;
  readonly agentLifecycle: IAgentLifecycleService;
  readonly state: TowerState;
}

function deliverTowerMessage(
  services: TowerDeliveryServices,
  sent: TowerSendResult,
): string {
  const { item } = sent;
  if (
    services.sessionBus !== undefined &&
    item.from !== TOWER_NAME &&
    (item.to === TOWER_NAME || item.to === BROADCAST_NAME)
  ) {
    services.sessionBus.publish(
      new TowerInboxSent({
        from: item.from,
        to: item.to,
        subject: item.subject,
        messageId: item.messageId,
        file: item.file,
        sentAt: item.sentAt,
        missionId: sent.missionId,
      }),
    );
  }
  const entry =
    item.to === TOWER_NAME || item.to === BROADCAST_NAME
      ? undefined
      : services.state.roster.agents.find((agent) => agent.name === item.to);
  const undelivered =
    item.from === TOWER_NAME &&
    entry !== undefined &&
    services.toolExecutor !== undefined &&
    !runningTowerAgentIds(services.toolExecutor).has(entry.agentId);
  const note = undelivered
    ? `\nnote: ${item.to} has no running task in this session — the message sits in its inbox until you deliver it with Agent(resume="${entry.agentId}", run_in_background=true, prompt="...")`
    : '';
  return `${steerIntoRunningAgent(services, sent)}${note}`;
}

function steerIntoRunningAgent(
  services: TowerDeliveryServices,
  sent: TowerSendResult,
): string {
  const { item } = sent;
  if (item.to === TOWER_NAME || item.to === BROADCAST_NAME) return '';
  const entry = services.state.roster.agents.find((agent) => agent.name === item.to);
  if (entry === undefined) return '';
  try {
    const handle = services.agentLifecycle.handleOf(entry.agentId);
    if (handle === undefined) return '';
    const loop = handle.accessor.get(IAgentLoopService);
    if (loop.snapshot().state !== 'running') return '';
    const subject =
      item.subject.length > STEER_SUBJECT_PREVIEW_MAX
        ? `${item.subject.slice(0, STEER_SUBJECT_PREVIEW_MAX)}…`
        : item.subject;
    loop.notify({
      message: {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `[tower inbox] new message from ${item.from}: "${subject}" — read it now with tower.inbox.list() (via TowerExec) and act on it before continuing.`,
          },
        ],
        origin: { kind: 'injection', variant: 'tower_inbox_steer' } as PromptOrigin,
      },
    });
    return `\nnote: ${item.to} is mid-turn — the message was steered into its running turn; it sees the directive at its next step boundary.`;
  } catch {
    return '';
  }
}

export class TowerSendOp implements AgentCoreTool<TowerSendInput> {
  readonly name = 'TowerSend' as const;
  readonly description = 'Send a tower inbox message';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerSendInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionEventBus private readonly sessionBus: ISessionEventBus,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerSendInput>): ToolPreparation<AgentToolPrepared> {
    return towerOpPreparation(this.name, `Sending tower message to ${args.to}: ${args.subject}`);
  }

  execute(
    ctx: ToolExecuteContext<TowerSendInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerMessagingTool(this.sessionContext, this.scopeContext.agentId, async ({ store, resolved }) => {
      const caller = resolved.caller;
      const to = args.to.trim();
      const sent = await store.sendDetailed(caller, {
        to,
        subject: args.subject,
        body: args.body,
        scope: args.scope,
        action: args.action,
        consentRef: args.consent_ref,
      });
      const delivery = deliverTowerMessage(
        {
          sessionBus: this.sessionBus,
          toolExecutor: this.tasks,
          agentLifecycle: this.agentLifecycle,
          state: resolved.state,
        },
        sent,
      );
      const lines = [`message sent to ${args.to}\nfile: ${sent.item.file}${delivery}`];
      if (resolved.placeholder === true) {
        lines.push(
          `note: the tower state was recovered after a loss, so your roster entry was reconstructed as placeholder "${caller}" — your original name and mission assignment are gone; the recovered state's recoveredAt marker reminds the tower to report the history loss to the user`,
        );
      }
      if (sent.activityLogError !== undefined) {
        lines.push(`activity log error: ${sent.activityLogError}`);
      }
      return notificationToolReturn(lines.join('\n'), sent.activityLogError);
    });
  }
}

export class TowerReviewOp implements AgentCoreTool<TowerReviewInput> {
  readonly name = 'TowerReview' as const;
  readonly description = 'Submit a tower branch review or artifact acceptance';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerReviewInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionEventBus private readonly sessionBus: ISessionEventBus,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {}

  prepare({ args }: ToolPrepareContext<TowerReviewInput>): ToolPreparation<AgentToolPrepared> {
    return towerOpPreparation(this.name, `Submitting tower review for ${args.target}: ${args.status}`);
  }

  execute(
    ctx: ToolExecuteContext<TowerReviewInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerCallerTool(this.sessionContext, this.scopeContext.agentId, async ({ store, state, caller }) => {
      const mergeApprovedP2 = args.status.startsWith('p2-') && args.merge === 'merge';
      if (caller !== TOWER_NAME && (args.status === 'clean' || mergeApprovedP2)) {
        const pending = this.tasks.handlers().flatMap((handler) => {
          const snapshot = handler.snapshot();
          if (snapshot.status !== 'running' && snapshot.status !== 'stopping') return [];
          if (snapshot.fields.task === undefined) return [];
          const info = agentTaskInfo(handler);
          if (info.kind !== 'process' && info.kind !== 'agent') return [];
          const detail = (info.kind === 'process' ? info.command : info.description)
            .replaceAll(/\s+/g, ' ')
            .slice(0, 120);
          return [`${info.taskId}: ${detail}`];
        });
        if (pending.length > 0) {
          const reviewLabel = args.status === 'clean' ? 'a clean review' : 'a merge-approved review';
          throw new TowerProtocolError(
<<<<<<< HEAD
            `cannot submit a clean review for "${args.target}" while ${String(pending.length)} background task(s) are still running (${pending.join('; ')}) — wait for verification tasks to finish (TaskOutput with a positive timeout) and confirm their exit codes, or stop tasks you no longer need (TaskStop), then retry tower.review`,
=======
            `cannot submit ${reviewLabel} for "${args.target}" while ${String(pending.length)} background task(s) are still running (${pending.join('; ')}) — wait for verification tasks to finish (WaitFor / TaskOutput) and confirm their exit codes, or stop tasks you no longer need (TaskStop), then retry tower.review`,
>>>>>>> 5f615fdbf (fix(tower): harden handover lifecycle guards and collection prompts)
          );
        }
      }
      const artifactMission = state.missions.find(
        (mission) =>
          mission.branch === args.target &&
          mission.kind === 'artifact' &&
          mission.status !== 'merged' &&
          mission.status !== 'abandoned',
      );
      const result = await store.submitReview(caller, {
        target: args.target,
        reviewedTip: args.reviewed_tip,
        status: args.status,
        merge: args.merge,
        findings: args.findings,
        checks: args.checks,
        decision: args.decision,
        acceptanceTip: args.acceptance_tip,
      });
      const delivery = result.storedMessages
        .map((message) =>
          deliverTowerMessage(
            {
              sessionBus: this.sessionBus,
              toolExecutor: this.tasks,
              agentLifecycle: this.agentLifecycle,
              state,
            },
            message,
          ),
        )
        .join('');
      const notified = result.storedMessages.map((message) => message.item.to);
      const lines = [
        `review submitted: ${result.review.file}`,
        `notified: ${notified.length > 0 ? notified.join(', ') : '(none)'}`,
      ];
      if (result.notificationError !== undefined) {
        lines.push(`notification error: ${result.notificationError}`);
      }
      if (result.activityLogError !== undefined) {
        lines.push(`activity log error: ${result.activityLogError}`);
      }
      if (artifactMission !== undefined) {
        if (
          args.status === 'clean' &&
          args.merge === 'merge' &&
          caller === 'tower' &&
          result.review.mission === artifactMission.id
        ) {
          lines.push(
            `next: artifact acceptance for ${args.target} is recorded on the exact tip — the tower can tower.merge it in Dependency Flow order.`,
          );
        } else if (args.status === 'clean' && args.merge === 'merge') {
          lines.push(
            `next: ${args.target} is still waiting for mission-matching artifact acceptance recorded by reviewer=tower; this review alone does not make the artifact merge-ready.`,
          );
        } else if (args.status === 'clean') {
          lines.push(
            `next: ${args.target} is not merge-approved — artifact acceptance requires status "clean" with merge verdict "merge", recorded by reviewer=tower after presenting the key artifacts.`,
          );
        } else {
          lines.push(
            `next: ${args.target} is not merge-ready — the author must rework the artifacts, then the tower must record fresh artifact acceptance on the exact tip.`,
          );
        }
      } else if (args.status === 'clean' && args.merge === 'merge') {
        lines.push(
          `next: ${args.target} is merge-ready — the tower can tower.merge it in Dependency Flow order.`,
        );
      } else if (args.status === 'clean') {
        lines.push(
          args.merge === 'hold'
            ? `next: ${args.target} is blocked by the latest review's "hold" verdict — the merge gate rejects it; do not tower.merge until a later clean review with merge verdict "merge" supersedes it.`
            : `next: ${args.target} is not merge-approved — "fix-then-merge" is not approval; the merge gate requires a clean review with merge verdict "merge" before tower.merge.`,
        );
      } else {
        lines.push(
          `next: ${args.target} is not merge-ready — the gate requires a clean review with merge verdict "merge" on the exact tip; the author must fix and re-review.`,
        );
      }
      if (delivery.length > 0) lines.push(delivery);
      return notificationToolReturn(lines.join('\n'), result.notificationError, result.activityLogError);
    });
  }
}

export class TowerCompleteOp implements AgentCoreTool<TowerCompleteInput> {
  readonly name = 'TowerComplete' as const;
  readonly description = 'Complete a tower mission and store its notification';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerCompleteInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionEventBus private readonly sessionBus: ISessionEventBus,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
  ) {}

  prepare(_context: ToolPrepareContext<TowerCompleteInput>): ToolPreparation<AgentToolPrepared> {
    return towerOpPreparation(this.name, 'Completing tower mission and storing its notification');
  }

  execute(
    ctx: ToolExecuteContext<TowerCompleteInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerMessagingTool(this.sessionContext, this.scopeContext.agentId, async ({ store, resolved }) => {
      const result = await store.complete(
        resolved.caller,
        args.report.trim(),
        args.key_artifacts,
      );
      const delivery =
        result.message !== undefined
          ? deliverTowerMessage(
              {
                sessionBus: this.sessionBus,
                toolExecutor: this.tasks,
                agentLifecycle: this.agentLifecycle,
                state: resolved.state,
              },
              result.message,
            )
          : '';
      const lines: string[] = [];
      if (result.mission === undefined) {
        lines.push(
          `the tower state was recovered at ${result.recoveredAt ?? 'an unknown time'} after a loss — your mission record is gone, so no mission was marked completed and nothing pretends otherwise`,
        );
        if (result.message !== undefined) {
          lines.push(
            `your report was still delivered to the tower as a ${result.message.item.subject} message: ${result.message.item.file}`,
            result.notificationCreated
              ? 'notification: stored once'
              : 'notification: reused the stored message; no duplicate was written',
          );
        }
      } else {
        lines.push(`mission ${result.mission.id} persisted as ${result.mission.status}`);
        if (result.message !== undefined) {
          lines.push(
            `${result.message.item.subject} notification: ${result.message.item.file}`,
            result.notificationCreated
              ? 'notification: stored once'
              : 'notification: reused the stored message; no duplicate was written',
          );
        }
      }
      if (result.notificationError !== undefined) {
        lines.push(`notification error: ${result.notificationError}`);
      }
      if (result.activityLogError !== undefined) {
        lines.push(`activity log error: ${result.activityLogError}`);
      }
      if (delivery.length > 0) lines.push(delivery);
      return notificationToolReturn(lines.join('\n'), result.notificationError, result.activityLogError);
    });
  }
}
