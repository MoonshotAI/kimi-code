import { writeFile } from 'node:fs/promises';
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
  type TowerHandoverState,
  type TowerMission,
  type TowerRosterEntry,
} from '#/features/tower/protocol/index';
import { emitHandoverReport, HANDOVER_STARTED_WARNING_CODE } from '#/features/tower/handoverReport';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentTowerService } from '#/features/tower/tower';
import {
  HANDOVER_CLOSING_GRACE_MS,
  HANDOVER_DEFAULT_HOURS,
  HANDOVER_JOURNAL_FILE,
  restoreHandoverPermissionMode,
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
        boundaries: args.boundaries ?? '',
        directions: args.directions ?? [],
        forbiddenScopes: args.forbiddenScopes ?? [],
        verifyCommands: args.verifyCommands ?? [],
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

      const journalRel = join(TOWER_ROOT, HANDOVER_JOURNAL_FILE);
      const journalAbs = store.abs(journalRel);
      let journalNote = `Journal file: ${journalRel}`;
      try {
        await writeFile(
          journalAbs,
          renderHandoverJournalSeed(stored, {
            base: stateBefore.base,
            openMissions,
            liveAgents,
            unreadInbox: inbox.unread,
          }),
          'utf8',
        );
      } catch (error) {
        journalNote = `Warning: could not write initial ${journalRel} (${error instanceof Error ? error.message : String(error)}); create it yourself`;
      }
      await this.dispatcher
        .dispatch(
          new WarningIssued({
            agentId: this.scopeContext.agentId,
            code: HANDOVER_STARTED_WARNING_CODE,
            message: [
              `已进入交接状态，截止 ${stored.deadlineAt}（约 ${String(Math.round(hours * 10) / 10)} 小时），主控权限已切到 Never Ask。`,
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
        this.tower.syncHandoverState?.(undefined);
        return textToolReturn(
          `handover mode is not active — if a handoff report was already printed by the system it is saved at ${join(TOWER_ROOT, 'HANDOVER-REPORT.md')}; do not restart handover yourself`,
        );
      }
      const restore = restoreHandoverPermissionMode(this.permissionMode, stopped);
      this.tower.syncHandoverState?.(undefined);
      const report = await emitHandoverReport({
        store,
        dispatcher: this.dispatcher,
        agentId: this.scopeContext.agentId,
        handover: stopped,
        exitKind: 'agent-stop',
        permissionAfter: restore.modeAfter,
        permissionRestored: restore.restored,
      }).catch(() => undefined);
      const body =
        report === undefined
          ? `Handover mode stopped${args.reason === undefined ? '' : ` (${args.reason})`}. Handover is now locked against self-restart until a human message arrives.`
          : report.markdown;
      return textToolReturn(
        `${body}\n\n[The structured report above was generated by code and already sent to the user${report?.savedPath === undefined ? '' : ` (saved to ${report.savedPath})`}. Do NOT repeat or rewrite its statistics — add at most 2 sentences on subjective direction trade-offs from ${join(TOWER_ROOT, HANDOVER_JOURNAL_FILE)} if needed, then end your turn.]`,
      );
    });
  }
}

