import type { FsBrowseResult } from '@moonshot-ai/app-core/api';
import { logWarn, resolveLocalPath } from '@moonshot-ai/app-core/lib';
import { getDeviceApi } from '../client/api';

export function useDeviceFs() {
  async function browseFs(path: string | undefined, signal?: AbortSignal, deviceId?: string): Promise<FsBrowseResult> {
    if (deviceId !== undefined) return getDeviceApi(deviceId).browseFs(path, signal);
    return getDeviceApi(undefined).browseFs(path, signal).catch(() => ({ path: '', parent: null, entries: [] }));
  }

  async function searchFs(root: string, query: string, signal: AbortSignal, deviceId?: string): Promise<{ path: string; label: string }[]> {
    const result = await getDeviceApi(deviceId).suggestFilesAtRoots([root], { query, limit: 150, showHidden: true }, { signal });
    return result.items
      .filter((item) => item.kind === 'directory')
      .map((item) => ({ path: resolveLocalPath(root, item.path), label: item.path }));
  }

  async function getFsHome(deviceId?: string): Promise<{ home: string; recentRoots: string[] }> {
    try {
      return await getDeviceApi(deviceId).getFsHome();
    } catch {
      return { home: '', recentRoots: [] };
    }
  }

  async function mkdirFs(path: string, deviceId?: string): Promise<{ path: string }> {
    return getDeviceApi(deviceId).mkdirFs(path);
  }

  async function fetchWorkspaceProjectConfigDirs(root: string, deviceId?: string): Promise<string[] | undefined> {
    try {
      return await getDeviceApi(deviceId).getWorkspaceProjectConfigDirs(root);
    } catch (err) {
      logWarn('[kimi-code] getWorkspaceProjectConfigDirs failed for', root, err);
      return undefined;
    }
  }

  return {
    browseFs,
    searchFs,
    getFsHome,
    mkdirFs,
    fetchWorkspaceProjectConfigDirs,
  };
}
