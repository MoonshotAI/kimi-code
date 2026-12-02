/**
 * `kimi -p` (print mode) runner.
 *
 * Unlike the v1 path (and the former `V2PromptHarness` / `V2Session` shim), this
 * runner drives agent-core-v2's native DI services through an SDK-owned host — no
 * `PromptHarness`, no SDK-shaped session, no v2→v1 event translation. It:
 *   - creates the host through `SDKRpcClientV2`,
 *   - creates / resumes a session and its main agent via native services,
 *   - subscribes to the main agent's per-agent `IEventBus` and renders the
 *     native `Event2` stream (payloads already carry the SDK's event shape),
 *   - drives a turn through `IAgentLoopService.enqueuePrompt()` and awaits
 *     `Turn.result` for authoritative completion,
 *   - applies the print-mode background policy (config-driven:
 *     `exit` / `drain` / `steer`) before exiting.
 *
 * Selected by `runPrompt`, which has no other engine path.
 */

import { readFile } from 'node:fs/promises';

import {
  IAgentCronService,
  IAgentGoalService,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentPlanService,
  IAgentProfileService,
  IAgentTaskService,
  IAuthSummaryService,
  IBootstrapService,
  IConfigService,
  IEventBus,
  IEventDispatcher,
  IFlagService,
  IHostFileSystem,
  IOAuthToolkit,
  IProjectAliases,
  IProjectInstanceManager,
  IProjectService,
  IProjectSessions,
  ISessionIndex,
  ISessionManager,
  ISessionRunGate,
  ITelemetryService,
  PRINT_MAX_TURNS_DEFAULT,
  PRINT_WAIT_CEILING_S_DEFAULT,
  WORKTREE_FLAG_ID,
  applyPrintModeConfigDefaults,
  createCloudAppender,
  ensureMainAgent,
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
  type McpServerConfig,
  type PrintBackgroundMode,
  type ServicesAccessor,
} from '@moonshot-ai/agent-core-v2';
import type {
  AssistantDelta,
  ThinkingDelta,
  ToolCallDelta,
} from '@moonshot-ai/agent-core-v2/agent/loop/turnEvents';
import type { TurnStepRetrying } from '@moonshot-ai/agent-core-v2/agent/loop/turnEvents';
import type { TurnEnded } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import type { PermissionMode } from '@moonshot-ai/agent-core-v2/agent/permissionPolicy/types';
import { sameDir } from '@moonshot-ai/agent-core-v2';
import type {
  ToolCallStarted,
  ToolProgress,
  ToolResultEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import {
  loadMcpServersDetailed,
  resolveMcpJsonPaths,
} from '@moonshot-ai/agent-core-v2/app/mcpConfig/configLoader';
import type { HookResult } from '@moonshot-ai/agent-core-v2/features/externalHooks/agent/agentExternalHooksService';
import type { GoalUpdated } from '@moonshot-ai/agent-core-v2/features/goal/goalOps';
import {
  createKimiDeviceId,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-oauth';
import { SDKRpcClientV2, type CreatedWorktree } from '@moonshot-ai/kimi-code-sdk';
import {
  initializeTelemetry,
  setCrashPhase,
  setTelemetryContext,
  setTelemetryModel,
  shouldEnableTelemetry,
  shutdownTelemetry,
} from '@moonshot-ai/kimi-telemetry';

import {
  CLI_SHUTDOWN_TIMEOUT_MS,
  CLI_USER_AGENT_PRODUCT,
  PROMPT_CLEANUP_TIMEOUT_MS,
} from '#/constant/app';
import { t } from '#/i18n';
import { currentKimiProfile, currentKimiRegionResolution } from '#/utils/region';
import { isDirectoryAsync, resumeElsewhereHint } from '#/utils/session-directory';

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
import { resolveOutputFormat, worktreeFlagOffError } from '../options';
import type { CLIOptions, PromptOutputFormat } from '../options';
import {
  type PromptOutput,
  PromptJsonWriter,
  type PromptTurnWriter,
  PromptTranscriptWriter,
  writeExperimentalVersion,
  writeResumeHint,
} from '../prompt-render';
import { describeWorktree, prepareLaunchWorktree, worktreeNotTrustedMessage } from '../worktree';

const PROMPT_UI_MODE = 'print';
/** Re-check `goalActive` at least this often while waiting for goal turns. */
const GOAL_WAIT_POLL_MS = 250;
/** Re-check each agent's prompt queue while waiting for it to drain at exit. */
const PROMPT_QUIESCE_POLL_MS = 10;
/**
 * Upper bound on the quiesce loop itself. `raceWithTimeout(..., CLI_SHUTDOWN_TIMEOUT_MS)`
 * at the call site only bounds the *caller*: the loop keeps running (and keeps
 * snapshotting every loop) after that race resolves, which either wedges the process
 * forever when `settled()` never resolves or spins at 100 Hz while a producer keeps
 * re-submitting. Staying under `CLI_SHUTDOWN_TIMEOUT_MS` lets the loop end on its own.
 */
const PROMPT_QUIESCE_MAX_MS = CLI_SHUTDOWN_TIMEOUT_MS - 500;
/**
 * Slack on top of a scheduled cron fire time while waiting for the steered
 * turn: covers the 1s tick poll interval plus fire → inject → turn-launch
 * latency.
 */
const CRON_FIRE_GRACE_MS = 5_000;

export async function runV2Print(
  opts: CLIOptions,
  version: string,
  io: PromptRunIO = {},
): Promise<void> {
  const startedAt = Date.now();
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
    nonInteractive: true,
    ...launchPaths,
  });
  const services = client.engineAccessor;
  const auth = services.get(IOAuthToolkit);

  const configService = services.get(IConfigService);
  await configService.ready;
  // Print-mode config defaults (task timeouts / loop step cap / subagent
  // timeout → unbounded) before anything resolves a session; only keys the
  // user left unset are filled, in the memory layer.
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
    if (diagnostic.severity === 'warning') {
      stderr.write(t('tui.statusMessages.warningPrefix', { message: diagnostic.message }) + '\n');
    }
  }
  if (opts.worktree !== undefined && !services.get(IFlagService).enabled(WORKTREE_FLAG_ID)) {
    await client.close();
    throw worktreeFlagOffError();
  }

  let restorePermission = async (): Promise<void> => {};
  let quiesceAgents = async (): Promise<void> => {};
  let releaseQuiescence: (() => void) | undefined;
  let flushWires = async (): Promise<void> => {};
  let removeTerminationCleanup: (() => void) | undefined;
  let cleanupPromise: Promise<void> | undefined;
  let telemetryService: ITelemetryService | undefined;
  let worktree: CreatedWorktree | undefined;
  const cleanup = async (): Promise<void> => {
    const pending = (cleanupPromise ??= (async () => {
      removeTerminationCleanup?.();
      setCrashPhase('shutdown');
      try {
        await restorePermission();
        // A termination signal can arrive mid-turn: cancel turns and wait for idle agents first.
        await raceWithTimeout(quiesceAgents(), CLI_SHUTDOWN_TIMEOUT_MS).catch(() => {});
      } finally {
        try {
          // Concurrent so the phases' allowances cannot sum past PROMPT_CLEANUP_TIMEOUT_MS.
          await Promise.all([
            // The turn's tail records reach the journal only via the wire's
            // async persist queue; process.exit must not cut off that queue.
            raceWithTimeout(flushWires(), CLI_SHUTDOWN_TIMEOUT_MS).catch(() => {}),
            telemetryService !== undefined
              ? raceWithTimeout(telemetryService.shutdown(), CLI_SHUTDOWN_TIMEOUT_MS)
              : Promise.resolve(),
            shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS }).catch(() => {}),
          ]);
          await client.close();
        } finally {
          // Keep producers frozen until the journals are drained and disposed.
          releaseQuiescence?.();
        }
      }
    })());
    await raceWithTimeout(pending, PROMPT_CLEANUP_TIMEOUT_MS);
  };
  removeTerminationCleanup = installPromptTerminationCleanup(promptProcess, cleanup);

  try {
    // Install the appender BEFORE resolving the session: `session_started` and
    // `session_load_failed` fire inside create()/resume(), so an appender wired
    // up only after resolveNativeSession() would drop them to the null appender.
    // The model below is the best known up front; a resumed session's real
    // model is reconciled once resolved (v2 via setContext, v1 via
    // setTelemetryModel). The v1 pipeline is initialized here too: the
    // process-wide crash handlers report through its default client, so its
    // sink must be attached before the run can crash.
    telemetryService = services.get(ITelemetryService);
    if (telemetryEnabled) {
      telemetryService.addAppender(
        createCloudAppender(services, {
          deviceId,
          appName: CLI_USER_AGENT_PRODUCT,
          uiMode: PROMPT_UI_MODE,
          model: opts.model ?? defaultModel,
          getAccessToken: async () => (await auth.getCachedAccessToken()) ?? null,
        }),
      );
      // `first_launch` is tracked once by `telemetryService.track2` below, so
      // tracking it here as well would double-send.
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
        onUnexpectedError: (error) => console.error('[unexpected]', error),
      });
    }

    if (opts.worktree !== undefined) {
      const prepared = await preparePrintWorktree(client, services, opts, workDir, stderr);
      worktree = prepared.created;
      if (!prepared.ready) {
        process.exitCode = 1;
        return;
      }
    }

    const sessionWorkDir = worktree?.cwd ?? workDir;
    const sessionOpts =
      worktree === undefined ? opts : { ...opts, environment: 'local', environmentCwd: undefined };
    // Print mode has no trust prompt, so the engine's workspace-trust gate
    // would silently drop project-level MCP servers — say so on stderr.
    try {
      const gated = await listTrustGatedMcpServers(services, sessionWorkDir, homeDir);
      if (gated.length > 0) stderr.write(formatTrustGatedMcpWarning(gated));
    } catch {
      // Best-effort: a broken mcp.json or trust store must not fail the run.
    }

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
    const { previousPermissionMode } = resolved;
    if (previousPermissionMode !== undefined) {
      restorePermission = async () => {
        resolved.agent.accessor.get(IAgentPermissionModeService).setMode(previousPermissionMode);
      };
    }
    quiesceAgents = async () => {
      releaseQuiescence = await quiesceSessionAgents(resolved.session, resolved.agent);
    };
    flushWires = () => flushSessionWires(resolved.session, resolved.agent);

    telemetryService.setContext({
      session_id: resolved.session.id,
      model: resolved.telemetryModel,
    });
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
          await runTurnOnce();
        },
        {
          onReloaded: async (session) => {
            stderr.write(
              t('tui.statusMessages.sessionReloadedAfterExternalUpdate', {
                sessionId: session.id,
              }) + '\n',
            );
            const agentContext = await ensureMainAgent(session);
            const agent = session.accessor
              .get(IAgentLifecycleService)
              .handleOf(agentContext.agentId)!;
            if (opts.model !== undefined)
              await agent.accessor.get(IAgentProfileService).setModel(opts.model);
            agent.accessor.get(IAgentPermissionModeService).setMode('auto');
            resolved = { ...resolved, session, agent };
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
    if (worktree !== undefined) {
      stderr.write(`${await describeWorktree(client, worktree)}\n`);
    }
    await cleanup();
  }
}