function renderHandoverJournalSeed(
  handover: TowerHandoverState,
  board: {
    readonly base: string;
    readonly openMissions: readonly TowerMission[];
    readonly liveAgents: readonly TowerRosterEntry[];
    readonly unreadInbox: number;
  },
): string {
  const directions =
    handover.directions.length === 0
      ? '- (none supplied — derive directions from the meta goal and first-principles diagnosis)'
      : handover.directions.map((direction) => `- ${direction}`).join('\n');
  const forbidden =
    handover.forbiddenScopes === undefined || handover.forbiddenScopes.length === 0
      ? '(none beyond standing safety rules)'
      : handover.forbiddenScopes.map((glob) => `- ${glob}`).join('\n');
  const inheritedMissionLines =
    board.openMissions.length === 0
      ? ['- (no open missions at handover start)']
      : board.openMissions.slice(0, 20).map((mission) => {
          const done = mission.tasks.filter((task) => task.done).length;
          const total = mission.tasks.filter((task) => task.dropped !== true).length;
          const owner = mission.owner === undefined ? '' : `, owner ${mission.owner}`;
          const blockers = mission.blockers.length === 0 ? '' : `, blockers ${String(mission.blockers.length)}`;
          return `- ${mission.id} [${mission.status}/${mission.kind}] ${mission.title} — branch ${mission.branch}${owner}, tasks ${String(done)}/${String(total)}${blockers}`;
        });
  const liveAgentLines =
    board.liveAgents.length === 0
      ? ['- (no non-dead roster agents at handover start)']
      : board.liveAgents.slice(0, 20).map((agent) => {
          const mission = agent.missionId === undefined ? '' : ` mission ${agent.missionId}`;
          const target = agent.reviewTarget === undefined ? '' : ` reviewTarget ${agent.reviewTarget}`;
          const branch = agent.branch === undefined ? '' : ` branch ${agent.branch}`;
          return `- ${agent.name} (${agent.kind})${mission}${target}${branch}`;
        });
  return [
    '# Handover Journal',
    '',
    `Started: ${handover.startedAt}`,
    `Deadline: ${handover.deadlineAt}`,
    '',
    'Kept by the tower main agent across compaction and across the human absence. Keep each section concise, concrete, and evidence-backed so you can re-read it on every wake. Code enforces `forbiddenScopes` at merge time, freezes acceptance tasks against `task_drop`, forbids build self-review by `tower`, and locks restart until a human message arrives.',
    '',
    '## Frozen Charter (from the human at start; do not rewrite)',
    '',
    '### Vision',
    handover.vision,
    '',
    '### Red Lines (boundaries)',
    handover.boundaries.trim().length === 0 ? '(none stated beyond standing safety rules)' : handover.boundaries,
    '',
    '### Verification Commands (charter verifyCommands)',
    handover.verifyCommands === undefined || handover.verifyCommands.length === 0
      ? '(none declared)'
      : handover.verifyCommands.map((command) => `- \`${command}\``).join('\n'),
    '',
    '### Forbidden Scopes (code-enforced at merge)',
    forbidden,
    '',
    '### Supplied Directions (non-binding hints — accept, adapt, merge, defer, or decline)',
    directions,
    '',
    '## Inherited Live Board (point-in-time snapshot at handover start — refresh via tower.status, tower.missions, tower.inbox.list)',
    '',
    `Base branch: ${board.base}; base tip at start: ${handover.baseTipAtStart ?? '(unknown)'}; unread inbox for tower at start: ${String(board.unreadInbox)}`,
    '',
    'Open missions inherited at start (live work already on the board — take it over, do not restart it from zero):',
    ...inheritedMissionLines,
    '',
    'Roster agents with diedAt unset at handover start (verify actual running state with tower.status):',
    ...liveAgentLines,
    '',
    'Takeover rules: keep in-flight workers working (never cancel or respawn them merely to start fresh); finish review routing, escalations, and convergence of valuable inherited work first; apply full TDD + acceptance:true to NEW bets; verify inherited branches with independent review and verifyCommands before merge, and never widen forbiddenScopes to force an inherited branch through.',
    '',
    '## Meta Goal & Domain Principles',
    '',
    '(Meta goal: what this repo fundamentally exists to be. Domain standard: what "good" means by the domain\'s own first principles — cultural work has culture, research follows scientific rigor, coding understands real engineering. State how these were derived or which human words set them.)',
    '',
    '## Diagnosis (Current Gaps With Evidence)',
    '',
    '(Top-level numbered items with NO indent: 3–5 business gaps in plain domain / user / player language — what fails and why it hurts experience, culture, or scientific validity. Put file/line/schema code evidence in INDENTED sub-bullets underneath: the code exit report quotes top-level items verbatim and skips indented code evidence. Re-diagnose on the new baseline after each merge.)',
    '',
    '## Acceptance Contracts (Frozen Before Build)',
    '',
    '(Write ONE H3 heading per bet as "### Contract vN — M<id>：<中文业务目标一句话>" (add the mission M-id to the H3 right after tower.plan assigns it). That H3 label becomes the mission business title and goal description in the code exit report. Keep scope file lists, test commands, and concrete pass assertions in body bullets — the exit report does not print field/test details in business sections. Never loosen assertions to turn green — if a contract itself is wrong, void it explicitly here and create a new version.)',
    '',
    '## Decisions (including Declined Directions)',
    '',
    '(Top-level bullet per dated business ruling with NO indent — especially declining or reshaping a direction the human gave, abandoning a bet, or overriding a reviewer nit — with business reasons. Put pure code details in indented sub-bullets; top-level bullets are quoted verbatim in the exit report.)',
    '',
    '## Handoff Draft',
    '',
    '(Running shift log: append dated notes as work progresses — merges, in-flight state, evidence, and next step.)',
    '',
    '## Final Handoff Summary',
    '',
    '(Human-facing business handoff summary in Chinese (or the human\'s language). Code quotes THIS section verbatim at the top of the exit report. Refresh it after every merge and major trade-off so it is already current if a human message exits handover early. Write business meaning, not bare branch slugs.)',
    '',
    '### 交付结论',
    '(玩家/用户可感知的业务能力与体验变化总结：解决了什么真实业务痛点、现在能做什么/看到什么。用业务语言写，少堆字段名、Schema 或函数名。)',
    '',
    '### 合入提交链',
    '(按合入顺序编号：merge commit SHA — **任务ID** 中文业务名（玩家/用户能感知到的行为变化一句话，附 reviewer 结论）。写清业务语义，不要只写英文分支 slug 或字段名。)',
    '',
    '### 实际运行的验证',
    '(Checks you personally ran with results, playtests/screenshots you actually inspected, independent reviewer end-to-end evidence, and checks NOT run.)',
    '',
    '### 变更/暂缓的方向与理由',
    '(Supplied or self-chosen directions adapted, deferred, or declined, with concrete evidence and reasons.)',
    '',
    '### 遗留风险与建议下一步',
    '(Known gaps, unmerged in-flight branches and their state, deployment/migration steps needed locally, and suggested next bets.)',
    '',
  ].join('\n');
}
