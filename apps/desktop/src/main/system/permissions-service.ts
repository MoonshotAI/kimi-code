import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { desktopCapturer, shell, systemPreferences } from 'electron';
import {
  isComputerUsePermission,
  type SystemPermissionAction,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionsQuery,
  type SystemPermissionsSnapshot,
  type SystemPermissionStatus,
} from '../../shared/system-permissions';
import { log } from '../diagnostics/log';
import {
  probeLocalNetworkPermission,
  triggerLocalNetworkPermissionPrompt,
  type LocalNetworkProbeStatus,
} from './local-network-permission';

export type AppSystemPermissionId = Exclude<SystemPermissionId, 'cuAccessibility' | 'cuScreenRecording'>;

export const MAC_SYSTEM_PERMISSION_SETTINGS_URLS: Record<AppSystemPermissionId, string> = {
  localNetwork: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  folders: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
};

const KIMI_CU_BIN_PATH = '/Applications/KimiCU.app/Contents/MacOS/kimi-cu';
const CU_PROBE_TIMEOUT_MS = 3_000;
const CU_REQUEST_TIMEOUT_MS = 15_000;

interface StatusPresentation {
  status: SystemPermissionStatus;
  action: SystemPermissionAction;
}

export function mapMediaAccessStatus(raw: string): StatusPresentation {
  switch (raw) {
    case 'granted':
      return { status: 'granted', action: 'none' };
    case 'not-determined':
      return { status: 'not-determined', action: 'request' };
    case 'denied':
      return { status: 'denied', action: 'open-settings' };
    case 'restricted':
      return { status: 'restricted', action: 'none' };
    default:
      return { status: 'unknown', action: 'none' };
  }
}

export function mapNotificationPermission(raw: string | undefined): StatusPresentation {
  if (raw === 'granted') return { status: 'granted', action: 'none' };
  if (raw === 'denied') return { status: 'denied', action: 'open-settings' };
  return { status: 'not-determined', action: 'request' };
}

export function mapLocalNetworkProbeStatus(raw: LocalNetworkProbeStatus | null): StatusPresentation {
  switch (raw) {
    case 'granted':
      return { status: 'granted', action: 'none' };
    case 'denied':
      return { status: 'denied', action: 'open-settings' };
    case 'unknown':
      return { status: 'unknown', action: 'open-settings' };
    case 'not-determined':
    case null:
      return { status: 'not-determined', action: 'request' };
  }
}

export function parseKimiCuPermissionStatus(
  output: string,
): { accessibility: boolean; screenRecording: boolean } | undefined {
  const match =
    /(?:permissions|permissionStatus):\s*accessibility=(true|false)\s+screenRecording=(true|false)/.exec(output);
  if (match === null) return undefined;
  return { accessibility: match[1] === 'true', screenRecording: match[2] === 'true' };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function runKimiCu(binPath: string, args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(binPath, [...args], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
      if (error !== null) reject(new Error(error.message, { cause: error }));
      else resolve(stdout);
    });
  });
}

let localNetworkArmed = false;
let localNetworkLast: LocalNetworkProbeStatus | null = null;
let localNetworkInFlight: Promise<LocalNetworkProbeStatus> | null = null;

function runLocalNetworkProbe(): Promise<LocalNetworkProbeStatus> {
  if (localNetworkInFlight !== null) return localNetworkInFlight;
  const pending = probeLocalNetworkPermission()
    .then((status) => {
      localNetworkLast = status;
      return status;
    })
    .finally(() => {
      if (localNetworkInFlight === pending) localNetworkInFlight = null;
    });
  localNetworkInFlight = pending;
  return pending;
}

