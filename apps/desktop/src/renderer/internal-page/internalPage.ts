import { serializeMention } from '@moonshot-ai/app-composer/model';
import { MANAGED_KIMI_CODE_PROVIDER_ID, type AppModel } from '@moonshot-ai/app-core/api';

export type InternalSettingsTab = 'account' | 'general' | 'providers' | 'shortcuts' | 'lab';
export type InternalPluginsView = 'marketplace' | 'installed';

export interface NewSessionOptions {
  prompt?: string;
  modelId?: string;
  skillId?: string;
}

export type InternalPage =
  | { kind: 'login' }
  | { kind: 'settings'; tab: InternalSettingsTab }
  | { kind: 'plugins'; view: InternalPluginsView }
  | { kind: 'plugin-detail'; pluginId: string }
  | ({ kind: 'new-session' } & NewSessionOptions);

const SETTINGS_TABS: ReadonlySet<string> = new Set<InternalSettingsTab>([
  'account',
  'general',
  'providers',
  'shortcuts',
  'lab',
]);

function isSettingsTab(value: string | undefined): value is InternalSettingsTab {
  return value !== undefined && SETTINGS_TABS.has(value);
}

function param(params: URLSearchParams, key: string): string | undefined {
  const value = params.get(key);
  return value === null || value.trim() === '' ? undefined : value;
}

export function parseInternalPage(link: string): InternalPage | null {
  const trimmed = link.trim();
  const queryAt = trimmed.indexOf('?');
  const path = (queryAt === -1 ? trimmed : trimmed.slice(0, queryAt)).replace(/^\/+|\/+$/g, '');
  const params = new URLSearchParams(queryAt === -1 ? '' : trimmed.slice(queryAt + 1));
  const segments = path.split('/');
  if (segments.length !== 2) return null;
  const [section, page] = segments;
  if (section === 'auth') return page === 'login' ? { kind: 'login' } : null;
  if (section === 'settings') return isSettingsTab(page) ? { kind: 'settings', tab: page } : null;
  if (section === 'plugins') {
    if (page === 'marketplace' || page === 'installed') return { kind: 'plugins', view: page };
    const pluginId = page === 'detail' ? param(params, 'id') : undefined;
    return pluginId === undefined ? null : { kind: 'plugin-detail', pluginId };
  }
  if (section === 'sessions' && page === 'new') {
    const prompt = param(params, 'prompt');
    const modelId = param(params, 'model_id');
    const skillId = param(params, 'skill_id');
    return {
      kind: 'new-session',
      ...(prompt !== undefined ? { prompt } : {}),
      ...(modelId !== undefined ? { modelId } : {}),
      ...(skillId !== undefined ? { skillId } : {}),
    };
  }
  return null;
}

export function resolveInternalPageModelId(models: readonly AppModel[], wanted: string): string | undefined {
  const exact = models.find((model) => model.id === wanted);
  if (exact !== undefined) return exact.id;
  const managed = models.find(
    (model) => model.provider === MANAGED_KIMI_CODE_PROVIDER_ID && (model.model === wanted || model.id.endsWith(`/${wanted}`)),
  );
  return (managed ?? models.find((model) => model.model === wanted))?.id;
}

export function newSessionComposerText(options: {
  prompt?: string;
  skill?: { name: string; path: string };
}): string {
  const pill = options.skill === undefined ? '' : `${serializeMention({ kind: 'skill', ...options.skill })} `;
  return `${pill}${options.prompt ?? ''}`;
}
