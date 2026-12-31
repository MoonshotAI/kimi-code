import type { PluginSummary } from '@moonshot-ai/kimi-code-sdk';

import { t, type LocalizedText } from '#/tui/i18n';

type PluginSourceSummary = Partial<PluginSummary> &
  Pick<PluginSummary, 'source' | 'originalSource' | 'github'>;

export type PluginTrustLabel = 'official' | 'curated' | 'third-party' | 'managed';

export const PLUGIN_TRUST_NAMES: Readonly<Record<PluginTrustLabel, LocalizedText>> = {
  official: { en: 'official', zh: '官方' },
  curated: { en: 'curated', zh: '精选' },
  'third-party': { en: 'third-party', zh: '第三方' },
  managed: { en: 'managed', zh: '由组织管理' },
};

const CODE_CDN_HOSTS = new Set(['code.kimi.com', 'code.kimi.ai']);
const CONTENT_CDN_HOSTS = new Set(['cdn.kimi.com', 'cdn.kimi.ai']);

export function pluginSourceKindName(source: PluginSummary['source']): string {
  switch (source) {
    case 'local-path':
      return t({ en: 'local-path', zh: '本地路径' });
    case 'zip-url':
      return t({ en: 'zip-url', zh: 'ZIP 链接' });
    case 'github':
    case 'git':
      return source;
  }
}

export function describePluginSource(plugin: PluginSourceSummary): {
  readonly name: string;
  readonly viaHost: boolean;
} {
  if (plugin.managed === true) {
    return { name: t({ en: 'organization-managed', zh: '组织提供' }), viaHost: false };
  }
  if (plugin.source === 'github' && plugin.github !== undefined) {
    const { owner, repo, ref } = plugin.github;
    return { name: `github ${owner}/${repo}@${ref.value}`, viaHost: false };
  }
  if (plugin.source === 'git' && plugin.originalSource !== undefined) {
    return { name: `git ${formatGitRepoLabel(plugin.originalSource)}`, viaHost: false };
  }
  if (plugin.source === 'zip-url' && plugin.originalSource !== undefined) {
    const host = hostFromUrl(plugin.originalSource);
    if (host !== undefined) return { name: host, viaHost: true };
  }
  return { name: pluginSourceKindName(plugin.source), viaHost: false };
}

export function formatPluginSourceLabel(plugin: PluginSourceSummary): string {
  const { name, viaHost } = describePluginSource(plugin);
  return viaHost ? t({ en: `via ${name}`, zh: `来自 ${name}` }) : name;
}

export function pluginTrustLabel(plugin: PluginSourceSummary): PluginTrustLabel {
  if (plugin.managed === true) return 'managed';
  if (plugin.source !== 'zip-url' || plugin.originalSource === undefined) {
    return 'third-party';
  }
  try {
    const url = new URL(plugin.originalSource);
    if (isOfficialPluginUrl(url)) {
      return 'official';
    }
    if (
      url.protocol === 'https:' &&
      CODE_CDN_HOSTS.has(url.hostname) &&
      url.pathname.startsWith('/kimi-code/plugins/curated/')
    ) {
      return 'curated';
    }
    return 'third-party';
  } catch {
    return 'third-party';
  }
}

export function isOfficialPluginSource(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed.startsWith('https://')) return false;
  try {
    return isOfficialPluginUrl(new URL(trimmed));
  } catch {
    return false;
  }
}

export function isOfficialPluginInstall(plugin: PluginSourceSummary): boolean {
  return (
    plugin.source === 'zip-url' &&
    plugin.originalSource !== undefined &&
    isOfficialPluginSource(plugin.originalSource)
  );
}

function isOfficialPluginUrl(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  return (
    (CODE_CDN_HOSTS.has(url.hostname) &&
      url.pathname.startsWith('/kimi-code/plugins/official/')) ||
    (CONTENT_CDN_HOSTS.has(url.hostname) &&
      (url.pathname.startsWith('/kimi-computer-use/') ||
        url.pathname.startsWith('/kimi-computer-use-windows/')))
  );
}

function hostFromUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.port.length > 0) return `${url.hostname}:${url.port}`;
    return url.hostname;
  } catch {
    return undefined;
  }
}

function formatGitRepoLabel(rawSource: string): string {
  const withoutHash = rawSource.split('#')[0] ?? rawSource;
  const scpMatch = /^(?:[A-Za-z0-9._-]+)@([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):(.+)$/.exec(
    withoutHash,
  );
  if (scpMatch !== null) {
    return `${scpMatch[1]!}/${scpMatch[2]!.replace(/\.git$/i, '')}`;
  }
  try {
    const url = new URL(withoutHash);
    const host = url.port.length > 0 ? `${url.hostname}:${url.port}` : url.hostname;
    const cleanPath = url.pathname
      .replace(/\/-\/tree\/.+$/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '');
    return cleanPath.length > 0 ? `${host}/${cleanPath}` : host;
  } catch {
    return withoutHash.replace(/\.git$/i, '');
  }
}
