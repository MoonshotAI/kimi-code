import { delayMainForPerf, quitOnPerfRequest } from '../diagnostics/perf-lab';
import { app } from 'electron';

import { startCrashReporter } from '../diagnostics/crash-reporter';
import { initMainLogging, log, logLaunchBanner, onStartupStep } from '../diagnostics/log';
import { startWarmUpsAfter } from '../browser/browser-surface-warmup';
import { enableMainCompileCache } from './compile-cache';
import { e2eWindowMode } from './e2e-mode';
import { registerAppSchemes } from './protocol';
import { startShellEnvProbe } from '../system/shell-env';
import { isCanaryVersion, isPreviewVersion } from '../release/release-channel';
import { bootActivePrPreview, bootExtraPrPreviewWindow, logPrPreviewBootOutcome } from '../release/pr-preview-boot';
import { consumePendingStableImport } from '../release/stable-settings-import';
import {
  applyRuntimeEnvironmentOverrides,
  captureOriginalRuntimeEnvironment,
  logRuntimeEnvironmentBootIssue,
} from './runtime-environment';

const DEV_RELAUNCH_EXIT_CODE = 75;

if (!app.isPackaged && process.env['KIMI_DESKTOP_DEV_SUPERVISOR'] === '1') {
  let devRelaunchRequested = false;
  const originalExit = app.exit.bind(app);
  app.relaunch = (): void => {
    devRelaunchRequested = true;
  };
  app.exit = (exitCode?: number): void => {
    originalExit(devRelaunchRequested && (exitCode === undefined || exitCode === 0) ? DEV_RELAUNCH_EXIT_CODE : exitCode);
  };
}

if (isCanaryVersion(app.getVersion())) {
  app.setName('Kimi Code Canary');
} else if (isPreviewVersion(app.getVersion())) {
  app.setName('Kimi Code Preview');
}

if (e2eWindowMode() === 'quiet' && process.platform === 'darwin') app.setActivationPolicy('prohibited');

if (process.platform === 'win32' && process.argv.includes('--restore-lid-sleep-on-uninstall')) {
  initMainLogging();
  void import('../system/uninstall-power-settings')
    .then(({ restorePowerSettingsForUninstall }) => restorePowerSettingsForUninstall())
    .catch((error: unknown) => {
      log.error('[uninstall] unexpected failure while restoring lid-close power settings', error);
      app.exit(1);
    });
} else {
  captureOriginalRuntimeEnvironment();
  if (!bootExtraPrPreviewWindow() && !bootActivePrPreview()) {
    applyRuntimeEnvironmentOverrides();
    initMainLogging();
    delayMainForPerf();
    quitOnPerfRequest(onStartupStep);
    enableMainCompileCache({
      userDataDir: app.getPath('userData'),
      version: app.getVersion(),
      packaged: app.isPackaged,
      log,
    })?.flushSoonAfter(onStartupStep);
    startWarmUpsAfter(onStartupStep);
    logRuntimeEnvironmentBootIssue(log);
    logLaunchBanner();
    logPrPreviewBootOutcome(log);
    startCrashReporter();
    if (isCanaryVersion(app.getVersion())) {
      try {
        consumePendingStableImport(app.getPath('userData'), log);
      } catch (error) {
        log.warn(`[kimi-desktop] stable UI-settings import errored: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    registerAppSchemes();

    void startShellEnvProbe();

    app.commandLine.appendSwitch(
      'enable-features',
      [
        'DocumentPolicyIncludeJSCallStacksInCrashReports',
        ...(process.platform === 'linux' ? ['GlobalShortcutsPortal'] : []),
      ].join(','),
    );

    if (process.argv.includes('--screenshot-diagnostics')) {
      void import('../screenshot/screenshot-diagnostics').then(({ runScreenshotDiagnostics }) => runScreenshotDiagnostics());
    } else {
      void import('./lifecycle').then(({ main }) => main());
    }
  }
}
