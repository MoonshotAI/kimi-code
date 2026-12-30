import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeWorkDirKey } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { TestInstantiationService } from '@moonshot-ai/agent-core-v2/_base/di/test';
import { ILogService } from '@moonshot-ai/agent-core-v2/_base/log/log';
import { IAgentBlobService } from '@moonshot-ai/agent-core-v2/agent/blob/agentBlobService';
import type { ContextMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import { contextFromHistoryEntry } from '@moonshot-ai/agent-core-v2/wire/v1x/messageCodec';
import { decode1xRecords, decodeLoopState1x } from '@moonshot-ai/agent-core-v2/wire/v1x';

import { IAgentScopeContext, makeAgentScopeContext } from '@moonshot-ai/agent-core-v2/agent/scopeContext/scopeContext';
import { ITelemetryService, noopTelemetryService } from '@moonshot-ai/agent-core-v2/app/telemetry/telemetry';
import { InMemorySessionLockService } from '@moonshot-ai/agent-core-v2/persistence/backends/memory/sessionLockService';
import { AppendLogStore } from '@moonshot-ai/agent-core-v2/persistence/backends/node-fs/appendLogStore';
import { FileStorageService } from '@moonshot-ai/agent-core-v2/persistence/backends/node-fs/fileStorageService';
import { IAppendLogStore } from '@moonshot-ai/agent-core-v2/persistence/interface/appendLogStore';
import { ISessionLockService } from '@moonshot-ai/agent-core-v2/persistence/interface/sessionLock';
import { IFileSystemStorageService } from '@moonshot-ai/agent-core-v2/persistence/interface/storage';
import { ISessionContext, makeSessionContext } from '@moonshot-ai/agent-core-v2/session/sessionContext/sessionContext';
import { WireService } from '@moonshot-ai/agent-core-v2/wire/wireService';

import { migrateOneSession, type MigrateOneResult } from '../src/sessions/migrate-one.js';
import { importedSessionDir, writeImportedSession } from '../src/imported-session.js';
import { computeWorkdirBucket } from '../src/sessions/workdir-bucket.js';
import { listSessionsV2, readSessionSummaryV2 } from './v2-session-scan.js';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));

function openedTurns(messages: readonly ContextMessage[]): number {
  return messages.filter((message) => message.role === 'user' && message.origin?.kind !== 'injection').length;
}
const WORK_DIR = '/Users/example/proj';

let targetHome: string;
beforeEach(async () => {
  targetHome = await mkdtemp(join(tmpdir(), 'resume-integ-'));
});
afterEach(async () => {
  await rm(targetHome, { recursive: true, force: true });
});

async function migrateFixture(
  uuid: string,
  fixture: string,
): Promise<Extract<MigrateOneResult, { outcome: 'migrated' }>> {
  const result = await migrateOneSession({
    source: {
      uuid,
      sessionDir: join(FIXTURES, fixture),
      contextPath: join(join(FIXTURES, fixture), 'context.jsonl'),
    },
    workdirPath: WORK_DIR,
    targetHome,
  });
  expect(result.outcome).toBe('migrated');
  return result as Extract<MigrateOneResult, { outcome: 'migrated' }>;
}

async function restoreSession(sessionDir: string) {
  const ix = new TestInstantiationService();
  const sessionScope = relative(targetHome, sessionDir).split(sep).join('/');
  const logger: ILogService = {
    _serviceBrand: undefined,
    level: 'off',
    error: () => {},
    warn: () => {},
    info: () => {},
    debug: () => {},
    child: () => logger,
    setLevel: () => {},
    flush: async () => {},
  };
  ix.stub(ILogService, logger);
  ix.stub(IFileSystemStorageService, new FileStorageService(targetHome));
  ix.stub(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: `${sessionScope}/agents/main` }));
  ix.stub(IAgentBlobService, {
    dehydrateParts: (parts) => ({ parts, blobs: [] }),
    writeBlobs: async () => {},
    loadParts: async (parts) => parts,
    isBlobRef: () => false,
  });
  ix.stub(ITelemetryService, noopTelemetryService);
  ix.stub(ISessionLockService, new InMemorySessionLockService());
  ix.stub(ISessionContext, makeSessionContext({
    sessionId: basename(sessionDir),
    workspaceId: basename(dirname(sessionDir)),
    sessionDir,
    sessionScope,
    cwd: WORK_DIR,
  }));
  const log = ix.createInstance(AppendLogStore);
  ix.stub(IAppendLogStore, log);
  const wire = ix.createInstance(WireService);
  try {
    await wire.open();
    wire.readRestoreChains();
    return decodeLoopState1x(decode1xRecords(wire.readLoopChain().map(({ record }) => record)));
  } finally {
    wire.dispose();
    await log.close();
    ix.dispose();
  }
}