async function preparePrintWorktree(
  client: SDKRpcClientV2,
  services: ServicesAccessor,
  opts: CLIOptions,
  cwd: string,
  stderr: PromptOutput,
): Promise<{ readonly created?: CreatedWorktree; readonly ready: boolean }> {
  let trusted: boolean;
  try {
    trusted = await isProjectTrusted(services, cwd);
  } catch (error) {
    stderr.write(
      `${t('tui.statusMessages.mainError', {
        message: error instanceof Error ? error.message : String(error),
      })}\n`,
    );
    return { ready: false };
  }
  if (!trusted) {
    stderr.write(
      `${t('tui.statusMessages.mainError', { message: worktreeNotTrustedMessage() })}\n`,
    );
    return { ready: false };
  }
  return prepareLaunchWorktree(
    client,
    { name: opts.worktree, base: opts.worktreeBase },
    cwd,
    (text) => stderr.write(text),
  );
}

async function isProjectTrusted(services: ServicesAccessor, workDir: string): Promise<boolean> {
  const lease = await services.get(IProjectInstanceManager).acquire({ root: workDir });
  try {
    return await lease.instance.program.trust.get();
  } finally {
    lease.dispose();
  }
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
  readonly previousPermissionMode?: PermissionMode;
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

  // `--agent` selects a catalog profile by name; otherwise `--agent-file`
  // implicitly selects the profile that file defines. The file
  // is parsed here (fatal on error) so a bad file fails before any turn.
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
        t('tui.statusMessages.agentFileReadFailed', {
          path: agentFilePath,
          message: error instanceof Error ? error.message : String(error),
        }),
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
        t('tui.statusMessages.agentFileInvalid', {
          path: agentFilePath,
          message: error instanceof Error ? error.message : String(error),
        }),
        { cause: error },
      );
    }
  }

  // `--agent` / `--agent-file` are creation-only: validateOptions rejects them
  // together with --session/--continue, so resume paths only apply an
  // explicitly requested model — the bound profile is restored by the engine.
  const applyModelOverride = async (
    profile: IAgentProfileService,
    model: string | undefined,
  ): Promise<void> => {
    if (model !== undefined) await profile.setModel(model);
  };

  const resumeById = async (id: string): Promise<ISessionScopeHandle> => {
    const session = await resumeSessionById(services, id);
    if (session === undefined) {
      throw new Error(`Session "${id}" not found.`);
    }
    return session;
  };

  // Plan mode waits for the user to review the plan, and nobody can review it
  // in print mode: a resumed session still in Plan mode keeps running in Plan
  // mode, and its plan stays unapproved until the user reviews it.
  const notePlanMode = async (agent: IAgentScopeHandle, sessionId: string): Promise<void> => {
    if ((await agent.accessor.get(IAgentPlanService).status()) === null) return;
    stderr.write(t('tui.statusMessages.planModeNotReviewableInPrint', { sessionId }) + '\n');
  };

  const forceAuto = (agent: IAgentScopeHandle): PermissionMode => {
    const permissionMode = agent.accessor.get(IAgentPermissionModeService);
    const previous = permissionMode.mode;
    permissionMode.setMode('auto');
    return previous;
  };

  if (opts.session !== undefined) {
    const target = await index.get(opts.session);
    if (target === undefined) {
      throw new Error(`Session "${opts.session}" not found.`);
    }
    if (target.cwd !== undefined && !sameDir(target.cwd, workDir)) {
      if (await canResumeAcrossDirs(services, workDir, target.workspaceId)) {
        if (await isDirectoryAsync(target.cwd)) {
          stderr.write(`${t('tui.statusMessages.worktreeResumeSwitched', { path: target.cwd })}\n`);
        } else {
          stderr.write(
            `${t('tui.statusMessages.warningPrefix', {
              message: t('tui.statusMessages.worktreeResumeMissingWorkdir', { path: target.cwd }),
            })}\n`,
          );
        }
      } else {
        const hint = resumeElsewhereHint(opts.session, target.cwd);
        stderr.write(`${hint.summary}\n${hint.detail}\n\n`);
        throw new Error(hint.summary);
      }
    }
    const session = await resumeById(opts.session);
    const agentContext = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
    await notePlanMode(agent, opts.session);
    const profile = agent.accessor.get(IAgentProfileService);
    await applyModelOverride(profile, opts.model);
    const currentModel = profile.getModel();
    const previousPermissionMode = forceAuto(agent);
    return {
      session,
      agent,
      previousPermissionMode,
      telemetryModel: configuredModel(opts.model, currentModel, defaultModel),
      goalModel: configuredModel(opts.model, currentModel),
    };
  }

  if (opts.continue) {
    const [previous] = (await services.get(IProjectSessions).listForWorkdir(workDir, { limit: 1 })).items;
    if (previous !== undefined) {
      const session = await resumeById(previous.id);
      const agentContext = await ensureMainAgent(session);
      const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
      await notePlanMode(agent, previous.id);
      const profile = agent.accessor.get(IAgentProfileService);
      await applyModelOverride(profile, opts.model);
      const currentModel = profile.getModel();
      const previousPermissionMode = forceAuto(agent);
      return {
        session,
        agent,
        previousPermissionMode,
        telemetryModel: configuredModel(opts.model, currentModel, defaultModel),
        goalModel: configuredModel(opts.model, currentModel),
      };
    }
    stderr.write(`${t('tui.statusMessages.noSessionsToContinue', { workDir })}\n`);
  }

  const model = requireConfiguredModel(opts.model, defaultModel);
  const session = await sessions.create({
    workDir,
    additionalDirs: opts.addDirs?.length ? opts.addDirs : undefined,
    mainAgentBinding: {
      profile: agentProfileName ?? 'agent',
      model,
    },
    // One-shot environment overrides for the new session's initial binding;
    // validation is enforced by the environments config-resolution layer.
    environmentId: opts.environment,
    environmentCwd: opts.environmentCwd,
  });
  const agentContext = await ensureMainAgent(session);
  const agent = session.accessor.get(IAgentLifecycleService).handleOf(agentContext.agentId)!;
  // `default_plan_mode` opens new sessions in Plan mode, but nobody can review
  // a plan in print mode, so the setting is skipped for this run.
  const plan = agent.accessor.get(IAgentPlanService);
  if ((await plan.status()) !== null) {
    plan.cancel();
    stderr.write(t('tui.statusMessages.defaultPlanModeNotAppliedInPrint') + '\n');
  }
  agent.accessor.get(IAgentPermissionModeService).setMode('auto');
  return {
    session,
    agent,
    telemetryModel: model,
    goalModel: model,
  };
}

