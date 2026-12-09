import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';

import { basename, join } from 'pathe';

import { Service } from '#/_base/di/service';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { generateHeroSlug } from '#/_base/utils/hero-slug';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { defaultPathClass } from '#/agent/permissionPolicy/policies/path-utils';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { denyToolExecution } from '#/agent/toolExecutor/beforeToolExecuteEvent';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import type { BeforeToolExecuteEvent } from '#/agent/toolExecutor/toolHooks';
import { ContextUndone } from '#/agent/undo/undoService';
import { AgentStatusUpdated } from '#/agent/usage/usageEvents';
import { IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2 } from '#/errors';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { isWithinDirectoryResolved } from '#/tool/path-access';
import type { ToolFileAccess } from '#/tool/toolContract';

import { SpecErrors } from './errors';
import { ExitSpecModeReview } from './exitSpecModeReview';
import { installResultIssue } from './specInstallResult';
import { mergeReferenceAudit } from './specAudit';
import { SpecModeInjection } from './injection/specModeInjection';
import {
  IAgentSpecService,
  SPEC_CLEANUP_FILES,
  SPEC_DIR_NAME,
  SPEC_GENERATED_FILES,
  SPEC_PROGRESS_FILE,
  SPEC_REQUIRED_FILES,
  SPEC_REQUIREMENTS_FILE,
  SPEC_REVIEW_FILE,
  SPEC_TASKS_FILE,
  SPEC_VERIFICATION_FILE,
  type SpecApprovalPreparation,
  type SpecData,
  type SpecPreflightInput,
  type SpecStage,
  type SpecVerificationInput,
} from './spec';
import { resolveSpecRunConfig } from './configSection';
import {
  specExitNeedsApproval,
  specFormatFromRequirements,
  validateSpecFormat,
} from './specFormat';
import { parseScopeMatrix } from './specScopeMatrix';
import { validateSpecAcceptance } from './run/specAcceptanceLint';
import {
  SpecPreflightReviewed,
  SpecRunCancelled,
  SpecRunResumed,
  SpecRunStarted,
  SpecRunVerified,
  specRunKey,
} from './run/specRunOps';
import { specRevisionBytes, specRevisionSha256 } from './specRevision';
import { SpecModeCancel, SpecModeEnter, SpecModeExit, SpecRevision, specKey } from './specOps';

export class AgentSpecService extends Service implements IAgentSpecService {
  declare readonly _serviceBrand: undefined;

  private readonly review: ExitSpecModeReview;
  private readonly writeDenied: string;
  private pendingApproval: SpecApprovalPreparation | undefined;
  private ledgerV1 = false;

  constructor(
    @IHostFileSystem private readonly hostFs: IHostFileSystem,
    @IBlobStore private readonly blobs: IBlobStore,
    @IEventBus eventBus: IEventBus,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ISessionWorkspaceContext private readonly workspaceCtx: ISessionWorkspaceContext,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @IAgentPermissionModeService private readonly modeService: IAgentPermissionModeService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentReminderService reminder: IAgentReminderService,
    @IConfigService private readonly configService: IConfigService,
  ) {
    super();
    this.review = new ExitSpecModeReview(this, this.toolApproval, this.telemetry);
    this.agentState.contributeState(specKey);
    this.agentState.contributeState(specRunKey);
    this.writeDenied =
      'Spec mode is active. You may only write inside the current spec directory. ' +
      'Call ExitSpecMode to exit spec mode before editing other files.';

    this._register(
      this.dispatcher.hooks.onDidRestore.register('spec', async (_ctx, next) => {
        this.restoreTelemetryMode();
        await next();
      }),
    );
    this._register(
      eventBus.subscribe(ContextUndone, () => {
        this.cancelRun('undo');
        this.restoreTelemetryMode();
        void this.dispatcher
          .dispatch(
            new AgentStatusUpdated({ agentId: this.agentCtx.agentId, specMode: this.isActive }),
          )
          .catch(onUnexpectedError);
      }),
    );
    this._register(toolExecutor.onBeforeExecuteTool((event) => this.guardToolExecution(event)));
    this._register(new SpecModeInjection(reminder, this, this.context, this.agentState));
  }

