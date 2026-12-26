import { join } from 'node:path';

import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
} from '@moonshot-ai/core/tool/types';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { WarningIssued } from '#/agent/profile/profileOps';
import type { AgentCoreTool, AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import {
  tryGit,
  TOWER_NAME,
  TOWER_ROOT,
  type ScheduledTowerHandover,
  type TowerHandoverState,
} from '#/features/tower/protocol/index';
import { emitHandoverReport, HANDOVER_STARTED_WARNING_CODE } from '#/features/tower/handoverReport';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentTowerService } from '#/features/tower/tower';
import {
  HANDOVER_CLOSING_GRACE_MS,
  HANDOVER_DEFAULT_HOURS,
  HANDOVER_JOURNAL_FILE,
  HANDOVER_SCHEDULE_MIN_DELAY_MS,
  handoverDeliveryLevel,
  handoverDeliveryLevelLabel,
  restoreHandoverPermissionMode,
  writeHandoverJournalSeed,
} from '#/features/tower/handover';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { toInputJsonSchema } from '#/tool/input-schema';

import {
  TowerHandoverStartInputSchema,
  TowerHandoverStopInputSchema,
  type TowerHandoverStartInput,
  type TowerHandoverStopInput,
} from '../schemas';
import { newTowerStore, runTowerTool, TOWER_MAIN_AGENT_ONLY, towerOpPreparation } from './support';