export interface TrustGatedMcpServer {
  readonly name: string;
  readonly target: string;
}

/**
 * Project-level MCP servers the workspace-trust gate leaves out in this
 * folder, identified by the origin of each entry in the final merged config
 * (mirrors the SDK's `getWorkspaceTrustInfo`). Empty when the folder is trusted
 * or nothing project-level is declared.
 */
export async function listTrustGatedMcpServers(
  services: ServicesAccessor,
  workDir: string,
  homeDir: string,
): Promise<readonly TrustGatedMcpServer[]> {
  const lease = await services
    .get(IProjectInstanceManager)
    .acquire({ root: workDir });
  try {
    if (await lease.instance.program.trust.get()) return [];
    const fs = services.get(IHostFileSystem);
    const [paths, loaded] = await Promise.all([
      resolveMcpJsonPaths({ fs, cwd: workDir, homeDir }),
      loadMcpServersDetailed({ fs, cwd: workDir, homeDir, includeProject: true }),
    ]);
    const projectPaths = new Set([paths.projectRoot, paths.project]);
    return Object.entries(loaded.servers)
      .filter(([name]) => projectPaths.has(loaded.origins[name] ?? ''))
      .map(([name, config]) => ({ name, target: describeMcpTarget(config) }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  } finally {
    lease.dispose();
  }
}

export function formatTrustGatedMcpWarning(servers: readonly TrustGatedMcpServer[]): string {
  const plural = servers.length === 1 ? '' : 's';
  const list = servers.map((server) => `${server.name} (${server.target})`).join(', ');
  return (
    t('tui.statusMessages.mcpTrustGatedWarning', {
      count: servers.length,
      plural,
      list,
    }) +
    '\n' +
    t('tui.statusMessages.mcpTrustGatedHint') +
    '\n\n'
  );
}

function describeMcpTarget(config: McpServerConfig): string {
  if (config.transport === 'stdio') {
    const args = config.args === undefined ? '' : ` ${config.args.join(' ')}`;
    return `stdio: ${config.command}${args}`;
  }
  return `${config.transport}: ${config.url}`;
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

  const sessionModel = agent.accessor.get(IAgentProfileService).data().modelAlias;
  await agent.accessor.get(IAuthSummaryService).ensureReady(sessionModel || undefined);

  const turnEndings = createPrintTurnEndings();
  const subscription = agent.accessor.get(IEventBus).subscribe((event: Event2<any>) => {
    dispatchNativeEvent(writer, event, stderr);
    // Arm the turn-endings collector before `turn.result` settles so a
    // background-task completion that steers a new turn right after the main
    // turn ends cannot have its `turn.ended` slip past the policy loop.
    if (event.type === 'turn.ended') turnEndings.push(event as TurnEnded);
  });
  try {
    const loop = agent.accessor.get(IAgentLoopService);
    const { id } = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      attributes: { origin: { kind: 'user' }, tracked: true },
    });
    const handle = loop.promptHandle(id)!;
    const turn = await handle.launched;
    if (turn === undefined) {
      // A prompt blocked by an onBeforeSubmitPrompt hook never launches a turn.
      writer.finish();
      const completion = await handle.completion;
      throw new Error(
        completion.state === 'blocked'
          ? t('tui.statusMessages.promptBlocked')
          : t('tui.statusMessages.promptTurnCannotStart'),
      );
    }
    const result = await turn.result;

    // Turn settled, but `-p` is not done until the print-mode background
    // policy says so (config-driven: exit / drain / steer). Flush the buffered
    // assistant message first so a long drain/steer wait does not withhold the
    // final message.
    writer.flushAssistant();
    if (result.type === 'completed') {
      const skipTurnId = turn.id;
      if (skipTurnId === undefined) {
        throw new Error('prompt turn completed before it started');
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
          drain: () => drainBackgroundTasks(session, taskConfig?.printWaitCeilingS),
          turnEndings,
          skipTurnId,
          warn: (message) =>
            stderr.write(t('tui.statusMessages.warningPrefix', { message }) + '\n'),
          now: () => Date.now(),
          goalActive: () => goalService.getGoal().goal?.status === 'active',
          cronNextFireAt: () => cronService.getNextFireTime(),
          turnActive: () => loop.snapshot().state === 'running',
        });
      } catch (error) {
        // A steered turn that fails fails the run (v1 parity). Anything else
        // is best-effort: a wedged background task must not fail the (already
        // completed) main turn.
        if (error instanceof PrintSteeredTurnFailedError) {
          writer.finish();
          throw error;
        }
        stderr.write(
          t('tui.statusMessages.printBackgroundPolicyFailed', {
            error: error instanceof Error ? error.message : String(error),
          }) + '\n',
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
    subscription.dispose();
  }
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
      if (snapshot !== null && snapshot.status !== 'complete') {
        process.exitCode = goalExitCode(snapshot.status);
      }
    }
  }
}