function importedMessageShape(message: ContextMessage) {
  const { usage: _usage, llmTiming: _llmTiming, ...rest } = message;
  return {
    ...rest,
    toolCalls: message.role === 'assistant'
      ? message.toolCalls.map(({ name, arguments: args, ...call }) => ({
          ...call,
          function: { name, arguments: args },
        }))
      : [],
  };
}

describe('migrated session is discoverable by agent-core-v2', () => {
  it('computeWorkdirBucket matches v2 encodeWorkDirKey', () => {
    expect(computeWorkdirBucket(WORK_DIR)).toBe(encodeWorkDirKey(WORK_DIR));
  });

  it('v2 authoritative scan finds a migrated session under the same workDir', async () => {
    await migrateFixture('integ-uuid', 'with-tool-calls');

    const sessions = await listSessionsV2(targetHome);
    const migrated = sessions.find((s) => s.id === 'ses_integ-uuid');
    expect(migrated).toBeDefined();
    expect(migrated?.custom?.['imported_from_kimi_cli']).toBe(true);
    expect(migrated?.cwd).toBe(WORK_DIR);
  });

  it('migrated wire history is non-empty', async () => {
    const result = await migrateFixture('tiny-resume', 'tiny-hello-world');

    const wire = await readFile(join(result.targetDir, 'agents', 'main', 'wire.jsonl'), 'utf-8');
    const events = wire
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as { type: string });
    expect(events[0]?.type).toBe('metadata');
    expect(events.filter((e) => e.type === 'context.append_message').length).toBeGreaterThan(0);
  });

  it('v2 summary exposes the migrated title, metadata and message history', async () => {
    const result = await migrateFixture('tiny-resume', 'tiny-hello-world');

    const summary = await readSessionSummaryV2(targetHome, 'ses_tiny-resume');
    expect(summary).toBeDefined();
    expect(summary?.title).toBe('hi');
    expect(summary?.cwd).toBe(WORK_DIR);
    expect(summary?.archived).toBe(false);
    expect(summary?.createdAt).toBeGreaterThan(0);

    const wire = await readFile(join(result.targetDir, 'agents', 'main', 'wire.jsonl'), 'utf-8');
    expect(wire).toContain('hi');
    expect(wire).toContain('Hello! How can I help?');
  });

  it('v2 scan lists a title-only migrated session with its custom title', async () => {
    await migrateFixture('title-only-resume', 'title-only');

    const summary = await readSessionSummaryV2(targetHome, 'ses_title-only-resume');
    expect(summary).toBeDefined();
    expect(summary?.title).toBe('My named session');
  });

  it('migrated wire preserves a legacy todo display', async () => {
    const result = await migrateFixture('todo-display', 'large-100msgs');

    const wire = await readFile(join(result.targetDir, 'agents', 'main', 'wire.jsonl'), 'utf-8');
    expect(wire).toContain('tool_y3SXWWQIUysddnYoklaWhUeE');
    expect(wire).toContain('todo_list');
    expect(wire).toContain('准备测试环境（创建隔离 work-dir）');
    expect(wire).toContain('汇报结论');
  });

  it('turn structure survives v2 session recovery and opens one turn per prompt', async () => {
    const result = await migrateFixture('turn-structure', 'with-tool-calls');

    const wire = await readFile(join(result.targetDir, 'agents', 'main', 'wire.jsonl'), 'utf-8');
    const records = wire
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as { type: string; [key: string]: unknown });

    const restored = await restoreSession(result.targetDir);
    const restoredMessages = restored.input.messages!.map((message) => contextFromHistoryEntry(message));
    const imported = records
      .filter((r) => r.type === 'context.append_message')
      .map((r) => r['message']);
    const stripDisplays = (
      messages: readonly unknown[],
    ): unknown[] =>
      messages.map((m) => {
        const {
          toolCallDisplays: _dropped,
          usage: _usage,
          llmTiming: _llmTiming,
          ...rest
        } = m as Record<string, unknown>;
        return rest;
      });
    expect(stripDisplays(restoredMessages.map(importedMessageShape))).toEqual(stripDisplays(imported));

    const promptCount = records.filter((r) => r.type === 'turn.prompt').length;
    expect(promptCount).toBe(openedTurns(restoredMessages));
    expect(promptCount).toBeGreaterThan(0);
    expect(restored.input.nextTurnId).toBe(promptCount);

    const endedTurnIds = records
      .filter((r) => r.type === 'turn.ended')
      .map((r) => r['turnId'])
      .filter((id): id is number => typeof id === 'number');
    expect(endedTurnIds).toEqual([...endedTurnIds].toSorted((a, b) => a - b));
    expect(new Set(endedTurnIds).size).toBe(endedTurnIds.length);
    expect(Math.max(...endedTurnIds)).toBeLessThan(promptCount);
  });
});

