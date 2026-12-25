
import type { ChatTurn, ToolCall } from '@moonshot-ai/app-core/client/types';
import { isAbsoluteLocalPath, pathRelativeTo, resolveRelativePath } from '@moonshot-ai/app-core/lib';
import { argFilePath, parseArgRecord } from './tool-calls/toolArgs';

export interface FilePathResolution {
  path: string;
  assumed: boolean;
}

const toolFilePaths = new WeakMap<ToolCall, { arg: string; path: string | null }>();

function toolFilePath(tool: ToolCall): string | null {
  const cached = toolFilePaths.get(tool);
  if (cached?.arg === tool.arg) return cached.path;
  const arg = argFilePath(parseArgRecord(tool.arg));
  const path = arg !== undefined && isAbsoluteLocalPath(arg) ? arg : null;
  toolFilePaths.set(tool, { arg: tool.arg, path });
  return path;
}

export function turnToolFilePaths(turn: ChatTurn): string[] {
  const paths = new Set<string>();
  const add = (tool: ToolCall): void => {
    if (tool.status === 'error') return;
    const path = toolFilePath(tool);
    if (path !== null) paths.add(path);
  };
  for (const block of turn.blocks ?? []) {
    if (block.kind === 'tool') add(block.tool);
  }
  for (const tool of turn.tools ?? []) add(tool);
  return [...paths];
}

function normalizeLinkRelativePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

function trimBaseDir(cwd: string): string {
  return cwd.length > 1 ? cwd.replace(/[\\/]+$/, '') : cwd;
}

function inBaseDir(base: string, rel: string): FilePathResolution | null {
  if (base.length === 0) return null;
  const path = resolveRelativePath(rel, base);
  return { path, assumed: pathRelativeTo(path, base) !== null };
}

export function imageSourceIn(src: string, resolve: (path: string) => FilePathResolution | null): string {
  const local = !/^[a-z][a-z\d+.-]*:/i.test(src) && !src.startsWith('~') && !isAbsoluteLocalPath(src);
  return local ? (resolve(src)?.path ?? src) : src;
}

export function createCwdAssumedResolver(cwd: string): (path: string) => FilePathResolution | null {
  const base = trimBaseDir(cwd);
  return (path) => {
    const rel = normalizeLinkRelativePath(path);
    return rel.length === 0 ? null : inBaseDir(base, rel);
  };
}

export function createChatFilePathResolver(
  turn: ChatTurn,
  cwd: string,
): (path: string) => FilePathResolution | null {
  const candidates = turnToolFilePaths(turn).map((original) => {
    const norm = original.replace(/\\/g, '/');
    return { original, norm, normLower: norm.toLowerCase() };
  });
  const base = trimBaseDir(cwd);
  const allowCaseFold = /^[a-zA-Z]:[\\/]/.test(cwd) || cwd.startsWith('\\\\');
  const variantKey = (candidate: { norm: string; normLower: string }): string =>
    allowCaseFold ? candidate.normLower : candidate.norm;
  const uniqueHit = (absPath: string): FilePathResolution => ({ path: absPath, assumed: false });
  return (path) => {
    const rel = normalizeLinkRelativePath(path);
    if (rel.length === 0) return null;
    if (rel.split('/').includes('..')) return inBaseDir(base, rel);
    const relLower = allowCaseFold ? rel.toLowerCase() : '';
    const exactByNorm = new Map<string, string>();
    const foldedByNorm = new Map<string, string>();
    for (const candidate of candidates) {
      if (candidate.norm === rel || candidate.norm.endsWith(`/${rel}`)) {
        const key = variantKey(candidate);
        if (!exactByNorm.has(key)) exactByNorm.set(key, candidate.original);
      } else if (allowCaseFold && (candidate.normLower === relLower || candidate.normLower.endsWith(`/${relLower}`))) {
        if (!foldedByNorm.has(candidate.normLower)) foldedByNorm.set(candidate.normLower, candidate.original);
      }
    }
    if (exactByNorm.size === 1) return uniqueHit(exactByNorm.values().next().value!);
    if (exactByNorm.size === 0 && foldedByNorm.size === 1) return uniqueHit(foldedByNorm.values().next().value!);
    return inBaseDir(base, rel);
  };
}