function dispatchNativeEvent(
  writer: PromptTurnWriter,
  event: Event2<any>,
  stderr: PromptOutput,
): void {
  switch (event.type) {
    case 'turn.step.started':
    case 'turn.step.interrupted':
      writer.flushAssistant();
      return;
    case 'turn.step.retrying':
      writer.discardAssistant();
      writer.writeRetrying(event as unknown as TurnStepRetrying);
      return;
    case 'assistant.delta':
      writer.writeAssistantDelta((event as unknown as AssistantDelta).delta);
      return;
    case 'hook.result':
      writer.writeHookResult(event as unknown as HookResult);
      return;
    case 'thinking.delta':
      writer.writeThinkingDelta((event as unknown as ThinkingDelta).delta);
      return;
    case 'tool.call.started': {
      const started = event as unknown as ToolCallStarted;
      writer.writeToolCall(started.toolCallId, started.name, started.args);
      return;
    }
    case 'tool.call.delta': {
      const delta = event as unknown as ToolCallDelta;
      writer.writeToolCallDelta(delta.toolCallId, delta.name, delta.argumentsPart);
      return;
    }
    case 'tool.result': {
      const result = event as unknown as ToolResultEvent;
      writer.writeToolResult(result.toolCallId, result.output);
      return;
    }
    case 'tool.progress': {
      const progress = (event as unknown as ToolProgress).update;
      if (progress.text !== undefined && progress.text.length > 0) {
        stderr.write(progress.text.endsWith('\n') ? progress.text : `${progress.text}\n`);
      }
      return;
    }
  }
}

