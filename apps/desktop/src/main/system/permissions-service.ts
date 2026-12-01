import { desktopCapturer, shell, systemPreferences } from 'electron';
import type {
  SystemPermissionAction,
  SystemPermissionId,
  SystemPermissionsQuery,
  SystemPermissionsSnapshot,
  SystemPermissionStatus,
} from '../../shared/system-permissions';
import {
  probeLocalNetworkPermission,
  triggerLocalNetworkPermissionPrompt,
  type LocalNetworkProbeStatus,
} from './local-network-permission';

export const MAC_SYSTEM_PERMISSION_SETTINGS_URLS: Record<SystemPermissionId, string> = {
  localNetwork: 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork',
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  camera: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
  notifications: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  folders: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
};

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

export async function getSystemPermissions(query: SystemPermissionsQuery = {}): Promise<SystemPermissionsSnapshot> {
  if (process.platform !== 'darwin') {
    return { supported: false, items: [] };
  }
  const localNetworkProbe = localNetworkArmed ? await runLocalNetworkProbe() : localNetworkLast;
  const screen = mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('screen'));
  return {
    supported: true,
    items: [
      { id: 'localNetwork', ...mapLocalNetworkProbeStatus(localNetworkProbe) },
      {
        id: 'screenRecording',
        ...screen,
        ...(screen.status !== 'granted' ? { requiresRestart: true } : {}),
      },
      { id: 'microphone', ...mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('microphone')) },
      { id: 'camera', ...mapMediaAccessStatus(systemPreferences.getMediaAccessStatus('camera')) },
      { id: 'notifications', ...mapNotificationPermission(query.notificationPermission) },
      { id: 'folders', status: 'on-demand', action: 'open-settings' },
    ],
  };
}

export async function openSystemPermissionSettings(id: SystemPermissionId): Promise<void> {
  if (process.platform !== 'darwin') return;
  if (id === 'localNetwork') localNetworkArmed = true;
  await shell.openExternal(MAC_SYSTEM_PERMISSION_SETTINGS_URLS[id]);
}

export async function requestSystemPermission(
  id: SystemPermissionId,
  query: SystemPermissionsQuery = {},
): Promise<SystemPermissionsSnapshot> {
  if (process.platform !== 'darwin') {
    return { supported: false, items: [] };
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
