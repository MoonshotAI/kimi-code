import { app, ipcMain } from 'electron';
import type { WebContents } from 'electron';
import {
  getUpdateAutoDownload,
  getUpdateStatus,
  requestUpdateCheck,
  requestUpdateDownload,
  requestUpdateInstall,
  setUpdateAutoDownload,
} from '../../release/updater';
import { getCanaryInfo } from '../../release/canary';
import { isPrPreviewChannelEnabled } from '../../release/release-channel';
import {
  cancelPrPreviewDownload,
  checkPrPreviewUpdate,
  dismissPrPreviewRollbackNotice,
  exitPrPreview,
  getPrPreviewState,
  openPrPreviewWindow,
  startPrPreview,
  startPrPreviewUpdateMonitor,
  stopPrPreviewUpdateMonitor,
} from '../../release/pr-preview';
import { getPrPreviewRuntimeContext } from '../../release/pr-preview-runtime';
import { shouldBlockRelaunch } from '../../app/quit-confirm';
import { getMainWindow, sendToRenderer } from '../../window/window-registry';
import { getRemoteControlRestoreState, setRemoteControlPreviousEnabled, setRemoteControlRestoreEnabled } from '../../app/ui-state';
import { stableSettingsPrecheck, stableUserDataDir, writeImportMarker } from '../../release/stable-settings-import';
import { log } from '../../diagnostics/log';
import { scheduleDesktopRelaunch } from '../../app/relaunch';
import {
  areRuntimeEnvironmentOverridesEqual,
  getRuntimeEnvironmentState,
  parseRuntimeEnvironmentInput,
  resolveRuntimeEnvironmentOverrides,
  runtimeEnvironmentCustomizationEnabled,
  RuntimeEnvironmentValidationError,
  writeRuntimeEnvironment,
} from '../../app/runtime-environment';
import type { RuntimeEnvironmentSaveResult } from '../../../shared/runtime-environment';
import { IPC } from '../ipc-channels';
import { isMainRendererSender } from '../sender';