export type PrintTurnEnding = TurnEnded;

/**
 * Source of `turn.ended` events for the print steer loop. `next` resolves with
 * the next ending (skipping `skipTurnId`, the main turn's own buffered
 * ending), or `null` when `remainingMs` elapses first.
 */
export interface PrintTurnEndings {
  next(remainingMs: number, skipTurnId: number): Promise<PrintTurnEnding | null>;
}

/**
 * Buffered `turn.ended` collector fed from the agent event bus. Events that
 * arrive while no one is waiting are queued, so endings that fire between the
 * main turn settling and the policy loop starting are not missed.
 */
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
            // oxlint-disable-next-line promise/no-multiple-resolved -- `settled` guards the single resolve; the rule cannot see it
            resolve(value);
          };
          // A delay beyond the host timer ceiling (an explicit
          // `print_wait_ceiling_s` or a far-future cron fire can still reach
          // it) is clamped by `setClampedTimeout`, so the timer can expire
          // early: the loop below treats that as a chunk boundary and
          // re-arms against the real deadline.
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
        // Timer-chunk boundary, not the real deadline: keep waiting.
        if (ending === null) continue;
        if (ending.turnId !== skipTurnId) return ending;
        // The skipped turn's own ending: keep waiting within the same budget.
      }
    },
  };
}