  private get isActive(): boolean {
    return this.agentState.get(specKey).active;
  }

  private restoreTelemetryMode(): void {
    this.telemetry.setContext({ mode: this.isActive ? 'spec' : 'agent' });
  }

  private createSpecId(): string {
    return generateHeroSlug(randomUUID(), new Set());
  }

  specDirPathFor(id: string): string {
    return join(this.workspaceCtx.workDir, SPEC_DIR_NAME, id);
  }

  activeSpecDir(): string | null {
    const state = this.agentState.get(specKey);
    if (!state.active || state.id === undefined) return null;
    return this.specDirPathFor(state.id);
  }

  async enter(id = this.createSpecId()): Promise<void> {
    if (this.isActive) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Already in spec mode');
    }
    const dir = this.specDirPathFor(id);
    this.ledgerV1 = false;

    await this.hostFs.mkdir(dir, { recursive: true });
    await this.dispatcher.dispatch(new SpecModeEnter({ agentId: this.agentCtx.agentId, id }));

    try {
      this.telemetry.setContext({ mode: 'spec' });
    } catch (error) {
      this.cancel(id);
      throw error;
    }
  }

  async prepareApproval(id?: string): Promise<SpecApprovalPreparation> {
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Spec-goal is only supported on the main agent');
    }
    const status = await this.status();
    if (status === null) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'No active spec to approve');
    }
    if (id !== undefined && id !== status.id) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'The active spec does not match the approved id');
    }
    if (!status.complete) {
      throw new Error2(SpecErrors.codes.SPEC_INCOMPLETE, 'The spec is incomplete');
    }
    const requirements = status.files[SPEC_REQUIREMENTS_FILE] ?? '';
    const formatError = validateSpecFormat(requirements);
    if (formatError !== undefined) {
      throw new Error2(SpecErrors.codes.SPEC_INCOMPLETE, formatError);
    }
    this.ledgerV1 = specFormatFromRequirements(requirements) === 'ledger-v1';
    if (this.ledgerV1) {
      const matrix = parseScopeMatrix(requirements);
      if (matrix.error !== undefined) {
        throw new Error2(SpecErrors.codes.SPEC_INCOMPLETE, matrix.error);
      }
    }
    const issues = validateSpecAcceptance(
      status.files[SPEC_TASKS_FILE] ?? '',
      requirements,
      { ledgerV1: this.ledgerV1 },
    );
    if (issues.length > 0) {
      throw new Error2(
        SpecErrors.codes.SPEC_INCOMPLETE,
        `tasks.md acceptance is invalid: ${issues.map((issue) => `${issue.taskId}: ${issue.message}`).join('; ')}`,
      );
    }
    const draftSha256 = specRevisionSha256(status.files);
    const run = this.agentState.get(specRunKey);
    if (
      run.preflight === undefined ||
      !run.preflight.ok ||
      run.preflight.draftSha256 !== draftSha256
    ) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Spec preflight review is missing or stale');
    }

    await this.recordRevision(status);
    const version = this.agentState.get(specKey).revisionCount?.[status.id];
    if (version === undefined) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Failed to snapshot the approved spec');
    }
    this.pendingApproval = {
      id: status.id,
      revisionKey: `spec/${status.id}/v${String(version)}.md`,
      revisionSha256: draftSha256,
    };
    return this.pendingApproval;
  }

  approve(): void {
    const approval = this.pendingApproval;
    if (approval === undefined) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Spec approval was not prepared');
    }
    this.pendingApproval = undefined;
    void this.dispatcher
      .dispatch(
        new SpecRunStarted({
          agentId: this.agentCtx.agentId,
          id: approval.id,
          revisionKey: approval.revisionKey,
          revisionSha256: approval.revisionSha256,
        }),
      )
      .catch(onUnexpectedError);
  }

  async resume(): Promise<void> {
    if (this.agentCtx.agentId !== MAIN_AGENT_ID) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Spec-goal is only supported on the main agent');
    }
    const run = this.agentState.get(specRunKey);
    if (run.phase !== 'blocked' || run.specId === undefined) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'No blocked spec-goal to resume');
    }
    const active = this.agentState.get(specKey);
    if (active.active && active.id !== run.specId) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'Another spec is active');
    }
    if (run.preflight === undefined || !run.preflight.ok || run.preflight.draftSha256 !== run.revisionSha256) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'The approved preflight no longer matches the frozen spec');
    }
    if (!(await this.assertContractIntact())) {
      throw new Error2(SpecErrors.codes.SPEC_WRITE_DENIED, 'Restore the frozen spec to the approved revision before resuming');
    }
    if (run.blockedKind === 'spec_defect') {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, 'The spec has a defect; discard it and create a new spec');
    }
    if (run.blockedKind === 'install_pending') {
      await this.assertInstallResult();
    }
    const config = resolveSpecRunConfig(this.configService);
    if (run.blockedKind === 'budget') {
      if (config.maxTurns > 0 && run.turns >= config.maxTurns) {
        throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, `Raise spec.run.maxTurns above ${String(run.turns)} before resuming`);
      }
      if (config.maxVerificationRounds > 0 && run.round >= config.maxVerificationRounds) {
        throw new Error2(
          SpecErrors.codes.SPEC_MODE_INVALID,
          `Raise spec.run.maxVerificationRounds above ${String(run.round)} before resuming`,
        );
      }
    }
    if (!active.active) await this.enter(run.specId);
    await this.dispatcher.dispatch(
      new SpecRunResumed({ agentId: this.agentCtx.agentId, id: run.specId }),
    );
  }

  async discard(): Promise<void> {
    const run = this.agentState.get(specRunKey);
    if (run.phase !== 'blocked' || run.specId === undefined) return;
    await this.dispatcher.dispatch(
      new SpecRunCancelled({ agentId: this.agentCtx.agentId, id: run.specId, reason: 'discarded' }),
    );
  }

  async assertContractIntact(): Promise<boolean> {
    const run = this.agentState.get(specRunKey);
    if (run.specId === undefined || run.revisionSha256 === undefined) return false;
    const dir = this.specDirPathFor(run.specId);
    const files: Record<string, string> = {};
    for (const name of SPEC_REQUIRED_FILES) {
      files[name] = await this.readSpecFile(dir, name);
    }
    return specRevisionSha256(files) === run.revisionSha256;
  }

  private async assertInstallResult(): Promise<void> {
    const path = join(this.workspaceCtx.workDir, '.install', 'install-result.json');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await this.hostFs.readText(path));
    } catch {
      throw new Error2(
        SpecErrors.codes.SPEC_MODE_INVALID,
        'Install result is missing; run scripts/install-local.mjs --install first',
      );
    }
    const issue = installResultIssue(parsed);
    if (issue !== undefined) {
      throw new Error2(SpecErrors.codes.SPEC_MODE_INVALID, `Install result is invalid: ${issue}`);
    }
  }

  private cancelRun(reason: string): void {
    const run = this.agentState.get(specRunKey);
    if (run.phase !== 'implementing' && run.phase !== 'verifying') return;
    if (run.specId === undefined) return;
    void this.dispatcher
      .dispatch(new SpecRunCancelled({ agentId: this.agentCtx.agentId, id: run.specId, reason }))
      .catch(onUnexpectedError);
  }
  cancel(id?: string): void {
    this.ledgerV1 = false;
    this.cancelRun('cancel');
    void this.dispatcher
      .dispatch(new SpecModeCancel({ agentId: this.agentCtx.agentId, id }))
      .catch(onUnexpectedError);
    this.telemetry.setContext({ mode: 'agent' });
  }

  exit(id?: string): void {
    this.ledgerV1 = false;
    this.cancelRun('exit');
    void this.dispatcher
      .dispatch(new SpecModeExit({ agentId: this.agentCtx.agentId, id }))
      .catch(onUnexpectedError);
    this.telemetry.setContext({ mode: 'agent' });
  }

  async clear(): Promise<void> {
    const dir = this.activeSpecDir();
    if (dir === null) return;
    for (const name of SPEC_CLEANUP_FILES) {
      try {
        await this.hostFs.remove(join(dir, name));
      } catch {}
    }
  }

  async recordRevision(data?: SpecData): Promise<void> {
    const state = this.agentState.get(specKey);
    if (!state.active || state.id === undefined) return;
    const id = state.id;
    const current = data ?? (await this.documentData(id));
    if (current === null) return;
    const bytes = specRevisionBytes(current.files);
    const version = (state.revisionCount?.[id] ?? 0) + 1;
    const key = `spec/${id}/v${version}.md`;
    await this.blobs.put(this.agentCtx.scope(), key, bytes);
    await this.dispatcher.dispatch(
      new SpecRevision({
        agentId: this.agentCtx.agentId,
        id,
        version,
        key,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.byteLength,
      }),
    );
  }

  async recordPreflight(input: SpecPreflightInput): Promise<void> {
    const dir = this.specDirPathFor(input.id);
    const report =
      input.referenceAudit === undefined
        ? input.report
        : mergeReferenceAudit(input.report, input.referenceAudit);
    await this.hostFs.writeText(join(dir, SPEC_REVIEW_FILE), report);
    await this.dispatcher.dispatch(
      new SpecPreflightReviewed({
        agentId: this.agentCtx.agentId,
        id: input.id,
        draftSha256: input.draftSha256,
        ok: input.ok,
        at: Date.now(),
        reviewerAgentId: input.reviewerAgentId,
        summary: input.summary,
      }),
    );
  }

  async recordVerification(input: SpecVerificationInput): Promise<void> {
    const dir = this.specDirPathFor(input.id);
    const bytes = Buffer.from(input.report, 'utf8');
    const reportKey = `spec/${input.id}/verify/v${String(input.round)}.md`;
    await this.hostFs.writeText(join(dir, SPEC_VERIFICATION_FILE), input.report);
    await this.blobs.put(this.agentCtx.scope(), reportKey, bytes);
    if (input.items !== undefined || input.evidenceByTask !== undefined) {
      const jsonKey = `spec/${input.id}/verify/v${String(input.round)}.json`;
      const payload = JSON.stringify({
        items: input.items ?? [],
        evidenceByTask: input.evidenceByTask ?? {},
      });
      await this.blobs.put(this.agentCtx.scope(), jsonKey, Buffer.from(payload, 'utf8'));
    }
    await this.dispatcher.dispatch(
      new SpecRunVerified({
        agentId: this.agentCtx.agentId,
        id: input.id,
        round: input.round,
        ok: input.ok,
        reason: input.reason,
        missing: input.missing,
        reportKey,
        reportSha256: createHash('sha256').update(bytes).digest('hex'),
        items: input.items,
        evidenceByTask: input.evidenceByTask,
      }),
    );
  }

  async status(): Promise<SpecData | null> {
    const state = this.agentState.get(specKey);
    if (!state.active || state.id === undefined) return null;
    return this.documentData(state.id);
  }

  private async documentData(id: string): Promise<SpecData | null> {
    const state = this.agentState.get(specKey);
    if (!state.active || state.id !== id) return null;
    const dir = this.specDirPathFor(id);
    const files: Record<string, string> = {};
    const missing: string[] = [];
    for (const name of SPEC_REQUIRED_FILES) {
      const content = await this.readSpecFile(dir, name);
      files[name] = content;
      if (content.trim().length === 0) missing.push(name);
    }

    const progress = await this.readSpecFile(dir, SPEC_PROGRESS_FILE);
    return {
      id,
      dir,
      files,
      progress,
      missing: missing as SpecData['missing'],
      complete: missing.length === 0,
      stage: stageFor(missing),
    };
  }

  private async readSpecFile(dir: string, name: string): Promise<string> {
    try {
      return await this.hostFs.readText(join(dir, name));
    } catch {
      return '';
    }
  }

  private guardToolExecution(event: BeforeToolExecuteEvent): void {
    const dir = this.activeSpecDir();
    if (dir === null) return;

    const run = this.agentState.get(specRunKey);
    if (run.phase === 'implementing' || run.phase === 'verifying') {
      this.guardRunToolExecution(event, dir);
      return;
    }

    const toolName = event.toolCall.name;
    if (toolName === 'ExitSpecMode') {
      const format = this.ledgerV1 ? 'ledger-v1' : 'legacy';
      if (!specExitNeedsApproval(format, this.modeService.mode)) return;
      event.waitUntil(async () => {
        const decision = await this.review.requestApproval(event);
        if (decision !== undefined) return decision;
        if (this.ledgerV1) {
          return {
            veto: denyToolExecution(
              this.toolApproval.formatDenyMessage(
                'Spec approval is required for ledger-v1, even in auto mode.',
              ),
            ),
          };
        }
        return;
      });
      return;
    }

    if (toolName === 'TaskStop' || toolName === 'CronCreate' || toolName === 'CronDelete') {
      event.veto(
        denyToolExecution(
          this.toolApproval.formatDenyMessage(
            `${toolName} is not available in spec mode because it would mutate work that outlives the spec. Call ExitSpecMode first.`,
          ),
        ),
      );
      return;
    }

    const accesses = event.execution.accesses ?? [];
    const unidentified = accesses.filter((access) => access.kind !== 'file');
    if (unidentified.length > 0) {
      event.veto(denyToolExecution(this.toolApproval.formatDenyMessage(this.writeDenied)));
      return;
    }

    const writes = accesses.filter(
      (access): access is ToolFileAccess =>
        access.kind === 'file' &&
        (access.operation === 'write' || access.operation === 'readwrite'),
    );
    if (writes.length === 0) return;

    event.waitUntil(async () => {
      for (const access of writes) {
        const contained = await isWithinDirectoryResolved(
          access.path,
          dir,
          this.hostFs,
          pathClassFor(),
        );
        if (contained !== true) {
          return { veto: denyToolExecution(this.toolApproval.formatDenyMessage(this.writeDenied)) };
        }
      }
      return { executionMetadata: undefined };
    });
  }

  private guardRunToolExecution(event: BeforeToolExecuteEvent, dir: string): void {
    const toolName = event.toolCall.name;
    if (toolName === 'ExitSpecMode') {
      event.veto(
        denyToolExecution(
          this.toolApproval.formatDenyMessage(
            'This spec is already approved. The run ends when independent verification passes, or when the user cancels it.',
          ),
        ),
      );
      return;
    }

    if (toolName === 'CronCreate' || toolName === 'CronDelete') {
      event.veto(
        denyToolExecution(
          this.toolApproval.formatDenyMessage(
            `${toolName} is not available during a spec-goal run.`,
          ),
        ),
      );
      return;
    }

    if (toolName === 'TaskStop') return;

    const accesses = event.execution.accesses ?? [];
    const writes = accesses.filter(
      (access): access is ToolFileAccess =>
        access.kind === 'file' &&
        (access.operation === 'write' || access.operation === 'readwrite'),
    );
    if (writes.length === 0) return;

    const frozen = new Set<string>([...SPEC_REQUIRED_FILES, ...SPEC_GENERATED_FILES]);
    event.waitUntil(async () => {
      for (const access of writes) {
        const name = basename(access.path);
        if (!frozen.has(name)) continue;
        const contained = await isWithinDirectoryResolved(
          access.path,
          dir,
          this.hostFs,
          pathClassFor(),
        );
        if (contained === true) {
          return {
            veto: denyToolExecution(
              this.toolApproval.formatDenyMessage(
                `${name} is frozen after spec approval. Write only progress.md, or cancel the run with /spec off.`,
              ),
            ),
          };
        }
      }
      return { executionMetadata: undefined };
    });
  }
}

function pathClassFor(): ReturnType<typeof defaultPathClass> {
  return defaultPathClass();
}

function stageFor(missing: readonly string[]): SpecStage {
  if (missing.includes('requirements.md')) return 'specify';
  if (missing.includes('design.md')) return 'plan';
  if (missing.includes('tasks.md')) return 'tasks';
  return 'implement';
}
