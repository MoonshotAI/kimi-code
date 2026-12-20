import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Error2, ErrorCodes } from '#/errors';

import { normalizePluginSubpath } from './subpath';

export interface GithubRef {
  readonly kind: 'branch' | 'tag' | 'sha';
  readonly value: string;
}

export type ResolvedSource =
  | { kind: 'local-path'; path: string }
  | { kind: 'zip-url'; path: string; subpath?: string }
  | { kind: 'github'; owner: string; repo: string; ref?: GithubRef }
  | {
      kind: 'git';
      repoUrl: string;
      ref?: string;
      subpath?: string;
      treeSegments?: readonly string[];
      github?: { readonly owner: string; readonly repo: string };
    };

export type InstallSource = ResolvedSource;

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const SCP_GIT_URL_RE = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):(?!\/\/)([^\s#]+)(?:#(.*))?$/;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007F]/;
const GIT_INVALID_REF_CHARS_RE = /[~^:?*[\\]/;

export function isRemoteOrGitPluginSource(raw: string): boolean {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('ssh://') ||
    trimmed.startsWith('git://') ||
    trimmed.startsWith('git+https://') ||
    trimmed.startsWith('git+ssh://')
  ) {
    return true;
  }
  return SCP_GIT_URL_RE.test(trimmed);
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

  const normalizedInput = normalizeGitPlusScheme(trimmed);

  if (normalizedInput.startsWith('ssh://') || normalizedInput.startsWith('git://')) {
    return parseSshOrGitProtocolUrl(normalizedInput, source);
  }

  const scpMatch = SCP_GIT_URL_RE.exec(normalizedInput);
  if (scpMatch !== null) {
    return parseScpGitUrl(scpMatch, source);
  }

  if (normalizedInput.startsWith('http://') || normalizedInput.startsWith('https://')) {
    return parseHttpPluginSource(normalizedInput, source);
  }

  if (normalizedInput.startsWith('file://')) {
    return parseFileUrlPluginSource(normalizedInput, source);
  }

  return parseLocalPluginSource(normalizedInput, source);
}

function normalizeGitPlusScheme(raw: string): string {
  if (raw.startsWith('git+https://') || raw.startsWith('git+ssh://') || raw.startsWith('git+http://')) {
    return raw.slice('git+'.length);
  }
  return raw;
}

function splitFirstHash(raw: string): { base: string; hash?: string } {
  const hashIndex = raw.indexOf('#');
  if (hashIndex === -1) return { base: raw };
  return {
    base: raw.slice(0, hashIndex),
    hash: raw.slice(hashIndex + 1),
  };
}

function buildGitSource(
  repoUrl: string,
  fragment: { readonly ref?: string; readonly subpath?: string } = {},
  github?: { readonly owner: string; readonly repo: string },
): ResolvedSource {
  return {
    kind: 'git',
    repoUrl,
    ...(fragment.ref !== undefined ? { ref: fragment.ref } : {}),
    ...(fragment.subpath !== undefined ? { subpath: fragment.subpath } : {}),
    ...(github !== undefined ? { github } : {}),
  };
}

function parseSshOrGitProtocolUrl(raw: string, originalSource: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  assertNoRawPathTraversal(base, originalSource);
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid Git repository URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  if (
    url.hostname.length === 0 ||
    url.hostname.startsWith('-') ||
    url.username.startsWith('-') ||
    url.pathname === '' ||
    url.pathname === '/'
  ) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid Git repository URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  const fragment = hash === undefined ? {} : parseGitFragment(hash, originalSource);
  return buildGitSource(base, fragment);
}

function parseScpGitUrl(match: RegExpExecArray, originalSource: string): ResolvedSource {
  const user = match[1]!;
  const host = match[2]!;
  const repoPath = match[3]!;
  const hash = match[4];

  if (
    user.startsWith('-') ||
    host.startsWith('-') ||
    repoPath.startsWith('-') ||
    repoPath.includes('\\')
  ) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid SCP Git URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  const segments = repoPath.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid SCP Git URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  const fragment = hash === undefined ? {} : parseGitFragment(hash, originalSource);
  return buildGitSource(`${user}@${host}:${repoPath}`, fragment);
}

function parseHttpPluginSource(raw: string, originalSource: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  assertNoRawHttpPathTraversal(base, originalSource);

  let cleanUrl: URL;
  try {
    cleanUrl = new URL(base);
  } catch {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid plugin URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  if (cleanUrl.hostname.length === 0 || cleanUrl.hostname.startsWith('-')) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid plugin URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }

  if (hash !== undefined && hash.startsWith('subdir=')) {
    const rawSubdir = decodeUriPartStrict(hash.slice('subdir='.length), originalSource);
    const subpath = normalizePluginSubpath(rawSubdir);
    return { kind: 'zip-url', path: cleanUrl.toString(), subpath };
  }

  if (hash !== undefined && /\.zip$/i.test(cleanUrl.pathname)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Unsupported ZIP URL fragment "#${hash}" in "${originalSource}"; use "#subdir=<path>"`,
      { details: { source: originalSource } },
    );
  }

  const gitlab = parseGitlabTreeUrl(cleanUrl, hash, originalSource);
  if (gitlab !== undefined) return gitlab;

  const github = parseGithubUrl(cleanUrl, hash, originalSource);
  if (github !== undefined) return github;

  if (cleanUrl.pathname.endsWith('.git') || hash !== undefined) {
    const pathSegments = cleanUrl.pathname.split('/').filter((segment) => segment.length > 0);
    if (pathSegments.length === 0 || cleanUrl.pathname === '/.git') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid Git repository URL "${originalSource}"`,
        { details: { source: originalSource } },
      );
    }
    const fragment = hash === undefined ? {} : parseGitFragment(hash, originalSource);
    return buildGitSource(cleanUrl.toString(), fragment);
  }

  return { kind: 'zip-url', path: raw };
}