/** A background-task completion steered a new main turn that did not complete. */
export class PrintSteeredTurnFailedError extends Error {}

export interface PrintBackgroundPolicyInput {
  readonly mode: PrintBackgroundMode;
  readonly ceilingS: number;
  readonly maxTurns: number;
  readonly countPending: () => number;
  readonly drain: () => Promise<void>;
  readonly turnEndings: PrintTurnEndings;
  readonly skipTurnId: number;
  readonly warn: (message: string) => void;
  readonly now: () => number;
  /**
   * Reports whether an agent goal is still `active`. v2 drives goal
   * continuation as new turns (v1 keeps a single turn alive), so a `-p` goal
   * run must stay alive until the goal leaves `active`, independent of the
   * background policy.
   */
  readonly goalActive?: () => boolean;
  /**
   * Reports the next scheduled cron fire time (epoch ms), or `null` when no
   * cron task has a future fire. While it returns non-null the policy keeps
   * the process alive — the cron tick timer itself is unref'd — waiting for
   * the fire to steer a new turn, then re-evaluating (a fired one-shot task
   * disappears; a recurring one reports its advanced next fire). Cron
   * liveness is independent of the background mode: it applies under
   * `exit`/`drain` too (v1 parity). Omitted = no cron waiting.
   */
  readonly cronNextFireAt?: () => number | null;
  /**
   * Reports whether the agent loop has a turn in flight. A turn steered by a
   * cron fire is pending work the schedule alone cannot see: a fired
   * one-shot task disappears from `cronNextFireAt` at once, and a recurring
   * one keeps reporting the same past fire time until the tick can run
   * again. While this returns true the policy waits the turn out instead of
   * reading either signal as quiescence or a wedged tick. Omitted = no
   * in-flight turn is ever observed.
   */
  readonly turnActive?: () => boolean;
}

