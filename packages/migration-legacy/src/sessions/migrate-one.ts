import { constants, existsSync } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, opendir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import type { OldSessionState } from '../kimi-cli-schema.js';
import { readTodoItems } from '@moonshot-ai/agent-core-v2/features/todo/todoItem';
import { targetSessionsDir } from '../paths.js';
import { computeWorkdirBucket } from './workdir-bucket.js';
import { closeDanglingToolCalls } from './close-tool-calls.js';
import {
  analyzeContextContent,
  extractLastUsageTokenCount,
  translateContextLines,
  type NormalizedMessage,
} from './translator.js';
import { readMergedSessionState, type LegacySessionRef } from './source.js';
import { writeMainAgentWire } from './wire-writer.js';
import { writeSessionState } from './state-writer.js';
import { extractToolCallDisplays } from './tool-call-display.js';
import { buildSubagentTaskRecords, migrateLegacySubagents } from './subagents.js';

export type MigrateOneResult =
  | { readonly outcome: 'migrated'; readonly targetDir: string }
  | { readonly outcome: 'already-migrated'; readonly targetDir: string }
  | { readonly outcome: 'conflict'; readonly targetDir: string }
  | { readonly outcome: 'empty' }
  | { readonly outcome: 'failed'; readonly reason: string };

export interface MigrateOneInput {
  readonly source: LegacySessionRef;
  readonly workdirPath: string;
  readonly targetHome: string;
}