function parseGitlabTreeUrl(
  cleanUrl: URL,
  hash: string | undefined,
  originalSource: string,
): ResolvedSource | undefined {
  const segments = cleanUrl.pathname.split('/').filter((segment) => segment.length > 0);
  const dashIndex = segments.findIndex(
    (segment, index) => segment === '-' && segments[index + 1] === 'tree',
  );
  if (dashIndex === -1) return undefined;
  if (dashIndex < 1 || hash !== undefined) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid Git tree URL "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  const tailSegments = segments.slice(dashIndex + 2);
  if (tailSegments.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Git tree URL "${originalSource}" must include a branch, tag, or commit ref`,
      { details: { source: originalSource } },
    );
  }
  const treeComponents = decodeAndValidateTreeComponents(tailSegments, originalSource);
  const repoPath = segments.slice(0, dashIndex).join('/');
  const repoUrl = `${cleanUrl.origin}/${repoPath}${repoPath.endsWith('.git') ? '' : '.git'}`;

  if (tailSegments.length === 1 && treeComponents.length === 1) {
    return {
      kind: 'git',
      repoUrl,
      ref: validateGitRefInput(treeComponents[0]!, originalSource),
    };
  }

  return {
    kind: 'git',
    repoUrl,
    treeSegments: treeComponents,
  };
}

function parseGithubUrl(
  cleanUrl: URL,
  hash: string | undefined,
  originalSource: string,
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
        `GitHub URL "${originalSource}" cannot combine a "/${rest[0]}" path with a "#${hash}" fragment`,
        { details: { source: originalSource } },
      );
    }
    const fragment = parseGitFragment(hash, originalSource);
    return buildGitSource(`https://github.com/${owner}/${repo}.git`, fragment, { owner, repo });
  }

  if (rest.length === 0) {
    return { kind: 'github', owner, repo };
  }

  const head = rest[0];
  const second = rest[1];

  if (head === 'tree') {
    if (rest.length < 2) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `GitHub tree URL "${originalSource}" must include a ref`,
        { details: { source: originalSource } },
      );
    }
    const tailSegments = rest.slice(1);
    const treeComponents = decodeAndValidateTreeComponents(tailSegments, originalSource);
    if (tailSegments.length === 1 && treeComponents.length === 1) {
      const refValue = treeComponents[0]!;
      const kind: GithubRef['kind'] = SHA_RE.test(refValue) ? 'sha' : 'branch';
      return { kind: 'github', owner, repo, ref: { kind, value: refValue } };
    }
    return {
      kind: 'git',
      repoUrl: `https://github.com/${owner}/${repo}.git`,
      treeSegments: treeComponents,
      github: { owner, repo },
    };
  }

  if (head === 'releases' && second === 'tag' && rest.length >= 3) {
    const tag = decodeRefSegments(rest.slice(2));
    return { kind: 'github', owner, repo, ref: { kind: 'tag', value: tag } };
  }

  if (head === 'commit' && rest.length >= 2) {
    const sha = decodeRefSegments(rest.slice(1));
    return { kind: 'github', owner, repo, ref: { kind: 'sha', value: sha } };
  }

  return undefined;
}

