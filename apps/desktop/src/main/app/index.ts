import { app } from 'electron';

import { startCrashReporter } from '../diagnostics/crash-reporter';
import { initMainLogging, log, logLaunchBanner } from '../diagnostics/log';
import { disableTcpPortRandomizationOnWindows } from './chromium-features';
import { e2eWindowMode } from './e2e-mode';
import { registerAppSchemes } from './protocol';
import { startShellEnvProbe } from '../system/shell-env';
import { isCanaryVersion, isPreviewVersion } from '../release/release-channel';
import { bootActivePrPreview } from '../release/pr-preview-boot';
import { consumePendingStableImport } from '../release/stable-settings-import';
import {
  applyRuntimeEnvironmentOverrides,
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
  void import('../system/uninstall-power-settings')
    .then(({ restorePowerSettingsForUninstall }) => restorePowerSettingsForUninstall())
    .catch(() => app.exit(1));
} else {
  if (!bootActivePrPreview()) {
    applyRuntimeEnvironmentOverrides();
    initMainLogging();
    logRuntimeEnvironmentBootIssue(log);
    logLaunchBanner();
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
    disableTcpPortRandomizationOnWindows(app.commandLine, process.platform);

    if (process.argv.includes('--screenshot-diagnostics')) {
      void import('../screenshot/screenshot-diagnostics').then(({ runScreenshotDiagnostics }) => runScreenshotDiagnostics());
    } else {
      void import('./lifecycle').then(({ main }) => main());
    }
  }
}
