export const REMOTE_OPEN_IN_APP_IDS = ['vscode', 'vscode-insiders', 'cursor', 'zed'] as const;

export type RemoteOpenInAppId = (typeof REMOTE_OPEN_IN_APP_IDS)[number];

export interface RemoteOpenInRequest {
  appId: string;
  host: string;
  path: string;
  line?: number;
  isDirectory?: boolean;
}

const WINDOWS_REMOTE_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;

export function isWindowsRemoteDrivePath(path: string | undefined): boolean {
  return path !== undefined && WINDOWS_REMOTE_DRIVE_PATH_RE.test(path);
}

export function isRemoteOpenInPath(path: string | undefined): boolean {
  if (path === undefined || path === '') return false;
  if (path.startsWith('/')) return !path.startsWith('//');
  return WINDOWS_REMOTE_DRIVE_PATH_RE.test(path);
}