function parseFileUrlPluginSource(raw: string, originalSource: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  let localPath: string;
  try {
    localPath = fileURLToPath(base);
  } catch (error) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid file:// plugin URL "${originalSource}"`,
      { cause: error, details: { source: originalSource } },
    );
  }
  if (hash !== undefined) {
    return buildGitSource(localPath, parseGitFragment(hash, originalSource));
  }
  if (localPath.endsWith('.git')) {
    return buildGitSource(localPath);
  }
  return { kind: 'local-path', path: localPath };
}

function parseLocalPluginSource(raw: string, originalSource: string): ResolvedSource {
  const { base, hash } = splitFirstHash(raw);
  if (hash !== undefined && path.isAbsolute(base) && base.endsWith('.git')) {
    return buildGitSource(base, parseGitFragment(hash, originalSource));
  }
  if (!path.isAbsolute(raw)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin root must be an absolute path (got "${originalSource}")`,
      { details: { source: originalSource } },
    );
  }
  if (raw.endsWith('.git')) {
    return buildGitSource(raw);
  }
  return { kind: 'local-path', path: raw };
}

function parseGitFragment(
  rawHash: string,
  originalSource: string,
): { ref?: string; subpath?: string } {
  if (rawHash.length === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Git URL fragment cannot be empty in "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  const colonIndex = rawHash.indexOf(':');
  if (colonIndex === -1) {
    const decodedRef = decodeUriPartStrict(rawHash, originalSource);
    return { ref: validateGitRefInput(decodedRef, originalSource) };
  }
  const rawRef = rawHash.slice(0, colonIndex);
  const rawSubpath = rawHash.slice(colonIndex + 1);
  const ref =
    rawRef.length === 0
      ? undefined
      : validateGitRefInput(decodeUriPartStrict(rawRef, originalSource), originalSource);
  const subpath = normalizePluginSubpath(decodeUriPartStrict(rawSubpath, originalSource));
  return { ref, subpath };
}

function assertNoRawHttpPathTraversal(baseWithoutHash: string, originalSource: string): void {
  const schemeEnd = baseWithoutHash.indexOf('://');
  if (schemeEnd === -1) return;
  const afterAuthority = baseWithoutHash.indexOf('/', schemeEnd + 3);
  if (afterAuthority === -1) return;
  const queryStart = baseWithoutHash.indexOf('?', afterAuthority);
  const rawPath =
    queryStart === -1
      ? baseWithoutHash.slice(afterAuthority)
      : baseWithoutHash.slice(afterAuthority, queryStart);
  assertNoRawPathTraversal(rawPath, originalSource);
}

function assertNoRawPathTraversal(rawPath: string, originalSource: string): void {
  if (rawPath.includes('\\')) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Invalid path separator in plugin source "${originalSource}"`,
      { details: { source: originalSource } },
    );
  }
  for (const rawSegment of rawPath.split('/')) {
    if (rawSegment.length === 0) continue;
    const decoded = decodeUriPartStrict(rawSegment, originalSource);
    if (decoded.includes('\\') || decoded.includes('\u0000')) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid path segment in plugin source "${originalSource}"`,
        { details: { source: originalSource } },
      );
    }
    for (const part of decoded.split('/')) {
      if (part === '.' || part === '..') {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Path traversal is not allowed in plugin source "${originalSource}"`,
          { details: { source: originalSource } },
        );
      }
    }
  }
}

function decodeAndValidateTreeComponents(
  rawSegments: readonly string[],
  originalSource: string,
): readonly string[] {
  const out: string[] = [];
  for (const rawSegment of rawSegments) {
    const decoded = decodeUriPartStrict(rawSegment, originalSource);
    if (decoded.includes('\\') || decoded.includes('\u0000')) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid path segment in plugin source "${originalSource}"`,
        { details: { source: originalSource } },
      );
    }
    const parts = decoded.split('/');
    for (const part of parts) {
      if (part.length === 0 || part === '.' || part === '..') {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Invalid path segment in plugin source "${originalSource}"`,
          { details: { source: originalSource } },
        );
      }
      out.push(part);
    }
  }
  return out;
}

function decodeUriPartStrict(segment: string, originalSource: string): string {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Malformed percent-encoding in plugin source "${originalSource}"`,
      { cause: error, details: { source: originalSource } },
    );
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