/**
 * Apply the print-mode (`kimi -p`) background-resource policy after the main
 * turn completes. A single loop re-evaluates the Session's live resources in
 * order on every round and stays alive while any of them is pending:
 *  - turn    : while the loop has a turn in flight (e.g. steered by a cron
 *              fire), wait it out — the schedule cannot represent it: a fired
 *              one-shot task vanishes from `cronNextFireAt` at once, and a
 *              recurring one reports the same past fire time until the tick
 *              runs again, so neither signal may be read as quiescence or a
 *              wedged tick mid-turn.
 *  - goal    : while a goal is `active`, keep waiting for its continuation
 *              turns (bounded by `ceilingS` as a safety net), regardless of
 *              the background mode; the goal summary drives the exit code.
 *  - cron    : while `cronNextFireAt` reports a future fire, keep waiting —
 *              the cron tick timer is unref'd, so the process must hold the
 *              event loop itself (v1 parity, independent of the mode). The
 *              fire steers a new turn; a steered turn that does not complete
 *              fails the run. Each round re-reads the next fire time, so a
 *              fired one-shot task ends the wait while a recurring one keeps
 *              it. A fire time that stays unchanged and in the past across
 *              two consecutive rounds means the tick is wedged: warn once and
 *              stop cron waiting instead of spinning.
 *  - mode    : 'exit'  → return immediately;
 *              'drain' → suppress + drain background tasks, then return;
 *              'steer' → while background tasks are still pending, stay alive
 *              so task completions steer new main turns; return once
 *              quiescent, or when the wall-clock ceiling (`ceilingS`) or the
 *              turn cap (`maxTurns`) is reached. A steered turn that does not
 *              complete fails the run.
 * The steer ceiling deadline is set once on entry, so goal/cron waiting
 * consumes the same budget.
 */
export async function applyPrintBackgroundPolicy(input: PrintBackgroundPolicyInput): Promise<void> {
  const deadline = input.now() + input.ceilingS * 1000;
  let turns = 0;
  // Cron anti-spin guard: the last fire time seen already in the past. Two
  // consecutive rounds with the same past fire time mean the tick never ran.
  let lastPastFireAt: number | undefined;
  let cronWedged = false;
  for (;;) {
    // (0) turn: an in-flight turn (e.g. steered by a cron fire) is pending
    // work the schedule cannot represent — a fired one-shot task is gone
    // from `cronNextFireAt`, and a recurring one reports a frozen past fire
    // time while the tick waits for the loop to go idle. Wait the turn out
    // before reading either signal as quiescence or a wedged tick.
    if (input.turnActive?.() === true) {
      const ended = await input.turnEndings.next(deadline - input.now(), input.skipTurnId);
      if (ended !== null && ended.reason !== 'completed') {
        throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
      }
      if (ended === null) {
        input.warn(t('tui.statusMessages.printTurnWaitCeiling', { seconds: input.ceilingS }));
        return;
      }
      continue;
    }

    // (a) goal: while a goal is `active`, keep waiting for its continuation
    // turns. Also wake on a short poll: a goal can leave `active` without any
    // further turn.ended (budget block at a turn boundary, or a pause after a
    // continuation-launch failure), which would otherwise hang the run until
    // the ceiling. A continuation turn that does not complete pauses/blocks
    // the goal, so the condition exits on the next check.
    while (input.goalActive?.() === true) {
      const ended = await input.turnEndings.next(
        Math.min(deadline - input.now(), GOAL_WAIT_POLL_MS),
        input.skipTurnId,
      );
      if (ended === null && input.now() >= deadline) {
        input.warn(t('tui.statusMessages.printGoalWaitCeiling', { seconds: input.ceilingS }));
        return;
      }
    }

    // (b) cron: keep the process alive until the pending fire steered a turn
    // (one-shot tasks vanish after firing; recurring ones advance their next
    // fire), then re-evaluate from the top.
    if (!cronWedged && input.cronNextFireAt !== undefined) {
      const fireAt = input.cronNextFireAt();
      if (fireAt !== null) {
        if (fireAt <= input.now() && lastPastFireAt === fireAt) {
          cronWedged = true;
          input.warn(t('tui.statusMessages.printCronWedged'));
        } else {
          if (fireAt <= input.now()) lastPastFireAt = fireAt;
          const ended = await input.turnEndings.next(
            Math.max(fireAt - input.now(), 0) + CRON_FIRE_GRACE_MS,
            input.skipTurnId,
          );
          if (ended !== null && ended.reason !== 'completed') {
            throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
          }
          // Fire observed (or its grace elapsed without a turn): re-read the
          // next fire time from the top.
          continue;
        }
      }
    }

    // (c) background-task mode.
    if (input.mode === 'exit') return;
    if (input.mode === 'drain') {
      await input.drain();
      return;
    }

    // 'steer'
    turns += 1;
    if (input.now() >= deadline) {
      input.warn(t('tui.statusMessages.printSteerCeiling', { seconds: input.ceilingS }));
      return;
    }
    if (turns > input.maxTurns) {
      input.warn(t('tui.statusMessages.printSteerMaxTurns', { maxTurns: input.maxTurns }));
      return;
    }
    if (input.countPending() === 0) return;
    const ended = await input.turnEndings.next(deadline - input.now(), input.skipTurnId);
    if (ended === null) return;
    if (ended.reason !== 'completed') {
      throw new PrintSteeredTurnFailedError(formatTurnEndingFailure(ended));
    }
  }
}

