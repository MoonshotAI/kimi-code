export const REMOTE_OPEN_IN_APP_IDS = ['vscode', 'vscode-insiders', 'cursor', 'zed'] as const;

export type RemoteOpenInAppId = (typeof REMOTE_OPEN_IN_APP_IDS)[number];

export interface RemoteOpenInRequest {
  appId: string;
  host: string;
  path: string;
  line?: number;
  isDirectory?: boolean;
}
