import { homedir } from 'node:os';
import path from 'node:path';

import { homeRelativePath, isWindowsAbsolutePath } from '#/_base/utils/paths';
import { Error2, ErrorCodes } from '#/errors';

import { normalizePluginSubpath } from './subpath';

export interface GithubRef {
  readonly kind: 'branch' | 'tag' | 'sha';
  readonly value: string;
}

export type ResolvedSource =
  | { kind: 'local-path'; path: string }
  | { kind: 'zip-url'; path: string }
  | { kind: 'github'; owner: string; repo: string; ref?: GithubRef }
  | {
      kind: 'git';
      repoUrl: string;
      ref?: string;
      subpath?: string;
      treeSegments?: readonly string[];
    };

export type InstallSource = ResolvedSource;

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const SCP_GIT_URL_RE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):(?!\/\/)([^\s#]+)(?:#(.*))?$/;
const ARCHIVE_PATH_EXT_RE = /\.(?:zip|tar|tgz|gz|bz2|xz|7z)$/i;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007F]/;
const GIT_INVALID_REF_CHARS_RE = /[~^:?*[\\]/;

export function isBareGitRepoCandidateUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) return false;
  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') return false;
  if (ARCHIVE_PATH_EXT_RE.test(parsed.pathname)) return false;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  return segments.length >= 2;
}

export function isRemoteOrGitPluginSource(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('ssh://') ||
    SCP_GIT_URL_RE.test(trimmed)
  );
}

export function validateGitRefInput(raw: string, sourceForError = raw): string {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.includes('//') ||
    CONTROL_OR_SPACE_RE.test(trimmed) ||
    GIT_INVALID_REF_CHARS_RE.test(trimmed)
  ) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid Git ref "${raw}" in plugin source "${sourceForError}"`,
      { details: { source: sourceForError, ref: raw } },
    );
  }
  return trimmed;
}

export function resolveInstallSource(source: string): ResolvedSource {
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      'Plugin source cannot be empty',
      { details: { source } },
    );
  }

  if (trimmed.startsWith('ssh://')) {
    return parseSshUrl(trimmed);
  }

  const scpMatch = SCP_GIT_URL_RE.exec(trimmed);
  if (scpMatch !== null) {
    return parseScpGitUrl(scpMatch, trimmed);
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return parseHttpPluginSource(trimmed);
  }

  const homeDir = homedir();
  const inHome = homeRelativePath(trimmed, homeDir);
  const localPath =
    inHome !== undefined
      ? isWindowsAbsolutePath(homeDir)
        ? path.win32.join(homeDir, inHome)
        : path.join(homeDir, inHome)
      : trimmed;
  if (!path.isAbsolute(localPath) && !isWindowsAbsolutePath(localPath)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin root must be an absolute path (got "${source}")`,
      { details: { source } },
    );
  }
  return { kind: 'local-path', path: localPath };
}

function splitFirstHash(raw: string): { base: string; hash?: string } {
  const hashIndex = raw.indexOf('#');
  return hashIndex === -1
    ? { base: raw }
    : { base: raw.slice(0, hashIndex), hash: raw.slice(hashIndex + 1) };
}

function buildGitSource(
  repoUrl: string,
  fragment: { readonly ref?: string; readonly subpath?: string } = {},
): ResolvedSource {
  return {
    kind: 'git',
    repoUrl,
    ...(fragment.ref !== undefined ? { ref: fragment.ref } : {}),
    ...(fragment.subpath !== undefined ? { subpath: fragment.subpath } : {}),
  };
}

function parseSshUrl(raw: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid Git repository URL "${raw}"`, {
      details: { source: raw },
    });
  }
  assertNoPathTraversal(base.slice('ssh://'.length).replace(/^[^/]+/, ''), raw);
  if (
    url.hostname.length === 0 ||
    url.hostname.startsWith('-') ||
    url.username.startsWith('-') ||
    url.pathname === '' ||
    url.pathname === '/'
  ) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid Git repository URL "${raw}"`, {
      details: { source: raw },
    });
  }
  return buildGitSource(base, hash === undefined ? {} : parseGitFragment(hash, raw));
}

