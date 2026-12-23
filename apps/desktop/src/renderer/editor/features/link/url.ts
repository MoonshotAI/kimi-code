import { escapeLinkText } from '../../model/linkCodec';

export const LINK_SITE_KINDS = [
  'kimi',
  'github',
  'gitlab',
  'jira',
  'notion',
  'figma',
  'stackoverflow',
  'huggingface',
  'npm',
  'docker',
  'vercel',
  'x',
  'youtube',
  'reddit',
  'medium',
  'zhihu',
  'bilibili',
  'weibo',
  'google',
  'slack',
  'discord',
] as const;

export type LinkSiteKind = typeof LINK_SITE_KINDS[number];
export type LinkKind = LinkSiteKind | 'web';

export function isLinkKind(value: unknown): value is LinkKind {
  return value === 'web' || LINK_SITE_KINDS.includes(value as LinkSiteKind);
}

const SITE_HOSTS: ReadonlyArray<readonly [LinkSiteKind, readonly string[]]> = [
  ['kimi', ['kimi.com', 'kimi.ai', 'moonshot.cn', 'moonshot.ai']],
  ['github', ['github.com', 'githubusercontent.com', 'github.dev']],
  ['gitlab', ['gitlab.com']],
  ['jira', ['atlassian.net', 'jira.com']],
  ['notion', ['notion.so', 'notion.site']],
  ['figma', ['figma.com']],
  ['stackoverflow', ['stackoverflow.com']],
  ['huggingface', ['huggingface.co', 'hf.co']],
  ['npm', ['npmjs.com']],
  ['docker', ['docker.com', 'docker.io']],
  ['vercel', ['vercel.com', 'vercel.app']],
  ['x', ['x.com', 'twitter.com', 't.co']],
  ['youtube', ['youtube.com', 'youtu.be']],
  ['reddit', ['reddit.com', 'redd.it']],
  ['medium', ['medium.com']],
  ['zhihu', ['zhihu.com']],
  ['bilibili', ['bilibili.com', 'b23.tv']],
  ['weibo', ['weibo.com', 'weibo.cn', 't.cn']],
  ['slack', ['slack.com']],
  ['discord', ['discord.com', 'discord.gg']],
];

const GOOGLE_HOST_PATTERN = /(?:^|\.)google\.[a-z.]+$/;

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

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

export const MAX_LINK_HREF_LENGTH = 8192;
export const MAX_LINK_LABEL_LENGTH = 512;

export function boundLinkLabel(label: string): string {
  if (label.length <= MAX_LINK_LABEL_LENGTH) return label;
  const budget = MAX_LINK_LABEL_LENGTH - 1;
  const code = label.charCodeAt(budget - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? budget - 1 : budget;
  return `${label.slice(0, end)}…`;
}

export function parseHttpUrl(raw: string): URL | null {
  if (raw === '' || raw.length > MAX_LINK_HREF_LENGTH || /\s/.test(raw)) return null;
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
  const host = url.hostname.toLowerCase();
  for (const [kind, domains] of SITE_HOSTS) {
    if (domains.some((domain) => hostMatches(host, domain))) return kind;
  }
  return GOOGLE_HOST_PATTERN.test(host) ? 'google' : 'web';
}

export function fallbackLinkLabel(href: string, url: URL): string {
  const gh = parseGitHubReference(url);
  return gh === null ? href : `#${gh.number}`;
}

export function createLinkAttrs(href: string, label?: string): LinkAttrs | null {
  const url = parseHttpUrl(href);
  if (url === null) return null;
  const custom = label !== undefined && label.trim() !== '';
  return {
    href,
    label: boundLinkLabel(custom ? label.trim() : fallbackLinkLabel(href, url)),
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
  if (gh === null) return boundLinkLabel(title);
  const cleaned = cleanGitHubPageTitle(title);
  if (cleaned === '' || cleaned === `#${gh.number}`) return null;
  return boundLinkLabel(`#${gh.number} ${cleaned}`);
}