export class TowerHandoverStartOp implements AgentCoreTool<TowerHandoverStartInput> {
  readonly name = 'TowerHandoverStart' as const;
  readonly description = 'Start tower handover mode for a bounded time budget';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerHandoverStartInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
  ) {}

  prepare(context: ToolPrepareContext<TowerHandoverStartInput>): ToolPreparation<AgentToolPrepared> {
    return towerOpPreparation(
      this.name,
      `Starting tower handover (${String(context.args.hours ?? HANDOVER_DEFAULT_HOURS)}h)`,
    );
  }

  execute(
    ctx: ToolExecuteContext<TowerHandoverStartInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      if (this.scopeContext.agentId !== MAIN_AGENT_ID) return failedToolReturn(TOWER_MAIN_AGENT_ONLY);
      if (!this.tower.isActive) {
        return failedToolReturn(
          'handover mode runs on top of tower mode, and only the human can enable tower mode — ask the user to run /tower on first, then call tower.handover.start again',
        );
      }
      const store = newTowerStore(this.sessionContext);
      const stateBefore = await store.load();
      const baseTipAtStart = (await tryGit(store.repoRoot, ['rev-parse', stateBefore.base])) ?? undefined;
      const openMissions = stateBefore.missions.filter(
        (mission) => mission.status !== 'merged' && mission.status !== 'abandoned',
      );
      const liveAgents = stateBefore.roster.agents.filter((agent) => agent.diedAt === undefined);
      const inbox = await store.inboxCounts(TOWER_NAME).catch(() => ({ unread: 0, total: 0 }));
      const hours = args.hours ?? HANDOVER_DEFAULT_HOURS;
      const now = Date.now();

      if (args.startAt !== undefined) {
        const startMs = Date.parse(args.startAt);
        if (!Number.isFinite(startMs) || startMs <= now + HANDOVER_SCHEDULE_MIN_DELAY_MS) {
          return failedToolReturn(
            `startAt must be a future ISO 8601 timestamp with timezone offset (at least ${String(HANDOVER_SCHEDULE_MIN_DELAY_MS / 1000)}s from now); got "${args.startAt}" (current time: ${new Date(now).toISOString()})`,
          );
        }
        const beforeMode = this.permissionMode.mode;
        const scheduled: ScheduledTowerHandover = {
          vision: args.vision,
          deliveryLevel: args.deliveryLevel ?? 'demo',
          boundaries: args.boundaries ?? '',
          directions: args.directions ?? [],
          forbiddenScopes: args.forbiddenScopes ?? [],
          verifyCommands: args.verifyCommands ?? [],
          ...(args.allowExternalSideEffects === true ? { allowExternalSideEffects: true } : {}),
          startAt: new Date(startMs).toISOString(),
          hours,
          permissionModeBefore: beforeMode,
          scheduledAt: new Date(now).toISOString(),
        };
        await store.scheduleHandover(scheduled);
        await this.dispatcher
          .dispatch(
            new WarningIssued({
              agentId: this.scopeContext.agentId,
              code: 'tower.handover_scheduled',
              message: [
                `已预约定时交接（尚未开始），开始时间 ${scheduled.startAt}（本地 ${new Date(startMs).toLocaleString('zh-CN', { hour12: false })}），时长约 ${String(Math.round(hours * 10) / 10)} 小时，交付级：${handoverDeliveryLevelLabel(handoverDeliveryLevel(scheduled))}。`,
                `到点开始前主控权限保持 "${beforeMode}" 不变（不会提前切 Never Ask）；真正启动时才会切到 Never Ask 并开始计时。`,
                '开始之前你发来的任何一条消息都会自动取消这次预约（/tower off 也会取消）。',
              ].join('\n'),
            }),
          )
          .catch(() => undefined);
        return textToolReturn(
          [
            `Handover is SCHEDULED (not started yet) for ${scheduled.startAt}; once started it runs ${String(hours)}h. Delivery level: ${handoverDeliveryLevelLabel(handoverDeliveryLevel(scheduled))}.`,
            `Main permission mode stays "${beforeMode}" until the scheduled start — it is NOT Never Ask right now, and handover is NOT active during the waiting window.`,
            `Any human message before ${scheduled.startAt} cancels this scheduled handover automatically (tower.handover.stop or /tower off also cancels it).`,
            'Reply briefly in the user\'s language confirming the scheduled local start time, duration, and delivery level, and that any message from the human before then cancels it. Do NOT call tower.handover.start again, do NOT run the handover loop early, and do NOT plan handover bets while waiting.',
          ].join('\n'),
        );
      }

      const beforeMode = this.permissionMode.mode;
      if (beforeMode !== 'auto') {
        try {
          this.permissionMode.setMode('auto');
        } catch (error) {
          return failedToolReturn(
            `cannot switch main permission mode to Never Ask (auto) for handover mode: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (this.permissionMode.mode !== 'auto') {
        if (beforeMode !== 'auto') this.restorePermissionMode(beforeMode);
        return failedToolReturn('main permission mode did not switch to Never Ask (auto); handover mode was not started');
      }

      const handover: TowerHandoverState = {
        vision: args.vision,
        deliveryLevel: args.deliveryLevel ?? 'demo',
        boundaries: args.boundaries ?? '',
        directions: args.directions ?? [],
        forbiddenScopes: args.forbiddenScopes ?? [],
        verifyCommands: args.verifyCommands ?? [],
        ...(args.allowExternalSideEffects === true ? { allowExternalSideEffects: true } : {}),
        ...(baseTipAtStart === undefined ? {} : { baseTipAtStart }),
        inheritedMissionIds: openMissions.map((mission) => mission.id),
        preexistingMissionIds: stateBefore.missions.map((mission) => mission.id),
        startedAt: new Date(now).toISOString(),
        deadlineAt: new Date(now + hours * 3_600_000).toISOString(),
        permissionModeBefore: beforeMode,
      };
      let stored: TowerHandoverState;
      try {
        stored = await store.startHandover(handover);
      } catch (error) {
        this.restorePermissionMode(beforeMode);
        throw error;
      }
      this.tower.syncHandoverState?.(stored);

      const journalNote = await writeHandoverJournalSeed(store, stored, {
        base: stateBefore.base,
        openMissions,
        liveAgents,
        unreadInbox: inbox.unread,
      });
      await this.dispatcher
        .dispatch(
          new WarningIssued({
            agentId: this.scopeContext.agentId,
            code: HANDOVER_STARTED_WARNING_CODE,
            message: [
              `已进入交接状态（交付级：${handoverDeliveryLevelLabel(handoverDeliveryLevel(stored))}），截止 ${stored.deadlineAt}（约 ${String(Math.round(hours * 10) / 10)} 小时），主控权限已切到 Never Ask。`,
              '后续你发来的任何一条消息（任何交互）都会立即退出交接状态、恢复原权限并给出交接班报告。',
              '输入 /status 可在 Handover 一行查看运行状态；用 /tower off 会连同普通 Tower 一起退出。',
            ].join('\n'),
          }),
        )
        .catch(() => undefined);
      return textToolReturn(
        [
          `Handover mode started on top of the running tower (${String(openMissions.length)} open mission(s) inherited). Main permission mode is now Never Ask (auto); it will be restored to "${beforeMode}" on stop.`,
          `Deadline: ${stored.deadlineAt} (then a ${String(Math.round(HANDOVER_CLOSING_GRACE_MS / 60_000))}-minute closing grace for handoff).`,
          `Charter delivery level: ${handoverDeliveryLevelLabel(handoverDeliveryLevel(stored))}.`,
          `Charter verification commands: ${stored.verifyCommands === undefined || stored.verifyCommands.length === 0 ? '(none declared)' : stored.verifyCommands.join(' ; ')}`,
          journalNote,
          'Take over the live board FIRST (inherited open missions, running workers/reviewers, unread inbox, and the objective the human was already pursuing in this conversation): do not cancel or respawn running workers just to start fresh, do not spawn missions overlapping an in-flight worker scope, and do not jump straight to an unrelated new plan. Route ready work to independent reviewers, run verifyCommands before merges (forbiddenScopes also applies to pre-handover branches), and unblock in-flight work. For NEW bets run the first-principles loop in your handover reminder and HANDOVER.md (meta goal -> concrete gap diagnosis -> frozen acceptance tests first -> independent review and verification). Directions and web references are non-binding reference. Once handover ends, only a new human message unlocks starting it again.',
        ].join('\n'),
      );
    });
  }

  private restorePermissionMode(mode: TowerHandoverState['permissionModeBefore']): void {
    if (this.permissionMode.mode === mode) return;
    try {
      this.permissionMode.setMode(mode);
    } catch {}
  }
}

export class TowerHandoverStopOp implements AgentCoreTool<TowerHandoverStopInput> {
  readonly name = 'TowerHandoverStop' as const;
  readonly description = 'Stop tower handover mode and restore permission mode';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerHandoverStopInputSchema);

  constructor(
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
  ) {}

  prepare(_context: ToolPrepareContext<TowerHandoverStopInput>): ToolPreparation<AgentToolPrepared> {
    return towerOpPreparation(this.name, 'Stopping tower handover');
  }

  execute(
    ctx: ToolExecuteContext<TowerHandoverStopInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): Promise<ToolReturn> {
    const { args } = ctx;
    return runTowerTool(async () => {
      if (this.scopeContext.agentId !== MAIN_AGENT_ID) return failedToolReturn(TOWER_MAIN_AGENT_ONLY);
      const store = newTowerStore(this.sessionContext);
      const stopped = await store.stopHandover(args.reason);
      if (stopped === undefined) {
        const cancelled = await store.cancelScheduledHandover(args.reason ?? 'cancelled via handover.stop');
        if (cancelled !== undefined) {
          await this.dispatcher
            .dispatch(
              new WarningIssued({
                agentId: this.scopeContext.agentId,
                code: 'tower.handover_schedule_cancelled',
                message: `已取消定时交接（原定开始 ${cancelled.startAt}）：${args.reason ?? '通过 handover.stop 取消'}。`,
              }),
            )
            .catch(() => undefined);
          return textToolReturn(
            `Scheduled handover for ${cancelled.startAt} has been cancelled (no handover run started).`,
          );
        }
        this.tower.syncHandoverState?.(undefined);
        return textToolReturn(
          `handover mode is not active — if a handoff report was already printed by the system it is saved at ${join(TOWER_ROOT, 'HANDOVER-REPORT.md')}; do not restart handover yourself`,
        );
      }
      const restore = restoreHandoverPermissionMode(this.permissionMode, stopped);
      this.tower.syncHandoverState?.(undefined);
      const activeIds = this.tower.activeAgentIds?.();
      const report = await emitHandoverReport({
        store,
        dispatcher: this.dispatcher,
        agentId: this.scopeContext.agentId,
        handover: stopped,
        exitKind: 'agent-stop',
        permissionAfter: restore.modeAfter,
        permissionRestored: restore.restored,
        ...(activeIds === undefined ? {} : { activeAgentIds: activeIds }),
      }).catch(() => undefined);
      const body =
        report === undefined
          ? `Handover mode stopped${args.reason === undefined ? '' : ` (${args.reason})`}. Handover is now locked against self-restart until a human message arrives.`
          : report.summary;
      return textToolReturn(
        `${body}\n\n[This short summary was generated by code and already shown to the user${report?.savedPath === undefined ? '' : `; the full report is saved at ${report.savedPath}`}. Do NOT repeat or rewrite its statistics and do NOT paste the full report into chat — add at most 2 sentences on subjective direction trade-offs from ${join(TOWER_ROOT, HANDOVER_JOURNAL_FILE)} if needed, then end your turn.]`,
      );
    });
  }
}