function parseScpGitUrl(match: RegExpExecArray, raw: string): ResolvedSource {
  const [, user, host, repoPath, hash] = match;
  if (
    user === undefined ||
    host === undefined ||
    repoPath === undefined ||
    user.startsWith('-') ||
    host.startsWith('-') ||
    repoPath.startsWith('-')
  ) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid SCP Git URL "${raw}"`, {
      details: { source: raw },
    });
  }
  assertNoPathTraversal(repoPath, raw);
  return buildGitSource(
    `${user}@${host}:${repoPath}`,
    hash === undefined ? {} : parseGitFragment(hash, raw),
  );
}

function parseHttpPluginSource(raw: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  const schemeEnd = base.indexOf('://');
  const pathStart = schemeEnd === -1 ? -1 : base.indexOf('/', schemeEnd + 3);
  if (pathStart !== -1) {
    const queryStart = base.indexOf('?', pathStart);
    assertNoPathTraversal(
      queryStart === -1 ? base.slice(pathStart) : base.slice(pathStart, queryStart),
      raw,
    );
  }

  let cleanUrl: URL;
  try {
    cleanUrl = new URL(base);
  } catch {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid plugin URL "${raw}"`, {
      details: { source: raw },
    });
  }
  if (cleanUrl.hostname.length === 0 || cleanUrl.hostname.startsWith('-')) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid plugin URL "${raw}"`, {
      details: { source: raw },
    });
  }

  const gitlab = parseGitlabTreeUrl(cleanUrl, hash, raw);
  if (gitlab !== undefined) return gitlab;

  const github = parseGithubUrl(cleanUrl, hash, raw);
  if (github !== undefined) return github;

  if (cleanUrl.pathname.endsWith('.git')) {
    if (cleanUrl.pathname === '/.git') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid Git repository URL "${raw}"`, {
        details: { source: raw },
      });
    }
    return buildGitSource(
      cleanUrl.toString(),
      hash === undefined ? {} : parseGitFragment(hash, raw),
    );
  }

  if (hash !== undefined && !ARCHIVE_PATH_EXT_RE.test(cleanUrl.pathname)) {
    const segments = cleanUrl.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length === 0) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid Git repository URL "${raw}"`, {
        details: { source: raw },
      });
    }
    const normalizedRepoUrl = cleanUrl.toString().replace(/\/+$/, '');
    return buildGitSource(normalizedRepoUrl, parseGitFragment(hash, raw));
  }

  return { kind: 'zip-url', path: raw };
}

function parseGitlabTreeUrl(
  cleanUrl: URL,
  hash: string | undefined,
  raw: string,
): ResolvedSource | undefined {
  const segments = cleanUrl.pathname.split('/').filter((segment) => segment.length > 0);
  const dashIndex = segments.findIndex(
    (segment, index) => segment === '-' && segments[index + 1] === 'tree',
  );
  if (dashIndex === -1) return undefined;
  if (dashIndex < 1 || hash !== undefined) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid Git tree URL "${raw}"`, {
      details: { source: raw },
    });
  }
  const tailSegments = segments.slice(dashIndex + 2);
  if (tailSegments.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Git tree URL "${raw}" must include a branch, tag, or commit ref`,
      { details: { source: raw } },
    );
  }
  const treeComponents = decodeTreeComponents(tailSegments, raw);
  const repoPath = segments.slice(0, dashIndex).join('/');
  const repoUrl = `${cleanUrl.origin}/${repoPath}${repoPath.endsWith('.git') ? '' : '.git'}`;
  if (tailSegments.length === 1 && treeComponents.length === 1) {
    return { kind: 'git', repoUrl, ref: validateGitRefInput(treeComponents[0]!, raw) };
  }
  return { kind: 'git', repoUrl, treeSegments: treeComponents };
}

function parseGithubUrl(
  cleanUrl: URL,
  hash: string | undefined,
  raw: string,
): ResolvedSource | undefined {
  if (cleanUrl.protocol !== 'https:') return undefined;
  if (cleanUrl.hostname !== 'github.com' && cleanUrl.hostname !== 'www.github.com') {
    return undefined;
  }

  const segments = cleanUrl.pathname.split('/').filter((segment) => segment.length > 0);
  const owner = segments[0];
  const repoRaw = segments[1];
  if (owner === undefined || repoRaw === undefined) return undefined;

  const repo = repoRaw.endsWith('.git') ? repoRaw.slice(0, -4) : repoRaw;
  if (repo.length === 0) return undefined;
  const rest = segments.slice(2);

  if (hash !== undefined) {
    if (rest.length !== 0) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `GitHub URL "${raw}" cannot combine a "/${rest[0]}" path with a "#${hash}" fragment`,
        { details: { source: raw } },
      );
    }
    return buildGitSource(`https://github.com/${owner}/${repo}.git`, parseGitFragment(hash, raw));
  }

  if (rest.length === 0) {
    return { kind: 'github', owner, repo };
  }

  const [head, second] = rest;
  if (head === 'tree') {
    if (rest.length < 2) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `GitHub tree URL "${raw}" must include a ref`, {
        details: { source: raw },
      });
    }
    const tailSegments = rest.slice(1);
    const treeComponents = decodeTreeComponents(tailSegments, raw);
    if (tailSegments.length === 1 && treeComponents.length === 1) {
      const refValue = treeComponents[0]!;
      const kind: GithubRef['kind'] = SHA_RE.test(refValue) ? 'sha' : 'branch';
      return { kind: 'github', owner, repo, ref: { kind, value: refValue } };
    }
    return {
      kind: 'git',
      repoUrl: `https://github.com/${owner}/${repo}.git`,
      treeSegments: treeComponents,
    };
  }

  if (head === 'releases' && second === 'tag' && rest.length >= 3) {
    return { kind: 'github', owner, repo, ref: { kind: 'tag', value: decodeRefSegments(rest.slice(2)) } };
  }
  if (head === 'commit' && rest.length >= 2) {
    return { kind: 'github', owner, repo, ref: { kind: 'sha', value: decodeRefSegments(rest.slice(1)) } };
  }
  return undefined;
}