export async function migrateOneSession(input: MigrateOneInput): Promise<MigrateOneResult> {
  const bucket = computeWorkdirBucket(input.workdirPath);
  const targetDir = join(targetSessionsDir(input.targetHome), bucket, `ses_${input.source.uuid}`);

  const resuming = existsSync(targetDir);
  if (resuming) {
    const cls = await classifyExistingTarget(targetDir);
    if (cls === 'imported') {
      return { outcome: 'already-migrated', targetDir };
    }
    if (cls === 'foreign') {
      return { outcome: 'conflict', targetDir };
    }
  }

  const oldState: Partial<OldSessionState> = await readMergedSessionState(input.source.sessionDir);

  let messages: NormalizedMessage[] = [];
  let lastUserPrompt = '';
  let contextLines: readonly string[] = [];
  let oldWireText: string | undefined;
  try {
    if (input.source.contextPath === undefined) {
      return { outcome: 'failed', reason: 'cannot read context.jsonl' };
    }
    const contextText = await readFile(input.source.contextPath, 'utf-8');
    contextLines = contextText.split(/\r?\n/);
    if (input.source.sessionDir !== undefined) {
      try {
        oldWireText = await readFile(join(input.source.sessionDir, 'wire.jsonl'), 'utf-8');
      } catch {}
    }
    const toolCallDisplays =
      oldWireText === undefined ? undefined : extractToolCallDisplays(oldWireText);
    messages = closeDanglingToolCalls(
      translateContextLines(contextLines, toolCallDisplays),
    );
    lastUserPrompt = extractLastUserText(messages);
  } catch {
    return { outcome: 'failed', reason: 'cannot read context.jsonl' };
  }

  const customTitle = oldState.custom_title;
  const hasCustomTitle = typeof customTitle === 'string' && customTitle.length > 0;

  if (messages.length === 0 && !hasCustomTitle) {
    if (analyzeContextContent(contextLines) === 'corrupt') {
      return {
        outcome: 'failed',
        reason: 'context.jsonl is corrupt: no parseable JSON lines',
      };
    }
    return { outcome: 'empty' };
  }

  const wireMtimeS = oldState.wire_mtime ?? null;
  let createdAtMs: number;
  if (wireMtimeS !== null && wireMtimeS !== undefined) {
    createdAtMs = Math.floor(wireMtimeS * 1000);
  } else {
    createdAtMs = await readSourceMtime(input.source) ?? Date.now();
  }

  let wireProtocolFromOld: string | null = null;
  if (oldWireText !== undefined) {
    try {
      const firstLine = oldWireText.split(/\r?\n/)[0];
      if (firstLine !== undefined && firstLine.length > 0) {
        const parsed: unknown = JSON.parse(firstLine);
        if (
          parsed !== null &&
          typeof parsed === 'object' &&
          typeof (parsed as { protocol_version?: unknown }).protocol_version === 'string'
        ) {
          wireProtocolFromOld = (parsed as { protocol_version: string }).protocol_version;
        }
      }
    } catch {}
  }

  let staging: string | undefined;
  let displaced: string | undefined;
  try {
    await mkdir(dirname(targetDir), { recursive: true, mode: 0o700 });
    staging = await mkdtemp(join(dirname(targetDir), '.migrate-'));
    const output = join(staging, 'session');
    const subagents =
      input.source.sessionDir === undefined
        ? []
        : await migrateLegacySubagents(input.source.sessionDir, output);
    await writeMainAgentWire(output, {
      createdAtMs,
      messages,
      lastUsageTokenCount: extractLastUsageTokenCount(contextLines),
      todoItems: readTodoItems(oldState.todos),
      subagentTasks: subagents.map(buildSubagentTaskRecords),
    });
    await writeSessionState(output, {
      oldState,
      sessionId: `ses_${input.source.uuid}`,
      workdirPath: input.workdirPath,
      lastUserPrompt,
      lastTurnReason: messages.some((m) => m.role === 'assistant') ? 'completed' : undefined,
      sourcePath: input.source.sessionDir ?? input.source.contextPath ?? '',
      oldSessionUuid: input.source.uuid,
      wireProtocolFromOld,
      createdAtMs,
      subagentIds: subagents.map((s) => s.agentId),
    }, targetDir);
    await applyOriginalMtime(output, createdAtMs);
    if (resuming) {
      if (await classifyExistingTarget(targetDir) !== 'incomplete') return { outcome: 'conflict', targetDir };
      const previous = join(staging, 'previous');
      await rename(targetDir, previous);
      displaced = previous;
      if (await classifyExistingTarget(previous) !== 'incomplete') {
        await rename(previous, targetDir);
        displaced = undefined;
        return { outcome: 'conflict', targetDir };
      }
    }
    await rename(output, targetDir);
    displaced = undefined;
    return { outcome: 'migrated', targetDir };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (displaced !== undefined) {
      try {
        await rename(displaced, targetDir);
        displaced = undefined;
      } catch {
        return { outcome: 'failed', reason: `${reason}. Previous session preserved at ${displaced}` };
      }
    }
    return { outcome: 'failed', reason };
  } finally {
    if (staging !== undefined && displaced === undefined) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function readSourceMtime(source: LegacySessionRef): Promise<number | undefined> {
  if (source.sessionDir !== undefined) {
    try {
      return Math.floor((await stat(join(source.sessionDir, 'wire.jsonl'))).mtimeMs);
    } catch {}
  }
  if (source.contextPath !== undefined) {
    try {
      return Math.floor((await stat(source.contextPath)).mtimeMs);
    } catch {}
  }
  return undefined;
}

async function applyOriginalMtime(targetDir: string, createdAtMs: number): Promise<void> {
  const stamp = new Date(createdAtMs);
  try {
    await utimes(join(targetDir, 'agents', 'main', 'wire.jsonl'), stamp, stamp);
    await utimes(join(targetDir, 'state.json'), stamp, stamp);
    await utimes(targetDir, stamp, stamp);
  } catch {}
}

const MAX_WIRE_HEADER_BYTES = 4096;

async function hasOnlyImportStub(targetDir: string): Promise<boolean> {
  if (!(await lstat(targetDir)).isDirectory()) return false;
  const entries = await opendir(targetDir, { recursive: true });
  for await (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(targetDir, path);
    if (entry.isDirectory() && (name === 'agents' || name === join('agents', 'main'))) continue;
    if (!entry.isFile()) return false;
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1) return false;
    await access(path, constants.R_OK | constants.W_OK);
    if (name === 'state.json') continue;
    if (name !== join('agents', 'main', 'wire.jsonl') || info.size > MAX_WIRE_HEADER_BYTES) return false;
    if (info.size === 0) continue;
    const header: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (typeof header !== 'object' || header === null || !('type' in header) || header.type !== 'metadata') return false;
    if (Object.keys(header).some(key => !['type', 'protocol_version', 'created_at'].includes(key))) return false;
  }
  return true;
}

type ExistingTarget = 'imported' | 'foreign' | 'incomplete';

async function classifyExistingTarget(targetDir: string): Promise<ExistingTarget> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(targetDir, 'state.json'), 'utf8'));
  } catch (error) {
    const missing = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
    if (!missing && !(error instanceof SyntaxError)) return 'foreign';
    const stub = await hasOnlyImportStub(targetDir).catch(() => false);
    return stub ? 'incomplete' : 'foreign';
  }
  if (typeof parsed !== 'object' || parsed === null) return 'foreign';
  const custom = (parsed as { custom?: unknown }).custom;
  if (
    typeof custom === 'object' &&
    custom !== null &&
    (custom as { imported_from_kimi_cli?: unknown }).imported_from_kimi_cli === true
  ) {
    return 'imported';
  }
  return 'foreign';
}

function extractLastUserText(messages: readonly NormalizedMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m === undefined) continue;
    if (m.role !== 'user') continue;
    const textPart = m.content.find((p) => p.type === 'text');
    if (textPart && textPart.type === 'text') return textPart.text;
  }
  return '';
}