async function readComputerUseItems(installed: boolean, binPresent: boolean): Promise<SystemPermissionItem[]> {
  if (!installed) return [];
  if (!binPresent) {
    return (['cuAccessibility', 'cuScreenRecording'] as const).map((id) => ({
      id,
      group: 'computerUse',
      status: 'unknown',
      action: 'none',
    }));
  }
  let parsed: { accessibility: boolean; screenRecording: boolean } | undefined;
  try {
    parsed = parseKimiCuPermissionStatus(await runKimiCu(KIMI_CU_BIN_PATH, ['xpc-ping'], CU_PROBE_TIMEOUT_MS));
  } catch (error) {
    log.warn(`[permissions] kimi-cu xpc-ping failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return [
    {
      id: 'cuAccessibility',
      group: 'computerUse',
      status: parsed === undefined ? 'unknown' : parsed.accessibility ? 'granted' : 'denied',
      action: parsed !== undefined && parsed.accessibility ? 'none' : 'request',
    },
    {
      id: 'cuScreenRecording',
      group: 'computerUse',
      status: parsed === undefined ? 'unknown' : parsed.screenRecording ? 'granted' : 'denied',
      action: parsed !== undefined && parsed.screenRecording ? 'none' : 'request',
    },
  ];
}

export async function getSystemPermissions(query: SystemPermissionsQuery = {}): Promise<SystemPermissionsSnapshot> {
  if (process.platform !== 'darwin') {
    return { supported: false, computerUseInstalled: false, items: [] };
  }
  const localNetworkProbe = localNetworkArmed ? await runLocalNetworkProbe() : localNetworkLast;
  const cuBinPresent = await pathExists(KIMI_CU_BIN_PATH);
  const computerUseInstalled = query.computerUseInstalled === true || cuBinPresent;
  const screen = mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('screen'));
  const appItems: SystemPermissionItem[] = [
    { id: 'localNetwork', group: 'app', ...mapLocalNetworkProbeStatus(localNetworkProbe) },
    {
      id: 'screenRecording',
      group: 'app',
      ...screen,
      ...(screen.status !== 'granted' ? { requiresRestart: true } : {}),
    },
    { id: 'microphone', group: 'app', ...mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('microphone')) },
    { id: 'camera', group: 'app', ...mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('camera')) },
    { id: 'notifications', group: 'app', ...mapNotificationPermission(query.notificationPermission) },
    { id: 'folders', group: 'app', status: 'on-demand', action: 'open-settings' },
  ];
  const cuItems = await readComputerUseItems(computerUseInstalled, cuBinPresent);
  return { supported: true, computerUseInstalled, items: [...appItems, ...cuItems] };
}

async function requestKimiCuPermissions(): Promise<void> {
  try {
    await runKimiCu(KIMI_CU_BIN_PATH, ['request-permissions', '--ax', '--screen'], CU_REQUEST_TIMEOUT_MS);
  } catch (error) {
    log.warn(`[permissions] kimi-cu request-permissions failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

export async function openSystemPermissionSettings(id: SystemPermissionId): Promise<void> {
  if (process.platform !== 'darwin') return;
  if (isComputerUsePermission(id)) {
    await requestKimiCuPermissions();
    return;
  }
  if (id === 'localNetwork') localNetworkArmed = true;
  await shell.openExternal(MAC_SYSTEM_PERMISSION_SETTINGS_URLS[id]);
}

export async function requestSystemPermission(
  id: SystemPermissionId,
  query: SystemPermissionsQuery = {},
): Promise<SystemPermissionsSnapshot> {
  if (process.platform !== 'darwin') {
    return { supported: false, computerUseInstalled: false, items: [] };
  }
  if (isComputerUsePermission(id)) {
    await requestKimiCuPermissions();
    return getSystemPermissions(query);
  }
  switch (id) {
    case 'localNetwork':
      localNetworkArmed = true;
      await triggerLocalNetworkPermissionPrompt();
      break;
    case 'screenRecording': {
      const accessStatus = systemPreferences.getMediaAccessStatus('screen');
      if (accessStatus === 'not-determined') {
        await desktopCapturer
          .getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } })
          .catch(() => []);
      } else if (accessStatus === 'denied') {
        await openSystemPermissionSettings('screenRecording');
      }
      break;
    }
    case 'microphone':
    case 'camera': {
      const accessStatus = systemPreferences.getMediaAccessStatus(id);
      if (accessStatus === 'not-determined') {
        await systemPreferences.askForMediaAccess(id).catch(() => false);
      } else if (accessStatus === 'denied') {
        await openSystemPermissionSettings(id);
      }
      break;
    }
    case 'notifications':
      if (query.notificationPermission === 'denied') await openSystemPermissionSettings('notifications');
      break;
    case 'folders':
      await openSystemPermissionSettings('folders');
      break;
  }
  return getSystemPermissions(query);
}
