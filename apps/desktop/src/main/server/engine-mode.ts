export type EngineProcessMode = 'inline' | 'utility';

export const ENGINE_PROCESS_ENV = 'KIMI_DESKTOP_ENGINE_PROCESS';

export const ENGINE_SERVICE_NAME = 'kimi-engine';

export function resolveEngineProcessMode(env: NodeJS.ProcessEnv = process.env): EngineProcessMode {
  const value = env[ENGINE_PROCESS_ENV]?.trim().toLowerCase();
  return value === 'utility' ? 'utility' : 'inline';
}
