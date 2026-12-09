import { Service } from '#/_base/di/service';
import { ILogService } from '#/_base/log/log';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnEnded } from '#/agent/loop/turnOps';
import { loopUserEntry } from '#/agent/loop/userEntry';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IConfigService } from '#/app/config/config';
import { resolveSpecRunConfig } from '#/features/spec/configSection';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentSpecService } from '#/features/spec/spec';
import { specKey } from '#/features/spec/specOps';
import { Forked } from '#/session/agentLifecycle/forked';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';

import {
  type IAgentSpecRunService,
  type SpecBlockedKind,
  type SpecSubmitResult,
} from './specRun';
import {
  SpecRunBlocked,
  SpecRunCancelled,
  SpecRunCompleted,
  SpecRunRecovered,
  SpecRunResumed,
  SpecRunStarted,
  SpecRunSubmitted,
  SpecRunTurnStarted,
  SpecRunVerificationErrored,
  specRunKey,
} from './specRunOps';
import { buildSpecRunPrompt, SPEC_RUN_ORIGIN } from './specRunPrompt';
import { SpecRunInjection } from './specRunInjection';
import { ISpecVerifierService, type SpecVerificationResult } from './specVerifier';

export class AgentSpecRunService extends Service implements IAgentSpecRunService {
  declare readonly _serviceBrand: undefined;

  private pending = false;
  private pendingToken = 0;

  constructor(
    @IAgentSpecService private readonly spec: IAgentSpecService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus eventBus: IEventBus,
    @IAgentScopeContext private readonly scope: IAgentScopeContext,
    @ISpecVerifierService private readonly verifier: ISpecVerifierService,
    @IConfigService private readonly configService: IConfigService,
    @ILogService private readonly log: ILogService,
    @IAgentReminderService reminder: IAgentReminderService,
    @IAgentContextMemoryService context: IAgentContextMemoryService,
  ) {
    super();
    this._register(
      eventBus.subscribe(SpecRunStarted, () => {
        this.ensureContinuation();
      }),
    );
    this._register(
      eventBus.subscribe(SpecRunResumed, () => {
        this.ensureContinuation();
      }),
    );
    this._register(
      eventBus.subscribe(TurnEnded, (event) => {
        if (event.agentId !== this.scope.agentId) return;
        this.pending = false;
        this.pendingToken += 1;
        this.ensureContinuation();
      }),
    );
    this._register(new SpecRunInjection(reminder, this.spec, context, this.agentState));
    this._register(
      this.dispatcher.hooks.onDidRestore.register('spec-run', async (_ctx, next) => {
        await next();
        this.recover();
      }),
    );
    this._register(
      eventBus.subscribe(Forked, () => {
        const state = this.agentState.get(specRunKey);
        if (state.specId === undefined) return;
        if (state.phase !== 'implementing' && state.phase !== 'verifying') return;
        void this.dispatcher
          .dispatch(
            new SpecRunCancelled({
              agentId: this.scope.agentId,
              id: state.specId,
              reason: 'fork',
            }),
          )
          .then(() => {
            this.spec.exit();
            return true;
          })
          .catch(() => {});
      }),
    );
  }

  private recover(): void {
    const state = this.agentState.get(specRunKey);
    if (state.phase !== 'implementing' && state.phase !== 'verifying') return;
    if (!this.agentState.get(specKey).active) {
      if (state.specId !== undefined) {
        void this.dispatcher.dispatch(
          new SpecRunCancelled({
            agentId: this.scope.agentId,
            id: state.specId,
            reason: 'restore: spec inactive',
          }),
        );
      }
      return;
    }
    if (state.specId === undefined) return;
    if (state.phase === 'verifying') {
      void this.dispatcher
        .dispatch(new SpecRunRecovered({ agentId: this.scope.agentId, id: state.specId }))
        .then(() => {
          this.ensureContinuation();
          return true;
        });
      return;
    }
    this.ensureContinuation();
  }

  ensureContinuation(): void {
    void this.launchContinuation();
  }

