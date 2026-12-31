import type { OpenInService } from '../client/contracts';
import { resolveOpenInTarget, useDefaultOpenInTarget } from '../features';
import {
  canOpenInNative,
  listNativeOpenInApps,
  listRemoteOpenInApps,
  openInAppIcon,
  openInNativeApp,
  openRemoteInNativeApp,
} from './nativeOpenIn';

const OPEN_IN_FILE_EXCLUDED_IDS: ReadonlySet<string> = new Set([
  'terminal',
  'iterm',
  'ghostty',
  'warp',
  'kitty',
  'windows-terminal',
  'git-bash',
]);

export interface WorkspaceOpenInOptions {
  isLocalWorkspace: () => boolean;
  remoteSshHost: () => string | undefined;
  activeRoot: () => string;
  onRemoteOpenFailed: (error: string | undefined) => void;
}

export function createWorkspaceOpenIn(options: WorkspaceOpenInOptions): {
  openInService: OpenInService | undefined;
  openWorkspaceInDefaultApp: () => Promise<void>;
} {
  if (!canOpenInNative()) {
    return {
      openInService: undefined,
      openWorkspaceInDefaultApp: async () => {},
    };
  }
  const openInService: OpenInService = {
    catalog: async (kind, filePath) => {
      if (!options.isLocalWorkspace()) {
        return options.remoteSshHost() === undefined
          ? []
          : listRemoteOpenInApps(kind === 'file' ? filePath : undefined);
      }
      if (!canOpenInNative()) return [];
      const apps = await listNativeOpenInApps(kind === 'file' ? filePath : undefined);
      return kind === 'file' ? apps.filter((app) => !OPEN_IN_FILE_EXCLUDED_IDS.has(app.id)) : apps;
    },
    open: async (appId, target) => {
      if (options.isLocalWorkspace()) return openInNativeApp(appId, target.path);
      const host = options.remoteSshHost();
      if (host === undefined) return false;
      const result = await openRemoteInNativeApp({
        appId,
        path: target.path,
        host,
        ...(target.line !== undefined ? { line: target.line } : {}),
        ...(target.isDirectory === true ? { isDirectory: true } : {}),
      });
      if (!result.ok) options.onRemoteOpenFailed(result.error);
      return result.ok;
    },
    icon: (appId) => openInAppIcon(appId),
  };

  async function openWorkspaceInDefaultApp(): Promise<void> {
    const root = options.activeRoot();
    if (!root) return;
    if (!options.isLocalWorkspace() && (options.remoteSshHost() === undefined || !root.startsWith('/'))) return;
    const apps = await openInService.catalog('dir');
    const target = resolveOpenInTarget(
      apps.map((app) => app.id),
      useDefaultOpenInTarget().value,
    );
    if (target === null) return;
    await openInService.open(target, { path: root, isDirectory: true });
  }

  return { openInService, openWorkspaceInDefaultApp };
}
