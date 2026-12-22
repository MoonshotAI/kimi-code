import { fileUrlPath } from '@moonshot-ai/app-core/lib';

export type SkillMarkdownLink =
  | { kind: 'anchor'; id: string }
  | { kind: 'external'; url: string }
  | { kind: 'skill-file'; path: string }
  | { kind: 'local-path'; path: string }
  | { kind: 'blocked' };

interface ParsedRoot {
  root: string;
  rest: string;
  separator: '/' | '\\';
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripSuffix(href: string): string {
  const cut = href.search(/[#?]/);
  return cut === -1 ? href : href.slice(0, cut);
}

function splitRoot(path: string): ParsedRoot {
  const unc = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/]|$)/.exec(path);
  if (unc !== null) {
    return { root: `\\\\${unc[1]}\\${unc[2]}`, rest: path.slice(unc[0].length), separator: '\\' };
  }
  const drive = /^([A-Za-z]:)[\\/]*/.exec(path);
  if (drive !== null) {
    return { root: `${drive[1]}\\`, rest: path.slice(drive[0].length), separator: '\\' };
  }
  if (path.startsWith('/')) {
    return { root: '/', rest: path.replace(/^\/+/, ''), separator: '/' };
  }
  return { root: '', rest: path, separator: '/' };
}

function pushSegments(segments: string[], input: string): number {
  let escaped = 0;
  for (const part of input.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length > 0) segments.pop();
      else escaped += 1;
      continue;
    }
    segments.push(part);
  }
  return escaped;
}

function joinRoot(root: ParsedRoot, segments: readonly string[]): string {
  const tail = segments.join(root.separator);
  if (tail === '') return root.root;
  return root.root.endsWith(root.separator) ? `${root.root}${tail}` : `${root.root}${root.separator}${tail}`;
}

export function normalizeLocalPath(path: string): string {
  const parsed = splitRoot(path);
  const segments: string[] = [];
  pushSegments(segments, parsed.rest);
  return joinRoot(parsed, segments);
}

export function skillDirectoryOf(skillPath: string | undefined): string | undefined {
  if (skillPath === undefined || skillPath === '') return undefined;
  const normalized = normalizeLocalPath(skillPath);
  const cut = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (cut <= 0) return undefined;
  return normalized.slice(0, cut);
}

export function resolveSkillMarkdownLink(
  rawHref: string,
  currentFile: string,
  skillDir?: string,
): SkillMarkdownLink {
  const href = rawHref.trim();
  if (href === '') return { kind: 'blocked' };
  if (href.startsWith('#')) {
    const id = safeDecode(href.slice(1));
    return id === '' ? { kind: 'blocked' } : { kind: 'anchor', id };
  }
  if (/^https?:\/\//i.test(href)) return { kind: 'external', url: href };
  if (href.startsWith('//')) return { kind: 'external', url: `https:${href}` };
  if (/^file:/i.test(href)) {
    const path = fileUrlPath(href);
    return path === null || path === '' ? { kind: 'blocked' } : { kind: 'local-path', path: normalizeLocalPath(path) };
  }
  if (/^[A-Za-z]:(?:[\\/]|%5c)/i.test(href) || href.startsWith('/') || href.startsWith('\\')) {
    return { kind: 'local-path', path: normalizeLocalPath(safeDecode(stripSuffix(href))) };
  }
  if (href === '~' || /^~[\\/]/.test(href)) {
    return { kind: 'local-path', path: safeDecode(stripSuffix(href)).replace(/\\/g, '/') };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return { kind: 'blocked' };

  const relative = safeDecode(stripSuffix(href));
  if (relative === '') return { kind: 'blocked' };
  const segments = currentFile.split('/').slice(0, -1).filter((part) => part !== '');
  const escaped = pushSegments(segments, relative);
  if (escaped === 0) {
    if (segments.length > 0) return { kind: 'skill-file', path: segments.join('/') };
    return skillDir === undefined ? { kind: 'blocked' } : { kind: 'local-path', path: skillDir };
  }
  if (skillDir === undefined) return { kind: 'blocked' };
  const parsed = splitRoot(skillDir);
  const rootSegments: string[] = [];
  pushSegments(rootSegments, parsed.rest);
  const kept = rootSegments.slice(0, Math.max(0, rootSegments.length - escaped));
  return { kind: 'local-path', path: joinRoot(parsed, [...kept, ...segments]) };
}
