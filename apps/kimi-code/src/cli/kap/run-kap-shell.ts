import { execFileSync, spawnSync } from 'node:child_process';

import { CLI_CLIENT_KIND, TUI_HOST_UI_CAPABILITIES } from '#/constant/app';
import { loadTuiConfig, resolveAnimationFrameRate, resolveTuiMode, TuiConfigParseError, type TuiConfig } from '#/tui/config';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { KimiKapTUI } from '#/tui/kap-tui';
import { currentTheme, getColorPalette } from '#/tui/theme';
import { combineStartupNotice } from '#/tui/utils/startup';
import { resolveCommandPath } from '#/utils/process/resolve-command';
import { startupTrace } from '#/utils/startup-trace';
import { restoreTerminalModes } from '#/utils/terminal-restore';

import { resolveAgentProfileSelection } from '../agent-selection';
import { createKimiCodeHostIdentity } from '../host-identity';
import { resolveAdditionalDirs, resolveLaunchPaths } from '../launch-paths';
import type { CLIOptions } from '../options';
import { InProcessKapClient } from './client';

export async function runKapShell(
  opts: CLIOptions,
  version: string,
): Promise<void> {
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

  const palette = await getColorPalette(tuiConfig.theme);
  currentTheme.setPalette(palette);

  const workDir = process.cwd();
  const launchPaths = resolveLaunchPaths(opts, workDir);

  startupTrace('kap:server:begin');
  const client = await InProcessKapClient.start({
    hostIdentity: createKimiCodeHostIdentity(version),
    clientKind: CLI_CLIENT_KIND,
    surface: 'tui',
    uiCapabilities: TUI_HOST_UI_CAPABILITIES,
    skillDirs: launchPaths.skillDirs,
    agentFiles: launchPaths.agentFiles,
    onStage: startupTrace,
  });
  startupTrace('kap:server:end');

  const [meta, config, workLocation, modelsRes, providersRes, _trustInfo, agentProfile] =
    await Promise.all([
      client.getMeta(),
      client.getConfig(),
      client.resolveWorkLocation(workDir),
      client.listModels(),
      client.listProviders(),
      client.getWorkspaceTrustInfo(workDir).catch(() => undefined),
      resolveAgentProfileSelection(opts, workDir),
    ]);
  startupTrace('config:loaded');

  const tuiModeResolution = resolveTuiMode(tuiConfig.tuiMode);
  const animationFrameRateResolution = resolveAnimationFrameRate();
  const tuiDom = meta.experimental_flags?.['tui_dom'] === true;

  const tui = new KimiKapTUI(client, {
    cliOptions:
      opts.worktree !== undefined ? { ...opts, agentFiles: launchPaths.agentFiles } : opts,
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
    tuiDom,
    version,
    workLocation,
    config,
    meta,
    models: modelsRes.items,
    providers: providersRes.items,
    startupNotice: combineStartupNotice(configWarning, animationFrameRateResolution.warning),
  });

  let savedStty: string | undefined;
  const sttyPath = process.platform === 'win32' ? undefined : resolveCommandPath('stty');
  if (sttyPath !== undefined) {
    try {
      const saved = execFileSync(sttyPath, ['-g'], {
        encoding: 'utf8',
        stdio: ['inherit', 'pipe', 'ignore'],
      });
      savedStty = saved.trim();
      execFileSync(sttyPath, ['-ixon'], { stdio: ['inherit', 'ignore', 'ignore'] });
    } catch {}
  }
  const restoreStty = (): void => {
    if (sttyPath === undefined || savedStty === undefined) return;
    const args = savedStty.split(/\s+/).filter((arg) => arg.length > 0);
    if (args.length === 0) return;
    spawnSync(sttyPath, args, { stdio: ['inherit', 'ignore', 'ignore'] });
  };

  const emergencyExit = (exitCode: number): void => {
    restoreTerminalModes();
    restoreStty();
    process.exit(exitCode);
  };
  const onUncaughtException = (): void => emergencyExit(1);
  const onUnhandledRejection = (): void => emergencyExit(1);
  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);
  const removeCrashHandlers = (): void => {
    process.off('uncaughtException', onUncaughtException);
    process.off('unhandledRejection', onUnhandledRejection);
  };

  tui.onExit = async (exitCode = 0) => {
    const sessionId = tui.getCurrentSessionId();
    const hasContent = tui.hasSessionContent();
    const gutter = ' '.repeat(CHROME_GUTTER);
    if (tui.exitError === undefined) process.stdout.write(`${gutter}Bye!\n`);
    else process.stderr.write(`${tui.exitError}\n`);
    if (sessionId !== '' && hasContent) {
      process.stderr.write(`\n${gutter}To resume this session: kimi -r ${sessionId}\n`);
    }
    removeCrashHandlers();
    restoreStty();
    process.exit(exitCode);
  };

  try {
    startupTrace('tui.start:begin');
    await tui.start();
    startupTrace('tui.start:end');
  } catch (error) {
    removeCrashHandlers();
    restoreStty();
    await client.close().catch(() => {});
    throw error;
  }
}
