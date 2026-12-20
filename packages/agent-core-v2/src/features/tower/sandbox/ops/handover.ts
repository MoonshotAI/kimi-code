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
import type { AgentCoreTool, AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import { tryGit, TOWER_ROOT, type TowerHandoverState } from '#/features/tower/protocol/index';
import { emitHandoverReport } from '#/features/tower/handoverReport';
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

      const now = Date.now();
      const store = newTowerStore(this.sessionContext);
      const stateBefore = await store.load();
      const baseTipAtStart = (await tryGit(store.repoRoot, ['rev-parse', stateBefore.base])) ?? undefined;
      const hours = args.hours ?? HANDOVER_DEFAULT_HOURS;
      const handover: TowerHandoverState = {
        vision: args.vision,
        boundaries: args.boundaries ?? '',
        directions: args.directions ?? [],
        forbiddenScopes: args.forbiddenScopes ?? [],
        verifyCommands: args.verifyCommands ?? [],
        ...(baseTipAtStart === undefined ? {} : { baseTipAtStart }),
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
        await writeFile(journalAbs, renderHandoverJournalSeed(stored), 'utf8');
      } catch (error) {
        journalNote = `Warning: could not write initial ${journalRel} (${error instanceof Error ? error.message : String(error)}); create it yourself`;
      }
      return textToolReturn(
        [
          `Handover mode started. Main permission mode is now Never Ask (auto); it will be restored to "${beforeMode}" on stop.`,
          `Deadline: ${stored.deadlineAt} (then a ${String(Math.round(HANDOVER_CLOSING_GRACE_MS / 60_000))}-minute closing grace for handoff).`,
          `Charter verification commands: ${stored.verifyCommands === undefined || stored.verifyCommands.length === 0 ? '(none declared)' : stored.verifyCommands.join(' ; ')}`,
          journalNote,
          'Follow the first-principles loop in your handover reminder and in HANDOVER.md: set the meta goal and domain standard -> diagnose concrete gaps with evidence -> freeze executable acceptance tests/criteria first (TDD) -> implement -> verify and re-diagnose on the new baseline. Directions are non-binding hints. Build branches need independent reviewers (no self-review) and acceptance tasks cannot be dropped. Once handover ends, only a new human message unlocks starting it again.',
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
      restoreHandoverPermissionMode(this.permissionMode, stopped);
      this.tower.syncHandoverState?.(undefined);
      const report = await emitHandoverReport({
        store,
        dispatcher: this.dispatcher,
        agentId: this.scopeContext.agentId,
        handover: stopped,
        exitKind: 'agent-stop',
        permissionAfter: this.permissionMode.mode,
        permissionRestored: this.permissionMode.mode === stopped.permissionModeBefore,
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

function renderHandoverJournalSeed(handover: TowerHandoverState): string {
  const directions =
    handover.directions.length === 0
      ? '- (none supplied — derive directions from the meta goal and first-principles diagnosis)'
      : handover.directions.map((direction) => `- ${direction}`).join('\n');
  const forbidden =
    handover.forbiddenScopes === undefined || handover.forbiddenScopes.length === 0
      ? '(none beyond standing safety rules)'
      : handover.forbiddenScopes.map((glob) => `- ${glob}`).join('\n');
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
    '## Meta Goal & Domain Principles',
    '',
    '(Meta goal: what this repo fundamentally exists to be. Domain standard: what "good" means by the domain\'s own first principles — cultural work has culture, research follows scientific rigor, coding understands real engineering. State how these were derived or which human words set them.)',
    '',
    '## Diagnosis (Current Gaps With Evidence)',
    '',
    '(3-5 concrete places where the current repo fails the domain standard right now, ranked by severity × verifiability. Each entry: gap, concrete file/behavior example, why it is unscientific / lacking culture / poor craft. Re-diagnose on the new baseline after each merge — do not blindly grind a stale list.)',
    '',
    '## Acceptance Contracts (Frozen Before Build)',
    '',
    '(One entry per active bet, written BEFORE implementation: linked mission/task (mark acceptance tasks with acceptance: true in tower.plan), test files or scenario commands, concrete pass assertions, and the recorded red failure observed before implementation. Never loosen assertions to turn green — if a contract itself is wrong, void it explicitly here, record why, and create a new version.)',
    '',
    '## Decisions (including Declined Directions)',
    '',
    '(Dated entries for non-trivial product rulings — especially declining or reshaping a direction the human gave, abandoning a bet, or overriding a reviewer nit — with evidence and reasons.)',
    '',
    '## Handoff Draft',
    '',
    '(Keep updated as you go: what shipped and at which commits, tests/verification/playtests actually run and their results, which supplied directions were changed or declined and why, what is still running, open risks, and suggested next steps for the human.)',
    '',
  ].join('\n');
}
