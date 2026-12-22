import type { ManagedUserInfoResult } from '@moonshot-ai/kimi-code-account';

import type { ResourceConfigAudience } from '../common/audience';
import type { ResourceConfigDefinition, ResourceConfigItem } from '../common/definition';
import { meetsResourceConfigRules, shouldDisplayResourceConfigItem } from '../common/rules';
import { audienceFromUserInfo } from './audience';
import {
  readResourceConfigShownState,
  resourceConfigShownStateFile,
  writeResourceConfigShownState,
} from './shown-state';

export interface SelectResourceConfigItemOptions {
  clientVersion: string;
  cacheDir: string;
  fetchConfig: (name: string) => Promise<unknown>;
  getUserInfo: () => Promise<ManagedUserInfoResult | null>;
  now?: Date;
  random?: () => number;
  system?: string;
}

export interface MarkResourceConfigItemShownOptions {
  cacheDir: string;
  now?: Date;
}

const UNKNOWN_AUDIENCE: ResourceConfigAudience = { login: 'unknown' };

export function currentResourceConfigSystem(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'mac';
  if (platform === 'win32') return 'win';
  return platform;
}

export async function selectResourceConfigItem<T>(
  definition: ResourceConfigDefinition<T>,
  options: SelectResourceConfigItemOptions,
): Promise<ResourceConfigItem<T> | null> {
  const [config, audience, shown] = await Promise.all([
    options.fetchConfig(definition.name).catch(() => undefined),
    options.getUserInfo().then(audienceFromUserInfo, () => UNKNOWN_AUDIENCE),
    readResourceConfigShownState(resourceConfigShownStateFile(definition, options.cacheDir)),
  ]);
  if (config === undefined || config === null) return null;
  const now = options.now ?? new Date();
  const context = {
    clientVersion: options.clientVersion,
    system: options.system ?? currentResourceConfigSystem(),
    audience,
    now,
  };
  const candidates: ResourceConfigItem<T>[] = [];
  for (const raw of definition.items(config)) {
    const item = definition.parse(raw);
    if (item === null) continue;
    if (!meetsResourceConfigRules(item.rules, context)) continue;
    if (!shouldDisplayResourceConfigItem(item.id, item.rules, shown, now)) continue;
    candidates.push(item);
  }
  if (candidates.length === 0) return null;
  if (definition.select === 'first') return candidates[0]!;
  const random = options.random ?? Math.random;
  return candidates[Math.floor(random() * candidates.length)]!;
}

export async function markResourceConfigItemShown(
  definition: Pick<ResourceConfigDefinition<unknown>, 'name' | 'client'>,
  id: string,
  options: MarkResourceConfigItemShownOptions,
): Promise<void> {
  const file = resourceConfigShownStateFile(definition, options.cacheDir);
  const state = await readResourceConfigShownState(file);
  await writeResourceConfigShownState(file, {
    version: 1,
    shown: { ...state.shown, [id]: { lastShownAt: (options.now ?? new Date()).toISOString() } },
  });
}
