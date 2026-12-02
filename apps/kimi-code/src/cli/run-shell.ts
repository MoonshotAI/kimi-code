import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

import { flushDiagnosticLogsSync, log, type KimiHarness } from '@moonshot-ai/kimi-code-sdk';
import {
  setCrashPhase,
  shutdownTelemetry,
  track,
  withTelemetryContext,
} from '@moonshot-ai/kimi-telemetry';

import { CLI_SHUTDOWN_TIMEOUT_MS, CLI_UI_MODE, TUI_HOST_UI_CAPABILITIES } from '#/constant/app';
import { setLocale, t } from '#/i18n';
import { detectPendingMigration, resolveLegacySourceHome, sameLegacyPath } from '#/migration/index';
import type { TuiConfig } from '#/tui/config';
import { loadTuiConfig, resolveAnimationFrameRate, resolveTuiMode, TuiConfigParseError } from '#/tui/config';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { KimiTUI } from '#/tui/index';
import { currentTheme, getColorPalette } from '#/tui/theme';
import { combineStartupNotice } from '#/tui/utils/startup';
import { resolveCommandPath } from '#/utils/process/resolve-command';
import { startupTrace } from '#/utils/startup-trace';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';
import { restoreTerminalModes } from '#/utils/terminal-restore';

import { resolveAgentProfileSelection } from './agent-selection';
import { createTelemetryHarness } from './harness';
import { resolveAdditionalDirs, resolveLaunchPaths } from './launch-paths';
import { worktreeFlagOffError, type CLIOptions } from './options';
import { initializeCliTelemetry } from './telemetry';
import { detectNativeInstall } from './update/source';
import { describeWorktree, prepareLaunchWorktree, worktreeNotTrustedMessage } from './worktree';

/** The `node:child_process` surface the shell startup touches `stty` through. */
export interface RunShellChildProcess {
  readonly execFileSync: typeof execFileSync;
  readonly spawnSync: typeof spawnSync;
}

const SYSTEM_CHILD_PROCESS: RunShellChildProcess = { execFileSync, spawnSync };

