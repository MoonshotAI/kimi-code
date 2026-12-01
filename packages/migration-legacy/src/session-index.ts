import { statSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { SessionIndexLine } from '@moonshot-ai/agent-core-v2/app/project/projectAlias';

import { targetSessionIndex } from './paths.js';

const knownIdsByPath = new Map<string, Set<string>>();

function isRegularIndexFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function readIndexIds(path: string): Promise<Set<string>> {
  const ids = new Set<string>();
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch {
    return ids;
  }
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed === null || typeof parsed !== 'object') continue;
      const sessionId = (parsed as { sessionId?: unknown }).sessionId;
      if (typeof sessionId === 'string') ids.add(sessionId);
    } catch {}
  }
  return ids;
}

export async function loadSessionIndexIds(targetHome: string): Promise<ReadonlySet<string>> {
  const path = targetSessionIndex(targetHome);
  const cached = knownIdsByPath.get(path);
  if (cached !== undefined) return cached;
  const ids = await readIndexIds(path);
  knownIdsByPath.set(path, ids);
  return ids;
}

export function forgetSessionIndexIds(targetHome?: string): void {
  if (targetHome === undefined) {
    knownIdsByPath.clear();
    return;
  }
  knownIdsByPath.delete(targetSessionIndex(targetHome));
}

export async function appendSessionIndexEntry(
  targetHome: string,
  entry: SessionIndexLine,
): Promise<void> {
  const path = targetSessionIndex(targetHome);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, JSON.stringify(entry) + '\n', 'utf-8');
  knownIdsByPath.get(path)?.add(entry.sessionId);
}

export async function ensureSessionIndexEntry(
  targetHome: string,
  entry: SessionIndexLine,
): Promise<void> {
  const path = targetSessionIndex(targetHome);
  let ids = await loadSessionIndexIds(targetHome);
  if (ids.has(entry.sessionId) && !isRegularIndexFile(path)) {
    forgetSessionIndexIds(targetHome);
    ids = await loadSessionIndexIds(targetHome);
  }
  if (ids.has(entry.sessionId)) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, JSON.stringify(entry) + '\n', 'utf-8');
  knownIdsByPath.get(path)?.add(entry.sessionId);
}