function parseGitFragment(rawHash: string, raw: string): { ref: string; subpath?: string } {
  const colonIndex = rawHash.indexOf(':');
  const rawRef = colonIndex === -1 ? rawHash : rawHash.slice(0, colonIndex);
  const ref = validateGitRefInput(decodeUriStrict(rawRef, raw), raw);
  if (colonIndex === -1) return { ref };
  const subpath = normalizePluginSubpath(decodeUriStrict(rawHash.slice(colonIndex + 1), raw));
  return { ref, subpath };
}

function assertNoPathTraversal(rawPath: string, raw: string): void {
  if (rawPath.includes('\\')) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid path separator in "${raw}"`, {
      details: { source: raw },
    });
  }
  const segments = rawPath.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) return;
  decodeTreeComponents(segments, raw);
}

function decodeTreeComponents(rawSegments: readonly string[], raw: string): readonly string[] {
  const out: string[] = [];
  for (const rawSegment of rawSegments) {
    const decoded = decodeUriStrict(rawSegment, raw);
    if (decoded.includes('\\') || decoded.includes('\u0000')) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid path segment in "${raw}"`, {
        details: { source: raw },
      });
    }
    for (const part of decoded.split('/')) {
      if (part.length === 0 || part === '.' || part === '..') {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid path segment in "${raw}"`, {
          details: { source: raw },
        });
      }
      out.push(part);
    }
  }
  return out;
}

function decodeUriStrict(segment: string, raw: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Malformed percent-encoding in "${raw}"`, {
      cause: error,
      details: { source: raw },
    });
  }
}

function decodeRefSegments(segments: readonly string[]): string {
  return segments
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join('/');
}