export async function runShell(
  opts: CLIOptions,
  version: string,
  runOptions: {
    readonly migrateOnly?: boolean;
    readonly startupWarnings?: readonly string[];
    readonly childProcess?: RunShellChildProcess;
    readonly programResumeToken?: string;
  } = {},
): Promise<void> {
  const childProcess = runOptions.childProcess ?? SYSTEM_CHILD_PROCESS;
  const startedAt = Date.now();
  const configStartedAt = startedAt;
  const configWarnings: string[] = [];
  let tuiConfig: TuiConfig;
  let configWarning: string | undefined;
  try {
    tuiConfig = await loadTuiConfig(undefined, (message) => {
      configWarnings.push(message);
    });
    configWarning = configWarnings.length > 0 ? configWarnings.join('\n') : undefined;
  } catch (error) {
    if (!(error instanceof TuiConfigParseError)) throw error;
    tuiConfig = error.fallback;
    configWarning = error.message;
  }

  // Initialise the global Theme singleton before pi-tui grabs stdin.
  const themeReady = getColorPalette(tuiConfig.theme).then(({ palette, resolved }) => {
    currentTheme.setPalette(palette, resolved);
  });

  const workDir = process.cwd();
  const launchPaths = resolveLaunchPaths(opts, workDir);
  // The agent-core-v2 route is the only engine (same engine as `kimi -p`):
  // the harness is the SDK's v2-backed client, so the whole TUI runs on the
  // agent-core-v2 engine.
  let tui!: KimiTUI;
  const { harness, telemetryBootstrap } = createTelemetryHarness({
    version,
    skillDirs: launchPaths.skillDirs,
    // The TUI renders the mid-turn update panel; declaring it here is what
    // makes the engine offer NotifyUser to this process and to no other host.
    uiCapabilities: TUI_HOST_UI_CAPABILITIES,
    onOAuthRefresh: (outcome) => {
      if (outcome.success) {
        track('oauth_refresh', { outcome: 'success' });
        return;
      }
      track('oauth_refresh', {
        outcome: 'error',
        reason: outcome.reason,
      });
    },
    sshPassword: {
      prompt: (environmentId) => tui.promptSshPassword(environmentId),
      askpassCommand: detectNativeInstall().native
        ? [process.execPath]
        : [process.execPath, ...process.execArgv, process.argv[1]!],
    },
    sessionStartedProperties: { yolo: opts.yolo, auto: opts.auto, plan: opts.plan, afk: false },
  });
  startupTrace('harness:created');
  log.info('kimi-code starting', {
    version,
    uiMode: CLI_UI_MODE,
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    workDir,
  });

  await harness.ensureConfigFile();
  const legacySource = resolveLegacySourceHome(process.env, homedir(), process.cwd());
  const sourceIsTarget = sameLegacyPath(legacySource.sourceHome, harness.homeDir);
  if (sourceIsTarget) {
    await themeReady;
    process.stderr.write(
      `  KIMI_SHARE_DIR (${legacySource.sourceHome}) points at the Kimi Code home; legacy migration is disabled. Unset it or point it at the kimi-cli data directory to migrate.\n`,
    );
  }
  const migrationPromise = sourceIsTarget
    ? Promise.resolve(null)
    : detectPendingMigration({
        sourceHome: legacySource.sourceHome,
        skillsSourceHome: legacySource.skillsSourceHome,
        targetHome: harness.homeDir,
        ignoreMarker: runOptions.migrateOnly,
      });
  const configPromise = runOptions.migrateOnly === true ? undefined : harness.getConfig();
  const [migrationPlan, loadedConfig] = await Promise.all([
    migrationPromise,
    configPromise,
    themeReady,
  ]);
  if (runOptions.migrateOnly === true && migrationPlan === null) {
    if (!sourceIsTarget) {
      process.stdout.write(t('tui.statusMessages.shellNothingToMigrate') + '\n');
    }
    await harness.close();
    return;
  }
  const config = loadedConfig ?? (await harness.getConfig());
  startupTrace('config:loaded');
  // Apply the UI locale before the worktree block: its flag, trust and
  // creation notices are written before KimiTUI starts.
  setLocale(tuiConfig.locale);
  let sessionWorkDir = workDir;
  let worktreeNotice: string | undefined;
  if (opts.worktree !== undefined) {
    const features = await harness.getExperimentalFeatures();
    if (!features.some((feature) => feature.id === 'worktree' && feature.enabled)) {
      await harness.close();
      throw worktreeFlagOffError();
    }
    let trusted: boolean;
    try {
      trusted = (await harness.getWorkspaceTrustInfo(workDir)).trusted;
    } catch (error) {
      process.stderr.write(
        `${t('tui.statusMessages.mainError', {
          message: error instanceof Error ? error.message : String(error),
        })}\n`,
      );
      await harness.close();
      process.exitCode = 1;
      return;
    }
    if (!trusted) {
      process.stderr.write(
        `${t('tui.statusMessages.mainError', { message: worktreeNotTrustedMessage() })}\n`,
      );
      await harness.close();
      process.exitCode = 1;
      return;
    }
    const prepared = await prepareLaunchWorktree(
      harness,
      { name: opts.worktree, base: opts.worktreeBase },
      workDir,
      (text) => process.stderr.write(text),
    );
    if (!prepared.ready || prepared.created === undefined) {
      if (prepared.created !== undefined) {
        process.stderr.write(`${await describeWorktree(harness, prepared.created)}\n`);
      }
      await harness.close();
      process.exitCode = 1;
      return;
    }
    sessionWorkDir = prepared.created.cwd;
    worktreeNotice = await describeWorktree(harness, prepared.created);
  }
  // Config diagnostics (deprecated keys, invalid sections, ...) are surfaced
  // by the TUI itself at `finishStartup` via `showConfigWarningsIfAny` —
  // folded into the dim startup notice they were too easy to miss.
  const configMs = Date.now() - configStartedAt;
  // Keep the engine's own translation instance in step with the UI locale so
  // tool output and error copy follow it.
  harness.setEngineLocale(tuiConfig.locale);

  // Resolve --agent/--agent-file once for the startup session; validateOptions
  // has already rejected them alongside --session/--continue.
  const agentProfile = await resolveAgentProfileSelection(opts, workDir);
  const tuiModeResolution = resolveTuiMode(tuiConfig.tuiMode);
  const animationFrameRateResolution = resolveAnimationFrameRate();
  // Degraded native workers (embeddable-asset install failures) are appended to
  // the same dim startup notice as tui.toml parse errors, so a broken install
  // is visible on screen instead of only in the trace file.
  const startupNotice = combineStartupNotice(
    combineStartupNotice(
      combineStartupNotice(
        configWarning,
        runOptions.startupWarnings?.length ? runOptions.startupWarnings.join('\n') : undefined,
      ),
      animationFrameRateResolution.warning,
    ),
    worktreeNotice,
  );
  tui = new KimiTUI(harness, {
    cliOptions:
      opts.worktree !== undefined
        ? { ...opts, agentFiles: launchPaths.agentFiles, environment: 'local', environmentCwd: undefined }
        : opts,
    agentProfile,
    additionalDirs:
      opts.worktree !== undefined
        ? resolveAdditionalDirs(opts.addDirs, workDir)
        : opts.addDirs?.length
          ? opts.addDirs
          : undefined,
    tuiConfig,
    resolvedTuiMode: tuiModeResolution.mode,
    animationFrameRate: animationFrameRateResolution.fps,
    version,
    workDir: sessionWorkDir,
    startupNotice,
    migrationPlan,
    migrateOnly: runOptions.migrateOnly,
    telemetryDisabled: config.telemetry === false,
    ...(runOptions.programResumeToken === undefined
      ? {}
      : { programResumeToken: runOptions.programResumeToken }),
  });

  initializeCliTelemetry({
    harness,
    bootstrap: telemetryBootstrap,
    config,
    version,
    uiMode: CLI_UI_MODE,
  });
  setCrashPhase('runtime');

  const trackLifecycleForSession = (
    sessionId: string,
    event: string,
    properties?: Parameters<KimiHarness['track']>[1],
  ) => {
    if (sessionId.length === 0) {
      harness.track(event, properties);
      return;
    }
    withTelemetryContext({ sessionId }).track(event, properties);
  };
  const trackLifecycle = (event: string, properties?: Parameters<KimiHarness['track']>[1]) => {
    trackLifecycleForSession(tui.getCurrentSessionId(), event, properties);
  };

  let savedStty: string | undefined;
  // stty runs before tui.start() reaches the workspace trust gate, so it must
  // never be resolved by name through PATH: a `.` or empty PATH segment would
  // let an untrusted checkout plant an `stty` executable and run it pre-trust.
  // resolveCommandPath returns an absolute path and refuses hits inside the
  // cwd; when it cannot resolve stty, skip the save/restore entirely — it is
  // best-effort terminal hygiene, not required for startup.
  // stty is also POSIX-only, so skip it on Windows instead of relying on the
  // catch below.
  const sttyPath = process.platform === 'win32' ? undefined : resolveCommandPath('stty');
  if (sttyPath !== undefined) {
    try {
      // stty operates on the terminal behind stdin, so stdin must be the TTY —
      // piping /dev/null (ignore) makes stty fail with "not a tty".
      const saved = childProcess.execFileSync(sttyPath, ['-g'], {
        encoding: 'utf8',
        stdio: ['inherit', 'pipe', 'ignore'],
      });
      savedStty = saved.trim();
      childProcess.execFileSync(sttyPath, ['-ixon'], { stdio: ['inherit', 'ignore', 'ignore'] });
    } catch {
      /* ignore */
    }
  }
  const restoreStty = (): void => {
    if (sttyPath === undefined || savedStty === undefined) return;
    const args = savedStty.split(/\s+/).filter((arg) => arg.length > 0);
    if (args.length === 0) return;
    childProcess.spawnSync(sttyPath, args, { stdio: ['inherit', 'ignore', 'ignore'] });
  };

  // If we crash without going through KimiTUI.stop(), the terminal is left in
  // raw mode with a hidden cursor and XON/XOFF flow control disabled. Restore
  // both before exiting so the user's shell is usable afterwards.
  const emergencyExit = (exitCode: number): void => {
    // The crash log above is only enqueued into the async sink; flush it
    // synchronously or the `process.exit()` below would drop the one line that
    // explains why we crashed. Best-effort: an exit path must never throw.
    try {
      flushDiagnosticLogsSync();
    } catch {
      /* ignore */
    }
    restoreTerminalModes();
    restoreStty();
    process.exit(exitCode);
  };
  const onUncaughtException = (error: unknown): void => {
    try {
      log.error('uncaughtException, restoring terminal and exiting', { error: String(error) });
    } catch {
      /* ignore */
    }
    emergencyExit(1);
  };
  const onUnhandledRejection = (reason: unknown): void => {
    try {
      log.error('unhandledRejection, restoring terminal and exiting', { reason: String(reason) });
    } catch {
      /* ignore */
    }
    emergencyExit(1);
  };
  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);
  // Remove the crash handlers once the TUI exits cleanly so repeated runShell()
  // calls in the same process (e.g. tests) don't accumulate process listeners.
  const removeCrashHandlers = (): void => {
    process.off('uncaughtException', onUncaughtException);
    process.off('unhandledRejection', onUnhandledRejection);
  };

  tui.onExit = async (exitCode = 0) => {
    const sessionId = tui.getCurrentSessionId();
    const hasContent = tui.hasSessionContent();
    setCrashPhase('shutdown');
    trackLifecycle('exit', {
      duration_ms: Date.now() - startedAt,
      tui_mode: tui.state.ui.mode,
      tui_mode_config: tuiModeResolution.config,
      tui_mode_fallback: tuiModeResolution.fallback,
    });
    try {
      await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
    } catch {}
    const gutter = ' '.repeat(CHROME_GUTTER);
    process.stdout.write(`${gutter}${t('tui.statusMessages.shellBye')}\n`);
    const hints: string[] = [];
    if (sessionId !== '' && hasContent) {
      hints.push(`${gutter}${t('tui.statusMessages.shellResumeHint', { sessionId })}`);
    }
    if (tui.exitOpenUrl !== undefined) {
      hints.push(
        `${gutter}${t('tui.statusMessages.webOpenUrl', { url: toTerminalHyperlink(tui.exitOpenUrl, tui.exitOpenUrl) })}`,
      );
    }
    if (hints.length > 0) {
      process.stderr.write(`\n${hints.join('\n')}\n`);
    }
    removeCrashHandlers();
    restoreStty();
    if (tui.exitForegroundTask !== undefined) {
      // `/web` starting a new server: the TUI has shut down cleanly; hand the
      // terminal to the foreground server instead of exiting. The task runs
      // until the server stops (Ctrl+C), then this process exits.
      await tui.exitForegroundTask(exitCode);
      return;
    }
    process.exit(exitCode);
  };
  try {
    const initStartedAt = Date.now();
    startupTrace('tui.start:begin');
    await tui.start();
    startupTrace('tui.start:end');
    const initMs = Date.now() - initStartedAt;
    const startupSessionId = tui.getCurrentSessionId();
    const mcpMs = await tui.getStartupMcpMs();
    trackLifecycleForSession(startupSessionId, 'startup_perf', {
      duration_ms: Date.now() - startedAt,
      config_ms: configMs,
      init_ms: initMs,
      mcp_ms: mcpMs,
      tui_mode: tui.state.ui.mode,
      tui_mode_config: tuiModeResolution.config,
      tui_mode_fallback: tuiModeResolution.fallback,
    });
  } catch (error) {
    removeCrashHandlers();
    setCrashPhase('shutdown');
    trackLifecycle('exit', {
      duration_ms: Date.now() - startedAt,
      tui_mode: tui.state.ui.mode,
      tui_mode_config: tuiModeResolution.config,
      tui_mode_fallback: tuiModeResolution.fallback,
    });
    try {
      await shutdownTelemetry({ timeoutMs: CLI_SHUTDOWN_TIMEOUT_MS });
    } catch {}
    await harness.close();
    throw error;
  }
}
