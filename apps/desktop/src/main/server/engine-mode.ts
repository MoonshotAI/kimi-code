import { app } from 'electron';

import { releaseChannelName, type ReleaseChannelName } from '../release/release-channel';

export type EngineProcessMode = 'inline' | 'utility';

export const ENGINE_PROCESS_ENV = 'KIMI_DESKTOP_ENGINE_PROCESS';

export const ENGINE_SERVICE_NAME = 'kimi-engine';

export function resolveEngineProcessMode(
  env: NodeJS.ProcessEnv = process.env,
  channel: ReleaseChannelName = releaseChannelName(app.getVersion(), app.isPackaged),
): EngineProcessMode {
  const value = env[ENGINE_PROCESS_ENV]?.trim().toLowerCase();
  if (value === 'utility' || value === 'inline') return value;
  return channel === 'stable' ? 'inline' : 'utility';
}