describe('imported external session is discoverable by agent-core-v2', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Fix the login flow' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Running the tests.\n\n[external_agent_tool_call: Bash]\ncommand: npm test\n[/external_agent_tool_call]' }] },
    { role: 'user', content: [{ type: 'text', text: 'Add a regression test' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Added.' }] },
    { role: 'user', content: [{ type: 'text', text: '<EXTERNAL SESSION IMPORTED>\nThe conversation above was imported.' }] },
  ] as const;
  const PROJECT_ID = encodeWorkDirKey('/Users/example/main');
  const write = () => writeImportedSession({
    targetHome,
    projectId: PROJECT_ID,
    projectRoot: '/Users/example/main',
    sessionId: 'ses_example-source',
    workDir: WORK_DIR,
    environmentCwd: WORK_DIR,
    title: 'Fix the login flow',
    lastPrompt: 'Add a regression test',
    updatedAtMs: 1_700_000_000_000,
    messages,
    custom: { imported_from: 'claude-code', imported_source_id: 'example-source' },
  });

  it('lists the session with its title, original time and import metadata', async () => {
    const sessionDir = await write();

    expect(sessionDir).toBe(importedSessionDir(targetHome, PROJECT_ID, 'ses_example-source'));
    expect(await readSessionSummaryV2(targetHome, 'ses_example-source')).toMatchObject({
      projectId: PROJECT_ID,
      title: 'Fix the login flow',
      cwd: WORK_DIR,
      environmentCwd: WORK_DIR,
      lastPrompt: 'Add a regression test',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      archived: false,
      custom: { imported_from: 'claude-code', imported_source_id: 'example-source' },
    });
    expect(await readFile(join(targetHome, 'session_index.jsonl'), 'utf-8')).toContain('"sessionId":"ses_example-source"');
  });

  it('replays the messages unchanged with one restored turn per prompt', async () => {
    const sessionDir = await write();

    const wire = await readFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'), 'utf-8');
    const records = wire
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as { type: string; [key: string]: unknown });
    const restored = await restoreSession(sessionDir);
    const restoredMessages = restored.input.messages!.map((message) => contextFromHistoryEntry(message));
    expect(restoredMessages.map(importedMessageShape)).toEqual(messages.map((message) => ({ ...message, toolCalls: [] })));
    const promptCount = records.filter((r) => r.type === 'turn.prompt').length;
    expect(promptCount).toBe(3);
    expect(openedTurns(restoredMessages)).toBe(promptCount);
    expect(restored.input.nextTurnId).toBe(promptCount);
  });
});
