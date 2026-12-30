import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  AgentLoopEvent,
  IAgentCronService,
  IAgentFileHistoryService,
  IAgentGoalService,
  IAgentLifecycleService,
  IAgentLoopService,
  ISessionAdditionalDirs,
  IAgentPermissionModeService,
  IAgentPlanService,
  IAgentTaskService,
  IAppendLogStore,
  IAuthSummaryService,
  IBootstrapService,
  IConfigService,
  IEventBus,
  IEventDispatcher,
  IOAuthService,
  IOAuthToolkit,
  IProjectAliases,
  IProjectService,
  ISessionContext,
  ISessionIndex,
  ISessionManager,
  ISessionRunGate,
  ITelemetryService,
  IProjectSessions,
  PRINT_MAX_TURNS_DEFAULT,
  PRINT_WAIT_CEILING_S_DEFAULT,
  SessionClosedError,
  applyPrintModeConfigDefaults,
  createCloudAppender,
  ensureMainAgent,
  isVisibleToClient,
  visibilityClientKind,
  reloadOnStale,
  ErrorCodes,
  isError2,
  resumeSessionById,
  parseAgentFileText,
  resolveAgentPath,
  resolveAgentTaskConfig,
  resolveKimiHome,
  resolvePrintBackgroundMode,
  setClampedTimeout,
  type Error2,
  type Event2,
  type IAgentScopeHandle,
  type ISessionScopeHandle,
  type LoopRunResult,
  type PrintBackgroundMode,
  type ServicesAccessor,
} from '@moonshot-ai/agent-core-v2';
import {
  isTurnStartingBlocked,
  retryErrorFields,
  toKimiErrorPayload,
  turnOutcomeReason,
  turnStartingBlockedError,
  type LoopEmitted,
  type TurnEndReason,
} from '@moonshot-ai/kimi-code-sdk/v2-host';
import {
  createKimiDeviceId,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';
import { SDKRpcClientV2, type CreatedWorktree, type WorkspaceTrustMcpServerInfo } from '@moonshot-ai/kimi-code-sdk';
import {
  initializeTelemetry,
  setCrashPhase,
  setTelemetryContext,
  setTelemetryModel,
  shouldEnableTelemetry,
  shutdownTelemetry,
} from '@moonshot-ai/kimi-telemetry';
import type { GoalUpdated } from '@moonshot-ai/agent-core-v2/features/goal/goalOps';
import type { WarningIssued } from '@moonshot-ai/agent-core-v2/agent/profile/profileOps';
import type { HookResult } from '@moonshot-ai/agent-core-v2/features/externalHooks/agent/agentExternalHooksService';
import type {
  ToolCallStarted,
  ToolUpdated,
  ToolResultEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import { sameDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { relative } from 'pathe';

import {
  CLI_CLIENT_KIND,
  CLI_SHUTDOWN_TIMEOUT_MS,
  CLI_USER_AGENT_PRODUCT,
  PROMPT_CLEANUP_TIMEOUT_MS,
  PROMPT_FILE_HISTORY_TIMEOUT_MS,
  PROMPT_READER_CHECK_TIMEOUT_MS,
} from '#/constant/app';
import { drainStdio, readerGone, tolerateClosedReader } from '#/cli/headless-exit';
import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { formatSessionWarning } from '#/tui/utils/session-warning';
import { currentKimiProfile, currentKimiRegionResolution } from '#/utils/region';
import { isDirectory, resumeElsewhereHint } from '#/utils/session-directory';

import {
  formatGoalSummaryText,
  goalExitCode,
  goalSummaryJson,
  parseHeadlessGoalCreate,
  type HeadlessGoalCreate,
} from '../goal-prompt';
import {
  type PromptRunIO,
  configuredModel,
  installPromptTerminationCleanup,
  raceWithTimeout,
  requireConfiguredModel,
} from '../run-prompt';
import { createKimiCodeHostIdentity } from '../host-identity';

import { resolveAdditionalDirs, resolveLaunchPaths } from '../launch-paths';
import { resolveOutputFormat } from '../options';
import type { CLIOptions, PromptOutputFormat } from '../options';
import {
  type PromptOutput,
  PromptJsonWriter,
  type PromptTurnWriter,
  PromptTranscriptWriter,
  writeExperimentalVersion,
  writeResumeHint,
} from '../prompt-render';

const PROMPT_UI_MODE = 'print';
const GOAL_WAIT_POLL_MS = 250;
const PROMPT_QUIESCE_POLL_MS = 10;
const CRON_FIRE_GRACE_MS = 5_000;

export async function runV2Print(
  opts: CLIOptions,
  version: string,
  io: PromptRunIO = {},
): Promise<void> {
  const startedAt = Date.now();
  tolerateClosedReader(process.stdout);
  tolerateClosedReader(process.stderr);
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const promptProcess = io.process ?? process;
  const outputFormat = resolveOutputFormat(opts);
  const workDir = process.cwd();

  writeExperimentalVersion(version, outputFormat, stdout, stderr);

  const homeDir = resolveKimiHome();
  let firstLaunch = false;
  const deviceId = createKimiDeviceId(homeDir, {
    onFirstLaunch: () => {
      firstLaunch = true;
    },
  });
  const launchPaths = resolveLaunchPaths(opts, workDir);
  const client = new SDKRpcClientV2({
    homeDir,
    identity: createKimiCodeHostIdentity(version),
    clientKind: CLI_CLIENT_KIND,
    nonInteractive: true,
    ...launchPaths,
  });
  const services = client.engineAccessor;
  const auth = services.get(IOAuthToolkit);

  const configService = services.get(IConfigService);
  await configService.ready;
  await applyPrintModeConfigDefaults(configService);
  const defaultModel = configService.get<string>('defaultModel') ?? undefined;
  let configTelemetryEnabled = true;
  try {
    configTelemetryEnabled = configService.get('telemetry') !== false;
  } catch {
    configTelemetryEnabled = true;
  }
  const telemetryEnabled = shouldEnableTelemetry({ enabled: configTelemetryEnabled });
  for (const diagnostic of configService.diagnostics()) {
    stderr.write(`${diagnostic.severity === 'error' ? 'Error' : 'Warning'}: ${diagnostic.message}\n`);
  }

  let restorePermission = async (): Promise<void> => {};
  let quiesceAgents = async (): Promise<void> => {};
  let releaseQuiescence: (() => void) | undefined;
  let settleFileHistory = async (): Promise<void> => {};
  let flushWires = async (): Promise<void> => {};
  let sessionJournalScope = '';
  let journalFlushFailed = false;
  let removeTerminationCleanup: (() => void) | undefined;
  let cleanupPromise: Promise<void> | undefined;
  let telemetryService: ITelemetryService | undefined;
  const cleanup = async (): Promise<void> => {
    const pending = (cleanupPromise ??= (async () => {
      setCrashPhase('shutdown');
      try {
        await restorePermission();
        await raceWithTimeout(quiesceAgents(), CLI_SHUTDOWN_TIMEOUT_MS).catch(() => {});
      } finally {
        try {
          await Promise.all([
            raceWithTimeout(settleFileHistory(), PROMPT_FILE_HISTORY_TIMEOUT_MS)
              .then(() => raceWithTimeout(flushWires(), CLI_SHUTDOWN_TIMEOUT_MS))
              .catch(() => {
                journalFlushFailed = true;
              }),
            telemetryService !== undefined
              ? raceWithTimeout(telemetryService.shutdown(), CLI_SHUTDOWN_TIMEOUT_MS)
              : Promise.resolve(),
            shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {}),
          ]);
          const appendLogs = services.get(IAppendLogStore);
          await client.close();
          const unsavedCount = sessionJournalScope === '' ? 0 : appendLogs.unflushedCount(sessionJournalScope);
          if (journalFlushFailed || unsavedCount > 0) {
            stderr.write(
              'Error: Session history was not fully saved. Some journal records could not be written to disk.\n',
            );
            if (!process.exitCode) process.exitCode = 1;
          }
        } finally {
          releaseQuiescence?.();
        }
      }
    })());
    try {
      await raceWithTimeout(pending, PROMPT_CLEANUP_TIMEOUT_MS);
    } finally {
      removeTerminationCleanup?.();
    }
  };
  removeTerminationCleanup = installPromptTerminationCleanup(promptProcess, cleanup);

  let worktree: CreatedWorktree | undefined;
  try {
    telemetryService = services.get(ITelemetryService);
    if (telemetryEnabled) {
      const oauth = services.get(IOAuthService);
      const getIdentity = () => oauth.resolveIdentity();
      const appender = createCloudAppender(services, {
        deviceId,
        appName: CLI_USER_AGENT_PRODUCT,
        uiMode: PROMPT_UI_MODE,
        model: opts.model ?? defaultModel,
        getAccessToken: async () => (await auth.getCachedAccessToken()) ?? null,
        getIdentity,
      });
      telemetryService.addAppender(appender);
      void appender.refreshIdentity();
      const regionResolution = currentKimiRegionResolution();
      initializeTelemetry({
        homeDir,
        deviceId,
        appName: CLI_USER_AGENT_PRODUCT,
        version,
        uiMode: PROMPT_UI_MODE,
        model: opts.model ?? defaultModel,
        region: regionResolution.region,
        regionSource: regionResolution.source,
        resolveRegion: () => currentKimiRegionResolution(),
        endpoint: () => currentKimiProfile().telemetryEndpoint,
        getAccessToken: async () =>
          (await auth.getCachedAccessToken(KIMI_CODE_PROVIDER_NAME)) ?? null,
        getIdentity,
        onUnexpectedError: (error) => console.error('[unexpected]', error),
      });
    }

    if (opts.worktree !== undefined) {
      worktree = await preparePrintWorktree(client, opts, workDir, stderr, telemetryService);
      if (worktree === undefined) {
        process.exitCode = 1;
        return;
      }
    }

    const sessionWorkDir = worktree?.cwd ?? workDir;
    const sessionOpts =
      worktree === undefined ? opts : { ...opts, environment: 'local', environmentCwd: undefined };
    try {
      const gated = await listTrustGatedMcpServers(client, sessionOpts, sessionWorkDir);
      if (gated.length > 0) stderr.write(formatTrustGatedMcpWarning(gated));
    } catch {}

    let resolved = await resolveNativeSession(
      services,
      {
        ...sessionOpts,
        agentFiles: launchPaths.agentFiles,
        addDirs:
          worktree === undefined ? opts.addDirs : resolveAdditionalDirs(opts.addDirs, workDir),
      },
      sessionWorkDir,
      defaultModel,
      stderr,
    );
    quiesceAgents = async () => {
      releaseQuiescence = await quiesceSessionAgents(resolved.session, resolved.agent);
    };
    settleFileHistory = () => settleSessionFileHistory(resolved.session, resolved.agent);
    flushWires = () => flushSessionWires(resolved.session, resolved.agent);
    sessionJournalScope = `${resolved.session.accessor.get(ISessionContext).scope('agents')}/`;

    const { missingWarning } = resolved.session.accessor.get(ISessionAdditionalDirs);
    if (missingWarning !== undefined) {
      const { readTuiConfigFile } = await import('#/tui/config');
      setLocale((await readTuiConfigFile())?.language ?? DEFAULT_LOCALE);
      stderr.write(`${formatSessionWarning(missingWarning)}\n`);
    }

    telemetryService.setContext({ session_id: resolved.session.id, model: resolved.telemetryModel });
    setTelemetryContext({ sessionId: resolved.session.id });
    setTelemetryModel(resolved.telemetryModel);
    setCrashPhase('runtime');
    if (firstLaunch) {
      telemetryService.track2('first_launch');
    }

    const goalCreate = parseHeadlessGoalCreate(opts.prompt!);
    const runTurnOnce = async (): Promise<void> => {
      if (goalCreate !== undefined) {
        await ensureNativeGoal(resolved.agent, goalCreate, resolved.goalModel);
        await runNativeGoalTurn(
          services,
          resolved.session,
          resolved.agent,
          goalCreate.objective,
          outputFormat,
          stdout,
          stderr,
        );
      } else {
        await runNativeTurn(services, resolved.session, resolved.agent, opts.prompt!, outputFormat, stdout, stderr);
      }
    };
    try {
      await reloadOnStale(
        services,
        resolved.session.id,
        async () => {
          resolved.session.accessor.get(ISessionRunGate).begin();
          if (resolved.resumed && opts.model !== undefined) {
            await resolved.agent.accessor.get(IAgentLoopService).setModel(opts.model);
          }
          const permission = resolved.agent.accessor.get(IAgentPermissionModeService);
          const previous = permission.mode;
          permission.setMode('auto');
          if (resolved.resumed) restorePermission = async () => permission.setMode(previous);
          await runTurnOnce();
        },
        {
          onReloaded: async (session) => {
            stderr.write(`Session "${session.id}" was updated by another client; reloaded it.\n`);
            const agentContext = await ensureMainAgent(session);
            const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
            restorePermission = async () => {};
            resolved = { ...resolved, session, agent, resumed: true };
          },
        },
      );
    } catch (error) {
      if (!isError2(error) || error.code !== ErrorCodes.SESSION_OCCUPIED) throw error;
      reportSessionOccupied(error, outputFormat, stdout, stderr);
      return;
    }
    writeResumeHint(resolved.session.id, outputFormat, stdout, stderr);

    telemetryService.withContext({ session_id: resolved.session.id }).track2('exit', {
      duration_ms: Date.now() - startedAt,
    });
  } finally {
    if (worktree !== undefined) await reportPrintWorktree(client, worktree, stderr);
    await cleanup();
  }
}

async function preparePrintWorktree(
  client: SDKRpcClientV2,
  opts: CLIOptions,
  cwd: string,
  stderr: PromptOutput,
  telemetry?: ITelemetryService,
): Promise<CreatedWorktree | undefined> {
  const available = await client.resolveWorkLocation(cwd).then(
    (location) => location.isGitRepo,
    () => false,
  );
  telemetry?.track2('worktree_entry_selected', { source: 'cli_flag', available });
  let created: CreatedWorktree;
  try {
    created = await client.createWorktree({ cwd, name: opts.worktree, base: opts.worktreeBase });
  } catch (error) {
    stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return undefined;
  }
  const copied = created.copiedFiles;
  if (copied.length > 0) {
    const listed = copied.slice(0, WORKTREE_LISTED_FILES).join(', ');
    const more = copied.length > WORKTREE_LISTED_FILES ? ` +${String(copied.length - WORKTREE_LISTED_FILES)} more` : '';
    stderr.write(
      `Copied ${String(copied.length)} ${copied.length === 1 ? 'file' : 'files'} from .worktreeinclude: ${listed}${more}\n`,
    );
  }
  if (created.sourceDirty) {
    stderr.write(`Uncommitted changes in ${created.sourceRoot} stay there.\n`);
  }
  if (created.cwdFallback) {
    const subdir = relative(created.sourceRoot, cwd);
    stderr.write(`${subdir} doesn't exist at this commit, so the session starts at the worktree root.\n`);
  }
  return created;
}

async function reportPrintWorktree(
  client: SDKRpcClientV2,
  created: CreatedWorktree,
  stderr: PromptOutput,
): Promise<void> {
  const listing = await client.listWorktrees(created.repoRoot).catch(() => undefined);
  const current = listing?.worktrees.find((entry) => entry.path === created.worktree.path) ?? created.worktree;
  const head = current.head ?? created.worktree.head ?? '';
  const checkout = current.branch ?? `detached at ${head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`;
  stderr.write(`Worktree: ${current.path} (${checkout})\n`);
}

async function canResumeAcrossDirs(
  services: ServicesAccessor,
  workDir: string,
  targetWorkspaceId: string | undefined,
): Promise<boolean> {
  if (targetWorkspaceId === undefined) return false;
  const project = await services.get(IProjectService).peekImplicit(workDir);
  const aliasIds = await services.get(IProjectAliases).resolveAliasIds(project.id);
  return aliasIds.includes(targetWorkspaceId);
}

interface ResolvedNativeSession {
  readonly session: ISessionScopeHandle;
  readonly agent: IAgentScopeHandle;
  readonly resumed: boolean;
  readonly telemetryModel: string | undefined;
  readonly goalModel: string | undefined;
}

async function resolveNativeSession(
  services: ServicesAccessor,
  opts: CLIOptions,
  workDir: string,
  defaultModel: string | undefined,
  stderr: PromptOutput,
): Promise<ResolvedNativeSession> {
  const sessions = services.get(ISessionManager);
  const index = services.get(ISessionIndex);

  let agentProfileName = opts.agent;
  const agentFile = opts.agentFiles[0];
  if (agentProfileName === undefined && agentFile !== undefined) {
    const agentFilePath = resolveAgentPath(
      agentFile,
      workDir,
      services.get(IBootstrapService).osHomeDir,
    );
    let agentFileText: string;
    try {
      agentFileText = await readFile(agentFilePath, 'utf8');
    } catch (error) {
      throw new Error(
        `Failed to read agent file "${agentFilePath}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    try {
      agentProfileName = parseAgentFileText({
        path: agentFilePath,
        source: 'explicit',
        text: agentFileText,
      }).name;
    } catch (error) {
      throw new Error(
        `Invalid agent file "${agentFilePath}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  const resumeById = async (id: string): Promise<ISessionScopeHandle> => {
    const session = await resumeSessionById(services, id, {
      additionalDirs: resolveAdditionalDirs(opts.addDirs, workDir),
    });
    if (session === undefined) {
      throw new Error(`Session "${id}" not found.`);
    }
    return session;
  };

  const notePlanMode = async (agent: IAgentScopeHandle, sessionId: string): Promise<void> => {
    if ((await agent.accessor.get(IAgentPlanService).status()) === null) return;
    stderr.write(
      `Session "${sessionId}" is in Plan mode, and its plan cannot be approved in print mode; ` +
        `review it with \`kimi -r ${sessionId}\`.\n`,
    );
  };

  const resume = async (sessionId: string): Promise<ResolvedNativeSession> => {
    const session = await resumeById(sessionId);
    const agentContext = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
    await notePlanMode(agent, sessionId);
    const currentModel = opts.model ?? agent.accessor.get(IAgentLoopService).getModel();
    return {
      session,
      agent,
      resumed: true,
      telemetryModel: configuredModel(opts.model, currentModel, defaultModel),
      goalModel: configuredModel(opts.model, currentModel),
    };
  };

  if (opts.session !== undefined) {
    const target = await index.get(opts.session);
    if (target === undefined) {
      throw new Error(`Session "${opts.session}" not found.`);
    }
    if (target.cwd !== undefined && !sameDir(target.cwd, workDir)) {
      if (await canResumeAcrossDirs(services, workDir, target.projectId)) {
        if (isDirectory(target.cwd)) {
          stderr.write(`Switched to ${target.cwd} to resume this session.\n`);
        } else {
          stderr.write(`Warning: working directory "${target.cwd}" no longer exists; continuing anyway.\n`);
        }
      } else {
        const hint = resumeElsewhereHint(opts.session, target.cwd);
        stderr.write(`${hint.summary}\n${hint.detail}\n\n`);
        throw new Error(hint.summary);
      }
    }
    return resume(opts.session);
  }

  if (opts.continue) {
    const view = visibilityClientKind(services.get(IBootstrapService).clientKind);
    let before: string | undefined;
    let previous;
    for (;;) {
      const page = await services.get(IProjectSessions).listForWorkdir(workDir, { limit: 20, before });
      previous = page.items.find((item) => isVisibleToClient(item.visibility, view));
      if (previous !== undefined || page.nextCursor === undefined) break;
      before = page.nextCursor;
    }
    if (previous !== undefined) return resume(previous.id);
    stderr.write(`No sessions to continue under "${workDir}"; starting a fresh session.\n`);
  }

  const model = requireConfiguredModel(opts.model, defaultModel);
  const session = await sessions.create({
    workDir,
    additionalDirs: opts.addDirs?.length ? opts.addDirs : undefined,
    mainAgentBinding: {
      profile: agentProfileName ?? 'agent',
      model,
    },
    environmentId: opts.environment,
    environmentCwd: opts.environmentCwd,
  });
  const agentContext = await ensureMainAgent(session);
  const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
  const plan = agent.accessor.get(IAgentPlanService);
  if ((await plan.status()) !== null) {
    plan.cancel();
    stderr.write('default_plan_mode is not applied in print mode, because Plan mode waits for your review.\n');
  }
  return {
    session,
    agent,
    resumed: false,
    telemetryModel: model,
    goalModel: model,
  };
}

export interface TrustGatedMcpServer {
  readonly name: string;
  readonly target: string;
}

async function listTrustGatedMcpServers(
  client: SDKRpcClientV2,
  opts: Pick<CLIOptions, 'session' | 'environment' | 'environmentCwd'>,
  workDir: string,
): Promise<readonly TrustGatedMcpServer[]> {
  const target = opts.session === undefined ? undefined : await client.engineAccessor.get(ISessionIndex).get(opts.session);
  const canResume =
    target !== undefined &&
    (target.cwd === undefined ||
      sameDir(target.cwd, workDir) ||
      (await canResumeAcrossDirs(client.engineAccessor, workDir, target.projectId)));
  const { gatedMcpServers } = await client.getWorkspaceTrustInfo(workDir, {
    sessionId: canResume ? target.id : undefined,
    environmentId: opts.environment,
    environmentCwd: opts.environmentCwd,
  });
  return gatedMcpServers.map((server) => ({ name: server.name, target: describeMcpTarget(server) }));
}

export function formatTrustGatedMcpWarning(servers: readonly TrustGatedMcpServer[]): string {
  const noun = servers.length === 1 ? 'server' : 'servers';
  const list = servers.map((server) => `${server.name} (${server.target})`).join(', ');
  return (
    `Warning: this project is not trusted; skipped ${servers.length} project-level MCP ${noun}: ${list}.\n` +
    '  Run `kimi` here and choose "Trust and continue", or set KIMI_CODE_TRUST_WORKSPACE=1, to enable them.\n\n'
  );
}

function describeMcpTarget(server: WorkspaceTrustMcpServerInfo): string {
  if (server.transport === 'stdio') {
    const args = server.args === undefined ? '' : ` ${server.args.join(' ')}`;
    return `stdio: ${server.command}${args}`;
  }
  return `${server.transport}: ${server.url}`;
}

async function runNativeTurn(
  services: ServicesAccessor,
  session: ISessionScopeHandle,
  agent: IAgentScopeHandle,
  prompt: string,
  outputFormat: PromptOutputFormat,
  stdout: PromptOutput,
  stderr: PromptOutput,
): Promise<void> {
  const writer: PromptTurnWriter =
    outputFormat === 'stream-json'
      ? new PromptJsonWriter(stdout)
      : new PromptTranscriptWriter(stdout, stderr);

  const sessionModel = agent.accessor.get(IAgentLoopService).getModel();
  await agent.accessor.get(IAuthSummaryService).ensureReady(sessionModel || undefined);

  const turnEndings = createPrintTurnEndings();
  const toolStatuses = new Map<string, string>();
  const bus = agent.accessor.get(IEventBus);
  const loop = agent.accessor.get(IAgentLoopService);
  const subscription = bus.subscribe((event: Event2<any>) => {
    dispatchNativeEvent(writer, event, stderr, toolStatuses);
  });
  const promptId = randomUUID();
  const committedTurnIds = new Set<number>();
  let turnId: number | undefined;
  let sawOutputStep = false;
  let finishTurnOutcome!: (outcome: LoopRunResult) => void;
  let failTurnOutcome!: (error: Error) => void;
  const turnOutcome = new Promise<LoopRunResult>((resolve, reject) => {
    finishTurnOutcome = resolve;
    failTurnOutcome = reject;
  });
  const promptSubscription = bus.subscribe(AgentLoopEvent, (envelope) => {
    if (envelope.agentId !== agent.id) return;
    const { event } = envelope;
    dispatchCanonicalLoopPrintEvent(writer, event);
    notePrintTurnCommitment(committedTurnIds, event);
    if (event.type === 'turn.started') {
      if (event.promptIds.includes(promptId)) turnId = event.turnId;
      return;
    }
    if (event.type === 'message.appended' && (event.source === 'normal' || event.source === 'notify')) {
      if (event.blocked !== true && event.promptId === promptId && turnId === undefined) turnId = event.turnId;
      return;
    }
    if (event.type === 'step.started' && turnId !== undefined && event.turnId === turnId) {
      sawOutputStep = true;
      return;
    }
    if (event.type === 'turn.ended') {
      const committed = committedTurnIds.delete(event.turnId);
      if (shouldRecordPrintTurnEnding(event, committed)) {
        turnEndings.push(toPrintTurnEnding(event));
      }
      const mine = turnId !== undefined
        ? event.turnId === turnId
        : (event.promptIds?.includes(promptId) ?? false);
      if (!mine) return;
      if (
        event.turnId === turnId &&
        !committed &&
        !isTurnStartingBlocked(event.outcome) &&
        !(event.promptIds?.includes(promptId) ?? false) &&
        loop.promptSnapshot(promptId)?.state === 'pending'
      ) {
        turnId = undefined;
        return;
      }
      if (event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting') {
        failTurnOutcome(new Error(
          event.outcome.cause.reason === 'blocked'
            ? 'Prompt hook blocked the request.'
            : 'Prompt turn could not be started',
        ));
        return;
      }
      if (!sawOutputStep && (event.outcome.type === 'blocked' || event.outcome.type === 'failed')) {
        failTurnOutcome(new Error('Prompt turn could not be started'));
        return;
      }
      if (event.outcome.type === 'done') {
        finishTurnOutcome({ type: 'completed', steps: 0, truncated: false });
      } else if (event.outcome.type === 'aborted') {
        finishTurnOutcome({ type: 'cancelled', steps: 0, reason: event.outcome.reason });
      } else if (event.outcome.type === 'failed') {
        finishTurnOutcome({
          type: 'failed',
          steps: 0,
          error: toKimiErrorPayload(event.outcome.error ?? new Error('Turn failed')),
        });
      } else {
        finishTurnOutcome({
          type: 'failed',
          steps: 0,
          error: new Error(event.outcome.cause.message ?? event.outcome.cause.reason),
        });
      }
      return;
    }
    if (event.type === 'prompt.canceled' && event.canceled && !sawOutputStep && event.promptId === promptId) {
      finishTurnOutcome({ type: 'cancelled', steps: 0, reason: undefined });
    }
  });
  try {
    await loop.ready();
    loop.submit({
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      attributes: { promptId, origin: { kind: 'user' } },
    });
    const result = await turnOutcome;

    writer.flushAssistant();
    if (result.type === 'completed') {
      const skipTurnId = turnId;
      if (skipTurnId === undefined) {
        throw new Error('Prompt turn ended before it started');
      }
      const configService = services.get(IConfigService);
      const taskConfig = resolveAgentTaskConfig(configService);
      const goalService = agent.accessor.get(IAgentGoalService);
      const cronService = agent.accessor.get(IAgentCronService);
      try {
        await applyPrintBackgroundPolicy({
          mode: resolvePrintBackgroundMode(configService),
          ceilingS: taskConfig?.printWaitCeilingS ?? PRINT_WAIT_CEILING_S_DEFAULT,
          maxTurns: taskConfig?.printMaxTurns ?? PRINT_MAX_TURNS_DEFAULT,
          countPending: () => countPendingBackgroundTasks(session),
          suppressTaskNotifications: (options) => {
            const active = agent.accessor.get(IAgentTaskService).list(true);
            loop.suppressTaskNotifications(active.map((task) => task.taskId), options);
          },
          drain: () => drainBackgroundTasks(session, taskConfig?.printWaitCeilingS),
          turnEndings,
          skipTurnId,
          warn: (message) => stderr.write(`Warning: ${message}\n`),
          now: () => Date.now(),
          goalActive: () => goalService.getGoal().goal?.status === 'active',
          cronNextFireAt: () => cronService.getNextFireTime(),
          turnActive: () => loop.snapshot().state === 'running',
          readerGone: () => outputLostItsReader(stdout),
        });
      } catch (error) {
        if (error instanceof PrintSteeredTurnFailedError) {
          writer.finish();
          throw error;
        }
        stderr.write(
          `Warning: print background policy failed: ${
            error instanceof Error ? error.message : String(error)
          }\n`,
        );
      }
      writer.finish();
      return;
    }
    writer.finish();
    throw new Error(formatNativeTurnFailure(result));
  } catch (error) {
    writer.finish();
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    promptSubscription.dispose();
    subscription.dispose();
  }
}

async function outputLostItsReader(output: PromptOutput): Promise<boolean> {
  if (output !== process.stdout) return false;
  await drainStdio([process.stdout], PROMPT_READER_CHECK_TIMEOUT_MS);
  return readerGone(process.stdout);
}

const PRINT_EXIT_SESSION_OCCUPIED = 4;

function reportSessionOccupied(
  error: Error2,
  outputFormat: PromptOutputFormat,
  stdout: PromptOutput,
  stderr: PromptOutput,
): void {
  const message = error.message;
  if (outputFormat === 'stream-json') {
    stdout.write(
      `${JSON.stringify({ type: 'error', code: error.code, message, details: error.details })}\n`,
    );
  } else {
    stderr.write(`${message}\n`);
  }
  process.exitCode = PRINT_EXIT_SESSION_OCCUPIED;
}

async function ensureNativeGoal(
  agent: IAgentScopeHandle,
  goal: HeadlessGoalCreate,
  model: string | undefined,
): Promise<void> {
  requireConfiguredModel(model);
  const goalService = agent.accessor.get(IAgentGoalService);
  const existing = goalService.getGoal().goal;
  if (existing?.status === 'active' && existing.objective === goal.objective) return;
  await goalService.createGoal({
    objective: goal.objective,
    replace: goal.replace,
  });
}

async function runNativeGoalTurn(
  services: ServicesAccessor,
  session: ISessionScopeHandle,
  agent: IAgentScopeHandle,
  objective: string,
  outputFormat: PromptOutputFormat,
  stdout: PromptOutput,
  stderr: PromptOutput,
): Promise<void> {
  const goalService = agent.accessor.get(IAgentGoalService);
  let completedSnapshot: { readonly status: string } | null = null;
  const subscription = agent.accessor.get(IEventBus).subscribe((event: Event2<any>) => {
    if (event.type === 'goal.updated') {
      const updated = event as unknown as GoalUpdated;
      if (updated.change?.kind === 'completion' && updated.snapshot !== null) {
        completedSnapshot = updated.snapshot;
      }
    }
  });
  let turnError: unknown;
  try {
    await runNativeTurn(services, session, agent, objective, outputFormat, stdout, stderr);
  } catch (error) {
    turnError = error;
    throw error;
  } finally {
    subscription.dispose();
    if (!isError2(turnError) || turnError.code !== ErrorCodes.SESSION_STALE) {
      const snapshot = completedSnapshot ?? goalService.getGoal().goal;
      if (outputFormat === 'stream-json') {
        stdout.write(`${JSON.stringify(goalSummaryJson(snapshot))}\n`);
      } else {
        stderr.write(`${formatGoalSummaryText(snapshot)}\n`);
      }
      const failedWhileActive = turnError !== undefined && snapshot?.status === 'active';
      if (snapshot !== null && snapshot.status !== 'complete' && !failedWhileActive) {
        process.exitCode = goalExitCode(snapshot.status);
      }
    }
  }
}

function dispatchCanonicalLoopPrintEvent(writer: PromptTurnWriter, event: LoopEmitted): void {
  switch (event.type) {
    case 'step.started':
      writer.flushAssistant();
      return;
    case 'step.ended':
      if (event.outcome.type !== 'done' || event.outcome.cause?.reason === 'steered') {
        writer.flushAssistant();
      }
      return;
    case 'llm.retry':
      writer.discardAssistant();
      writer.flushAssistant();
      if (event.reason !== 'recovery') {
        writer.writeRetrying({ ...event, ...retryErrorFields(event.error) });
      }
      return;
    case 'llm.delta.part': {
      const { part } = event;
      if (part.type === 'text') {
        writer.writeAssistantDelta(part.text);
      } else if (part.type === 'think') {
        if (part.hidden !== true) writer.writeThinkingDelta(part.think);
      } else if (part.type === 'function') {
        writer.writeToolCallDelta(part.id, part.name, part.arguments ?? undefined);
      } else if (part.type === 'tool_call_part' && part.toolCallId !== undefined) {
        writer.writeToolCallDelta(part.toolCallId, undefined, part.argumentsPart ?? undefined);
      }
      return;
    }
    case 'context.rejected':
    case 'context.settled':
    case 'hook.failed':
    case 'llm.delta.finish':
    case 'llm.delta.message_id':
    case 'llm.delta.request_id':
    case 'llm.delta.response_header':
    case 'llm.delta.timing':
    case 'llm.delta.tool_call_end':
    case 'llm.delta.usage':
    case 'llm.ended':
    case 'llm.notice':
    case 'llm.requested':
    case 'llm.started':
    case 'message.appended':
    case 'prompt.canceled':
    case 'prompt.notified':
    case 'prompt.reminded':
    case 'prompt.steered':
    case 'prompt.submitted':
    case 'step.starting':
    case 'system_prompt.settled':
    case 'tool.async_ended':
    case 'tool.delta':
    case 'tool.ended':
    case 'tool.started':
    case 'tools.settled':
    case 'turn.ended':
    case 'turn.resumed':
    case 'turn.started':
    case 'turn.starting':
      return;
  }
}

function toPrintTurnEnding(event: Extract<LoopEmitted, { type: 'turn.ended' }>): PrintTurnEnding {
  const { outcome } = event;
  const reason = turnOutcomeReason(outcome);
  const failure = outcome.type === 'failed'
    ? (outcome.error ?? new Error('Turn failed'))
    : outcome.type === 'blocked'
      ? turnStartingBlockedError(outcome.cause)
      : undefined;
  return {
    type: 'turn.ended',
    turnId: event.turnId,
    reason,
    ...(failure === undefined ? {} : { error: toKimiErrorPayload(failure) }),
  };
}

function dispatchNativeEvent(
  writer: PromptTurnWriter,
  event: Event2<any>,
  stderr: PromptOutput,
  toolStatuses: Map<string, string>,
): void {
  switch (event.type) {
    case 'hook.result':
      writer.writeHookResult(event as unknown as HookResult);
      return;
    case 'tool.call.started': {
      const started = event as unknown as ToolCallStarted;
      writer.writeToolCall(started.toolCallId, started.name, started.args);
      return;
    }
    case 'tool.result': {
      const result = event as unknown as ToolResultEvent;
      toolStatuses.delete(result.toolCallId);
      writer.writeToolResult(result.toolCallId, result.output);
      return;
    }
    case 'tool.updated': {
      const updated = event as unknown as ToolUpdated;
      if (updated.output !== undefined) {
        const text = updated.output.text;
        if (text.length > 0) stderr.write(text.endsWith('\n') ? text : `${text}\n`);
        return;
      }
      const status = updated.fields['status'];
      if (
        typeof status === 'string' &&
        status.length > 0 &&
        toolStatuses.get(updated.toolCallId) !== status
      ) {
        toolStatuses.set(updated.toolCallId, status);
        stderr.write(status.endsWith('\n') ? status : `${status}\n`);
      }
      return;
    }
    case 'auto_review.decision':
      return;
    case 'warning': {
      const warning = event as unknown as WarningIssued;
      if (warning.code === 'auto_review_unavailable') {
        stderr.write(`Warning: ${warning.message}\n`);
      }
      return;
    }
  }
}

export interface PrintTurnEnding {
  readonly type: 'turn.ended';
  readonly turnId: number;
  readonly reason: TurnEndReason;
  readonly error?: { readonly code: string; readonly message: string };
}

export function notePrintTurnCommitment(committedTurnIds: Set<number>, event: LoopEmitted): void {
  if (event.type === 'turn.resumed' || event.type === 'step.started') {
    committedTurnIds.add(event.turnId);
  } else if (
    event.type === 'message.appended' &&
    (event.source === 'normal' || event.source === 'notify') &&
    event.blocked !== true
  ) {
    committedTurnIds.add(event.turnId);
  }
}

export function shouldRecordPrintTurnEnding(
  event: Extract<LoopEmitted, { type: 'turn.ended' }>,
  committed: boolean,
): boolean {
  return isTurnStartingBlocked(event.outcome) || committed;
}

export interface PrintTurnEndings {
  next(remainingMs: number, skipTurnId: number): Promise<PrintTurnEnding | null>;
}

export function createPrintTurnEndings(): PrintTurnEndings & {
  push: (event: PrintTurnEnding) => void;
} {
  const buffer: PrintTurnEnding[] = [];
  let waiter: ((ending: PrintTurnEnding | null) => void) | undefined;
  return {
    push: (event) => {
      const resolve = waiter;
      if (resolve !== undefined) {
        waiter = undefined;
        resolve(event);
        return;
      }
      buffer.push(event);
    },
    next: async (remainingMs, skipTurnId) => {
      const deadlineAt = Date.now() + remainingMs;
      const waitOnce = (ms: number): Promise<PrintTurnEnding | null> =>
        new Promise((resolve) => {
          let settled = false;
          const settle = (value: PrintTurnEnding | null): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            waiter = undefined;
            resolve(value);
          };
          const timer = Number.isFinite(ms)
            ? setClampedTimeout(() => {
                settle(null);
              }, ms)
            : undefined;
          waiter = settle;
        });
      for (;;) {
        while (buffer.length > 0) {
          const ending = buffer.shift()!;
          if (ending.turnId !== skipTurnId) return ending;
        }
        const ms = deadlineAt - Date.now();
        if (ms <= 0) return null;
        const ending = await waitOnce(ms);
        if (ending === null) continue;
        if (ending.turnId !== skipTurnId) return ending;
      }
    },
  };
}

export class PrintSteeredTurnFailedError extends Error {}

export interface PrintBackgroundPolicyInput {
  readonly mode: PrintBackgroundMode;
  readonly ceilingS: number;
  readonly maxTurns: number;
  readonly countPending: () => number;
  readonly suppressTaskNotifications?: (options: { readonly onRestore: boolean }) => void;
  readonly drain: () => Promise<void>;
  readonly turnEndings: PrintTurnEndings;
  readonly skipTurnId: number;
  readonly warn: (message: string) => void;
  readonly now: () => number;
  readonly goalActive?: () => boolean;
  readonly cronNextFireAt?: () => number | null;
  readonly turnActive?: () => boolean;
  readonly readerGone?: () => Promise<boolean>;
}

export async function applyPrintBackgroundPolicy(
  input: PrintBackgroundPolicyInput,
): Promise<void> {
  const deadline = input.now() + input.ceilingS * 1000;
  let turns = 0;
  let lastPastFireAt: number | undefined;
  let cronWedged = false;
  let turnEnded = true;
  for (;;) {
    if ((turnEnded || input.turnActive?.() !== true) && (await input.readerGone?.()) === true) {
      input.suppressTaskNotifications?.({ onRestore: false });
      return;
    }
    if (input.turnActive?.() === true) {
      const ended = await input.turnEndings.next(deadline - input.now(), input.skipTurnId);
      if (ended !== null && ended.reason !== 'completed') {
        throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
      }
      if (ended === null) {
        input.warn(`print turn wait ceiling reached (${input.ceilingS}s), finishing`);
        return;
      }
      turnEnded = true;
      continue;
    }

    while (input.goalActive?.() === true) {
      const ended = await input.turnEndings.next(
        Math.min(deadline - input.now(), GOAL_WAIT_POLL_MS),
        input.skipTurnId,
      );
      if (ended === null && input.now() >= deadline) {
        input.warn(`print goal wait ceiling reached (${input.ceilingS}s), finishing`);
        return;
      }
      if (ended !== null && (await input.readerGone?.()) === true) {
        input.suppressTaskNotifications?.({ onRestore: false });
        return;
      }
    }

    if (!cronWedged && input.cronNextFireAt !== undefined) {
      const fireAt = input.cronNextFireAt();
      if (fireAt !== null) {
        if (fireAt <= input.now() && lastPastFireAt === fireAt) {
          cronWedged = true;
          input.warn(
            'print cron wait: next fire time stuck in the past; cron tick appears wedged, giving up on cron',
          );
        } else {
          if (fireAt <= input.now()) lastPastFireAt = fireAt;
          const ended = await input.turnEndings.next(
            Math.max(fireAt - input.now(), 0) + CRON_FIRE_GRACE_MS,
            input.skipTurnId,
          );
          if (ended !== null && ended.reason !== 'completed') {
            throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
          }
          turnEnded = ended !== null;
          continue;
        }
      }
    }

    if (input.mode !== 'steer') {
      input.suppressTaskNotifications?.({ onRestore: true });
      if (input.mode === 'drain') await input.drain();
      return;
    }

    turns += 1;
    if (input.now() >= deadline) {
      input.warn(`print steer ceiling reached (${input.ceilingS}s), finishing`);
      return;
    }
    if (turns > input.maxTurns) {
      input.warn(`print steer max turns reached (${input.maxTurns}), finishing`);
      return;
    }
    if (input.countPending() === 0) return;
    const ended = await input.turnEndings.next(deadline - input.now(), input.skipTurnId);
    if (ended === null) return;
    if (ended.reason !== 'completed') {
      throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
    }
    turnEnded = true;
  }
}

function formatTurnEndingFailure(ending: PrintTurnEnding): string {
  if (ending.error?.code === 'provider.filtered') {
    return 'Provider safety policy blocked the response.';
  }
  if (ending.error !== undefined) return `${ending.error.code}: ${ending.error.message}`;
  if (ending.reason === 'blocked') {
    return 'Prompt hook blocked the request.';
  }
  return `Prompt turn ended with reason: ${ending.reason}`;
}

function countPendingBackgroundTasks(session: ISessionScopeHandle): number {
  let count = 0;
  const agentManager = session.accessor.get(IAgentLifecycleService);
  for (const agent of agentManager.list()) {
    const handle = agentManager.handleOf(agent.agentId);
    if (handle === undefined) continue;
    count += handle.accessor.get(IAgentTaskService).list(true).length;
  }
  return count;
}

function collectSessionAgentHandles(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): IAgentScopeHandle[] {
  const agentManager = session.accessor.get(IAgentLifecycleService);
  const handles = new Set<IAgentScopeHandle>([mainAgent]);
  for (const agent of agentManager.list()) {
    const handle = agentManager.handleOf(agent.agentId);
    if (handle !== undefined) handles.add(handle);
  }
  return [...handles];
}

async function quiesceSessionAgents(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): Promise<(() => void) | undefined> {
  const handles = collectSessionAgentHandles(session, mainAgent);
  const loops = handles.flatMap((handle) => {
    try {
      return [handle.accessor.get(IAgentLoopService)];
    } catch {
      return [];
    }
  });
  await Promise.allSettled(
    handles.flatMap((handle) => {
      try {
        const tasks = handle.accessor.get(IAgentTaskService);
        return tasks.list(true).map((task) => tasks.stop(task.taskId, new SessionClosedError()));
      } catch {
        return [];
      }
    }),
  );
  for (;;) {
    for (const loop of loops) {
      for (const queueId of loop.snapshot().queue.map((item) => item.attributes?.promptId)) {
        if (queueId !== undefined) loop.cancel({ promptId: queueId });
      }
      loop.cancel();
    }
    await Promise.allSettled(loops.map((loop) => loop.settled()));
    const guards: { dispose(): void }[] = [];
    let frozen = true;
    for (const loop of loops) {
      let guard: { dispose(): void } | undefined;
      try {
        guard = loop.tryAcquireHold('quiescence');
      } catch {
        continue;
      }
      if (guard === undefined) {
        frozen = false;
        break;
      }
      guards.push(guard);
    }
    const busy = loops.some((loop) => {
      try {
        const snapshot = loop.snapshot();
        return snapshot.state === 'running' || snapshot.queue.length > 0;
      } catch {
        return false;
      }
    });
    if (frozen && !busy) {
      return () => {
        for (const guard of guards) guard.dispose();
      };
    }
    for (const guard of guards) guard.dispose();
    await new Promise((resolve) => {
      setTimeout(resolve, PROMPT_QUIESCE_POLL_MS);
    });
  }
}

async function settleSessionFileHistory(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): Promise<void> {
  await Promise.allSettled(
    collectSessionAgentHandles(session, mainAgent).map(async (handle) =>
      handle.accessor.get(IAgentFileHistoryService).settled(),
    ),
  );
}

async function flushSessionWires(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): Promise<void> {
  const results = await Promise.allSettled(
    collectSessionAgentHandles(session, mainAgent).map((handle) =>
      handle.accessor.get(IEventDispatcher).flush(),
    ),
  );
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

async function drainBackgroundTasks(
  session: ISessionScopeHandle,
  ceilingS: number | undefined,
): Promise<void> {
  const ceilingMs =
    typeof ceilingS === 'number' && Number.isFinite(ceilingS) && ceilingS > 0
      ? ceilingS * 1000
      : PRINT_WAIT_CEILING_S_DEFAULT * 1000;

  const deadline = Date.now() + ceilingMs;
  const seen = new Set<string>();
  const allWaiters: Promise<unknown>[] = [];
  while (Date.now() < deadline) {
    const batch: Promise<unknown>[] = [];
    let activeCount = 0;
    const agentManager = session.accessor.get(IAgentLifecycleService);
    for (const agent of agentManager.list()) {
      const handle = agentManager.handleOf(agent.agentId);
      if (handle === undefined) continue;
      const taskService = handle.accessor.get(IAgentTaskService);
      for (const task of taskService.list(true)) {
        activeCount++;
        if (seen.has(task.taskId)) continue;
        seen.add(task.taskId);
        const remaining = Math.max(1, deadline - Date.now());
        const waiter = taskService.wait(task.taskId, remaining);
        batch.push(waiter);
        allWaiters.push(waiter);
      }
    }
    if (activeCount === 0 || batch.length === 0) break;
    await Promise.all(batch);
  }
  if (allWaiters.length > 0) await Promise.all(allWaiters);
}

function formatNativeTurnFailure(result: LoopRunResult): string {
  if (result.type === 'failed') {
    const error = result.error as { readonly code?: string; readonly message?: string } | undefined;
    if (error?.code === 'provider.filtered') {
      return 'Provider safety policy blocked the response.';
    }
    if (error?.code !== undefined) {
      return `${error.code}: ${error.message ?? ''}`.trimEnd();
    }
    if (result.error instanceof Error) {
      return result.error.message;
    }
  }
  return `Prompt turn ended with reason: ${result.type}`;
}