export function registerReleaseIpc(): void {
  const exitActivePrPreview = (): ReturnType<typeof exitPrPreview> =>
    exitPrPreview({
      shouldBlockRelaunch: () => shouldBlockRelaunch(getMainWindow()),
    });
  const previewRuntime = getPrPreviewRuntimeContext();
  if (previewRuntime !== null) {
    previewRuntime.requestExit = exitActivePrPreview;
    startPrPreviewUpdateMonitor({
      onStateChanged: (state) => sendToRenderer(IPC.prPreviewState, state),
    });
  } else {
    stopPrPreviewUpdateMonitor();
  }

  ipcMain.handle(IPC.updateGetStatus, () => getUpdateStatus());
  ipcMain.handle(IPC.updateCheck, () => requestUpdateCheck());
  ipcMain.handle(IPC.updateDownload, () => requestUpdateDownload());
  ipcMain.handle(IPC.updateInstall, () => requestUpdateInstall());
  ipcMain.handle(IPC.updateGetAutoDownload, () => getUpdateAutoDownload());
  ipcMain.handle(IPC.updateSetAutoDownload, (_event, enabled: unknown) => {
    if (typeof enabled === 'boolean') {
      setUpdateAutoDownload(enabled);
    }
  });
  ipcMain.handle(IPC.remoteControlRestoreStateGet, () => getRemoteControlRestoreState());
  ipcMain.handle(IPC.remoteControlRestoreStateSet, (_event, patch: unknown) => {
    if (typeof patch !== 'object' || patch === null) return;
    const value = patch as { restoreEnabled?: unknown; previousEnabled?: unknown };
    if (typeof value.restoreEnabled === 'boolean') setRemoteControlRestoreEnabled(value.restoreEnabled);
    if (typeof value.previousEnabled === 'boolean') setRemoteControlPreviousEnabled(value.previousEnabled);
  });

  const runtimeEnvironmentAllowed = (event: { sender: WebContents }): boolean =>
    runtimeEnvironmentCustomizationEnabled(app.getVersion(), app.isPackaged) && isMainRendererSender(event.sender);

  ipcMain.handle(IPC.runtimeEnvironmentGetState, (event) => {
    if (!isMainRendererSender(event.sender)) {
      return {
        available: false,
        enabled: false,
        overrides: {},
        appliedEnabled: false,
        appliedOverrides: {},
      };
    }
    return getRuntimeEnvironmentState();
  });

  ipcMain.handle(IPC.runtimeEnvironmentSave, async (event, payload: unknown): Promise<RuntimeEnvironmentSaveResult> => {
    if (!runtimeEnvironmentAllowed(event)) return { status: 'unavailable' };
    if (typeof payload !== 'object' || payload === null) {
      return { status: 'invalid', code: 'invalid-shape', message: 'Expected save payload' };
    }
    const candidate = payload as { enabled?: unknown; rawJson?: unknown };
    if (typeof candidate.enabled !== 'boolean' || typeof candidate.rawJson !== 'string') {
      return { status: 'invalid', code: 'invalid-shape', message: 'Expected enabled boolean and rawJson string' };
    }
    try {
      const parsed = parseRuntimeEnvironmentInput(candidate.enabled, candidate.rawJson);
      const currentState = getRuntimeEnvironmentState();
      const nextResolved = parsed.enabled ? resolveRuntimeEnvironmentOverrides(parsed.overrides) : {};
      const needsRelaunch =
        parsed.enabled !== currentState.appliedEnabled ||
        !areRuntimeEnvironmentOverridesEqual(nextResolved, currentState.appliedOverrides);
      if (needsRelaunch && (await shouldBlockRelaunch(getMainWindow()))) {
        return { status: 'cancelled' };
      }
      writeRuntimeEnvironment(parsed);
      const nextState = getRuntimeEnvironmentState();
      if (!needsRelaunch) {
        return { status: 'saved', state: nextState };
      }
      scheduleDesktopRelaunch();
      return { status: 'relaunching', state: nextState };
    } catch (error) {
      if (error instanceof RuntimeEnvironmentValidationError) {
        return {
          status: 'invalid',
          code: error.code,
          message: error.message,
          ...(error.field !== undefined ? { field: error.field } : {}),
        };
      }
      log.error('[kimi-desktop] failed to save runtime environment', error);
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(IPC.canaryGetInfo, () => getCanaryInfo());
  const prPreviewAllowed = (event: { sender: WebContents }): boolean =>
    isPrPreviewChannelEnabled(app.getVersion(), app.isPackaged) && isMainRendererSender(event.sender);
  ipcMain.handle(IPC.prPreviewGetState, (event) => {
    if (!isMainRendererSender(event.sender)) {
      return {
        available: false,
        hostVersion: app.getVersion(),
        active: null,
        lastRollback: null,
        update: null,
      };
    }
    return getPrPreviewState();
  });
  ipcMain.handle(IPC.prPreviewCheckUpdate, (event) => {
    if (!prPreviewAllowed(event)) {
      return {
        available: false,
        hostVersion: app.getVersion(),
        active: null,
        lastRollback: null,
        update: null,
      };
    }
    return checkPrPreviewUpdate({
      onStateChanged: (state) => sendToRenderer(IPC.prPreviewState, state),
    });
  });
  ipcMain.handle(IPC.prPreviewStart, (event, input: unknown) => {
    if (!prPreviewAllowed(event)) return { status: 'unavailable' as const };
    if (typeof input !== 'string') {
      return {
        status: 'error' as const,
        code: 'invalid-pr' as const,
        message: 'Invalid pull request input',
      };
    }
    return startPrPreview(input, {
      onProgress: (progress) => sendToRenderer(IPC.prPreviewProgress, progress),
      onStateChanged: (state) => sendToRenderer(IPC.prPreviewState, state),
      shouldBlockRelaunch: () => shouldBlockRelaunch(getMainWindow()),
    });
  });
  ipcMain.handle(IPC.prPreviewOpenWindow, (event, input: unknown) => {
    if (!prPreviewAllowed(event)) return { status: 'unavailable' as const };
    if (typeof input !== 'string') {
      return {
        status: 'error' as const,
        code: 'invalid-pr' as const,
        message: 'Invalid pull request input',
      };
    }
    return openPrPreviewWindow(input, {
      onProgress: (progress) => sendToRenderer(IPC.prPreviewProgress, progress),
    });
  });
  ipcMain.handle(IPC.prPreviewCancel, (event) => {
    if (!prPreviewAllowed(event)) return;
    cancelPrPreviewDownload();
  });
  ipcMain.handle(IPC.prPreviewExit, (event) => {
    if (!prPreviewAllowed(event)) return { status: 'unavailable' as const };
    return exitActivePrPreview();
  });
  ipcMain.handle(IPC.prPreviewDismissRollback, (event) => {
    if (!prPreviewAllowed(event)) return;
    dismissPrPreviewRollbackNotice();
  });
  ipcMain.handle(IPC.canaryImportStableSettings, async () => {
    const precheck = stableSettingsPrecheck(app.getVersion(), process.platform, app.getPath('appData'));
    if (precheck !== 'ok') return { status: precheck };
    if (await shouldBlockRelaunch(getMainWindow())) {
      return { status: 'cancelled' };
    }
    try {
      writeImportMarker(app.getPath('userData'), stableUserDataDir(app.getPath('appData')));
    } catch (error) {
      return { status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
    scheduleDesktopRelaunch();
    return { status: 'relaunching' };
  });
}
