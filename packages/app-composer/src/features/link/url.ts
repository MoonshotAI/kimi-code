import { escapeLinkText } from '../../model/linkCodec';

export type LinkKind = 'github' | 'web';

export interface LinkAttrs {
  href: string;
  label: string;
  kind: LinkKind;
  customLabel?: boolean;
}

export interface GitHubReference {
  type: 'pull' | 'issue';
  number: string;
}

export function parseHttpUrl(raw: string): URL | null {
  if (raw === '' || /\s/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url;
}

export function parseSingleHttpUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  return trimmed === '' ? null : parseHttpUrl(trimmed);
}

export function parseGitHubReference(url: URL): GitHubReference | null {
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
  const match = /^\/[^/]+\/[^/]+\/(pull|issues)\/(\d+)(?:\/|$)/.exec(url.pathname);
  if (match === null) return null;
  return { type: match[1] === 'pull' ? 'pull' : 'issue', number: match[2]! };
}

export function linkKindForUrl(url: URL): LinkKind {
  return url.hostname === 'github.com' || url.hostname === 'www.github.com' ? 'github' : 'web';
}

export function fallbackLinkLabel(url: URL): string {
  const gh = parseGitHubReference(url);
  if (gh !== null) return `#${gh.number}`;
  return url.hostname.replace(/^www\./, '');
}

export function createLinkAttrs(href: string, label?: string): LinkAttrs | null {
  const url = parseHttpUrl(href);
  if (url === null) return null;
  const custom = label !== undefined && label.trim() !== '';
  return {
    href,
    label: custom ? label.trim() : fallbackLinkLabel(url),
    kind: linkKindForUrl(url),
    customLabel: custom ? true : undefined,
  };
}

export function unescapeHttpLinkDest(rawDest: string, angle: boolean): string | null {
  const dest = angle ? rawDest.replace(/\\([\\<>])/g, '$1') : rawDest.replace(/\\([\\()])/g, '$1');
  return parseHttpUrl(dest) === null ? null : dest;
}

function escapeHttpLinkDest(href: string): string {
  if (/\s/.test(href)) return `<${href.replace(/([\\<>])/g, '\\$1')}>`;
  return href.replace(/([\\()])/g, '\\$1');
}

export function serializeLink(attrs: LinkAttrs): string {
  return `[${escapeLinkText(attrs.label)}](${escapeHttpLinkDest(attrs.href)})`;
}

export function cleanGitHubPageTitle(raw: string): string {
  let out = raw.replace(/\s*·\s*GitHub\s*$/, '').trim();
  out = out.replace(/\s+by\s+[^\s·]+\s*·\s*(?:Pull Request|Issue)\s+#\d+\s*·\s*[^·]+$/i, '');
  out = out.replace(/\s*·\s*(?:Pull Request|Issue)\s+#\d+\s*·\s*[^·]+$/i, '');
  return out.trim();
}

export function formatResolvedLinkLabel(href: string, rawTitle: string | null | undefined): string | null {
  const title = rawTitle?.replace(/\s+/g, ' ').trim() ?? '';
  if (title === '') return null;
  const url = parseHttpUrl(href);
  if (url === null) return null;
  const gh = parseGitHubReference(url);
  if (gh === null) return title;
  const cleaned = cleanGitHubPageTitle(title);
  if (cleaned === '' || cleaned === `#${gh.number}`) return null;
  return `#${gh.number} ${cleaned}`;
}