  private async launchContinuation(): Promise<void> {
    if (this.scope.agentId !== MAIN_AGENT_ID) return;
    if (this.pending) return;
    const state = this.agentState.get(specRunKey);
    if (state.phase !== 'implementing') return;
    if (!this.agentState.get(specKey).active) return;
    const snapshot = this.loop.snapshot();
    if (snapshot.state !== 'idle' || snapshot.hasPendingRequests) return;
    if (!(await this.spec.assertContractIntact())) {
      await this.block('contract_tamper', 'The frozen spec changed after approval.');
      return;
    }
    const config = resolveSpecRunConfig(this.configService);
    if (config.maxTurns > 0 && state.turns >= config.maxTurns) {
      await this.block('budget', `implementation turn budget exhausted (${String(config.maxTurns)})`);
      return;
    }
    const status = await this.spec.status();
    if (status === null) return;
    this.pending = true;
    const token = ++this.pendingToken;
    try {
      await this.dispatcher.dispatch(
        new SpecRunTurnStarted({ agentId: this.scope.agentId, id: status.id }),
      );
      const prompt = buildSpecRunPrompt({
        dir: status.dir,
        round: state.round,
        lastVerdict: state.lastVerdict,
      });
      const { id } = this.loop.submit(
        loopUserEntry({
          message: { role: 'user', content: [{ type: 'text', text: prompt }] },
          meta: { origin: SPEC_RUN_ORIGIN },
        }),
      );
      const handle = this.loop.promptHandle(id);
      if (handle === undefined) {
        this.pending = false;
        return;
      }
      void handle.completion
        .finally(() => {
          if (token === this.pendingToken) this.pending = false;
        })
        .catch(() => {});
    } catch (error) {
      this.pending = false;
      this.log.warn('spec.run.continuation.failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async block(kind: SpecBlockedKind, reason: string): Promise<void> {
    const state = this.agentState.get(specRunKey);
    if (state.specId === undefined) return;
    await this.dispatcher.dispatch(
      new SpecRunBlocked({ agentId: this.scope.agentId, id: state.specId, kind, reason }),
    );
    this.spec.exit();
  }

  async complete(reason: string): Promise<void> {
    const state = this.agentState.get(specRunKey);
    if (state.specId === undefined) return;
    await this.dispatcher.dispatch(
      new SpecRunCompleted({ agentId: this.scope.agentId, id: state.specId, reason }),
    );
    this.spec.exit();
  }

  async submitForReview(acceptanceReport: string, signal?: AbortSignal): Promise<SpecSubmitResult> {
    if (this.scope.agentId !== MAIN_AGENT_ID) {
      return { ok: false, output: 'Spec verification is only available on the main agent.' };
    }
    const state = this.agentState.get(specRunKey);
    if (state.phase !== 'implementing' || state.specId === undefined) {
      return { ok: false, output: 'SpecSubmitForReview is only available while a spec-goal is implementing.' };
    }
    const status = await this.spec.status();
    if (status === null || !status.complete) {
      return { ok: false, output: 'The spec is not complete; finish requirements, design and tasks first.' };
    }
    if (!(await this.spec.assertContractIntact())) {
      await this.block('contract_tamper', 'The frozen spec changed after approval.');
      return { ok: false, output: 'The frozen spec changed after approval; the run is blocked.' };
    }
    const missingTasks = taskIds(status.files['tasks.md'] ?? '').filter(
      (id) => !acceptanceReport.includes(id),
    );
    if (missingTasks.length > 0) {
      return {
        ok: false,
        output: `acceptanceReport is missing these tasks: ${missingTasks.join(', ')}`,
      };
    }
    const maxRounds = resolveSpecRunConfig(this.configService).maxVerificationRounds;
    const round = state.round + 1;
    if (maxRounds > 0 && round > maxRounds) {
      await this.block('budget', `verification round budget exhausted (${String(maxRounds)})`);
      return { ok: false, output: 'The verification round budget is exhausted; the run is blocked.' };
    }

    await this.dispatcher.dispatch(
      new SpecRunSubmitted({ agentId: this.scope.agentId, id: status.id, round }),
    );

    let result: SpecVerificationResult;
    try {
      result = await this.verifier.verify({
        spec: status,
        round,
        acceptanceReport,
        signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const maxErrors = resolveSpecRunConfig(this.configService).maxConsecutiveVerifierErrors;
      const nextErrors = state.verifierErrors + 1;
      if (maxErrors > 0 && nextErrors >= maxErrors) {
        await this.spec.recordVerification({
          id: status.id,
          round,
          ok: false,
          reason: `verification failed to run: ${message}`,
          missing: [],
          report: `# Spec Verification — Round ${String(round)}\n\n- status: error\n- reason: ${message}\n`,
        });
        await this.block('verifier_error', `verification failed to run: ${message}`);
        return { ok: false, output: `Spec verification failed to run: ${message}` };
      }
      await this.dispatcher.dispatch(
        new SpecRunVerificationErrored({
          agentId: this.scope.agentId,
          id: status.id,
          reason: message,
        }),
      );
      return {
        ok: false,
        output: `Spec verification failed to run: ${message}. The run is still implementing; continue and call SpecSubmitForReview again.`,
      };
    }

    try {
      await this.spec.recordVerification({
        id: status.id,
        round,
        ok: result.ok,
        reason: result.reason,
        missing: result.unverifiable,
        report: result.report,
        items: result.items,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.block('verifier_error', `could not record the verification report: ${message}`);
      return { ok: false, output: `Could not record the verification report: ${message}` };
    }

    if (result.status === 'spec_defect') {
      await this.block('spec_defect', result.reason);
      return { ok: false, output: `Spec has a defect and cannot be verified: ${result.reason}` };
    }
    if (result.status === 'impossible') {
      await this.block('impossible', result.reason);
      return { ok: false, output: `Spec verification is impossible: ${result.reason}` };
    }
    if (result.ok) {
      await this.complete(result.reason);
      return {
        ok: true,
        output: `Spec verification passed. Write a concise final summary for the user; do not call SpecSubmitForReview again.`,
      };
    }
    if (maxRounds > 0 && round >= maxRounds) {
      await this.block('budget', `verification round budget exhausted (${String(maxRounds)})`);
      return {
        ok: false,
        output: `Spec verification failed; round budget exhausted (${String(maxRounds)}).`,
      };
    }
    return { ok: false, output: formatFailure(result) };
  }
}

function taskIds(tasks: string): readonly string[] {
  return [...tasks.matchAll(/^###\s+(T[0-9][\w.-]*)\b/gm)]
    .map((match) => match[1])
    .filter((id): id is string => id !== undefined);
}

function formatFailure(result: {
  readonly reason: string;
  readonly items: readonly { readonly id: string; readonly ok: boolean; readonly evidence: string; readonly missing?: string }[];
  readonly unverifiable: readonly string[];
}): string {
  const lines = [`Spec verification failed: ${result.reason}`];
  for (const item of result.items) {
    if (item.ok) continue;
    lines.push(`- ${item.id}: ${item.missing ?? item.evidence}`);
  }
  for (const item of result.unverifiable) lines.push(`- unverifiable: ${item}`);
  return lines.join('\n');
}