function formatTurnEndingFailure(ending: PrintTurnEnding): string {
  if (ending.error?.code === 'provider.filtered') {
    return t('tui.statusMessages.policyBlocked');
  }
  if (ending.error !== undefined) return `${ending.error.code}: ${ending.error.message}`;
  if (ending.reason === 'blocked') {
    return t('tui.statusMessages.promptBlocked');
  }
  return t('tui.statusMessages.promptTurnEndedReason', { reason: ending.reason });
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

/** Every agent handle in the session; the main agent is included explicitly since the lifecycle list skips `closing` agents. */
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

/**
 * Stop producers, drain prompts, and cancel turns so closing records exist
 * before the wire flush; returns a release holding a guard per loop.
 */
async function quiesceSessionAgents(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): Promise<(() => void) | undefined> {
  const handles = collectSessionAgentHandles(session, mainAgent);
  const loops = handles.flatMap((handle) => {
    try {
      return [handle.accessor.get(IAgentLoopService)];
    } catch {
      // A torn-down agent scope has no loop to quiesce.
      return [];
    }
  });
  // Task producers bypass the prompt queue and dispatch termination records
  // straight to the wire; stop them first so the flush can persist those.
  await Promise.allSettled(
    handles.flatMap((handle) => {
      try {
        return [handle.accessor.get(IAgentTaskService).stopAllOnExit('Session closed')];
      } catch {
        return [];
      }
    }),
  );
  // Repeat until every queue is empty and every loop freezable: a prompt can
  // still surface from the launch window or a cancelled turn's settle chain.
  // Both waits are bounded by one deadline: a `settled()` that never resolves
  // would otherwise park the iteration before it can sleep, and the caller's
  // `raceWithTimeout` cannot end a loop it has already stopped waiting on.
  const deadline = Date.now() + PROMPT_QUIESCE_MAX_MS;
  const remainingMs = (): number => deadline - Date.now();
  const waitForSettleOrDeadline = async (): Promise<void> => {
    const remaining = remainingMs();
    if (remaining <= 0) return;
    await Promise.race([
      Promise.allSettled(loops.map((loop) => loop.settled())),
      new Promise<void>((resolve) => {
        setTimeout(resolve, remaining).unref?.();
      }),
    ]);
  };
  const waitForPollOrDeadline = async (): Promise<void> => {
    const remaining = remainingMs();
    if (remaining <= 0) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(PROMPT_QUIESCE_POLL_MS, remaining)).unref?.();
    });
  };
  for (;;) {
    if (remainingMs() <= 0) return undefined;
    for (const loop of loops) {
      for (const queueId of loop.snapshot().queue.map(
        (item) => (item.attributes as { readonly promptId?: string } | undefined)?.promptId,
      )) {
        if (queueId !== undefined) loop.cancel({ promptId: queueId });
      }
      loop.cancel();
    }
    await waitForSettleOrDeadline();
    const guards: { dispose(): void }[] = [];
    let frozen = true;
    for (const loop of loops) {
      let guard: { dispose(): void } | undefined;
      try {
        guard = loop.tryAcquireQuiescence();
      } catch {
        // A disposed loop cannot accept new submissions; it needs no guard.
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
    if (remainingMs() <= 0) return undefined;
    await waitForPollOrDeadline();
  }
}

/** Flush every session agent's wire journal; each flush settles independently. */
async function flushSessionWires(
  session: ISessionScopeHandle,
  mainAgent: IAgentScopeHandle,
): Promise<void> {
  await Promise.allSettled(
    collectSessionAgentHandles(session, mainAgent).map((handle) =>
      handle.accessor.get(IEventDispatcher).flush(),
    ),
  );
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
    const suppressions: Promise<void>[] = [];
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
        suppressions.push(taskService.suppressTerminalNotification(task.taskId));
        const remaining = Math.max(1, deadline - Date.now());
        const waiter = taskService.wait(task.taskId, remaining);
        batch.push(waiter);
        allWaiters.push(waiter);
      }
    }
    if (suppressions.length > 0) await Promise.all(suppressions);
    if (activeCount === 0 || batch.length === 0) break;
    await Promise.all(batch);
  }
  if (allWaiters.length > 0) await Promise.all(allWaiters);
}

function formatNativeTurnFailure(result: LoopRunResult): string {
  if (result.type === 'failed') {
    const error = result.error as { readonly code?: string; readonly message?: string } | undefined;
    if (error?.code === 'provider.filtered') {
      return t('tui.statusMessages.policyBlocked');
    }
    if (error?.code !== undefined) {
      return `${error.code}: ${error.message ?? ''}`.trimEnd();
    }
    if (result.error instanceof Error) {
      return result.error.message;
    }
  }
  return t('tui.statusMessages.promptTurnEndedReason', { reason: result.type });
}
