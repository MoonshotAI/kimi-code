import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { type TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { expect, test as base, vi } from 'vitest';

import '#/index';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import type { VisibilityClientKind } from '#/app/clientKind/clientKind';
import { IConfigService, ConfigTarget } from '#/app/config/config';
import { IProjectService } from '#/app/project/project';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { ensureMainAgent } from '#/session/agentLifecycle/mainAgent';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { CronHistoryIncompleteError, ICronReadModel } from '#/features/cron/cronReadModel';
import { IAgentCronService } from '#/features/cron/cronService';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { SessionErrors } from '#/session/errors';
import { IWireService } from '#/wire/wire';
import { createTestAgent } from '../../harness';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';
import { stubClientIdentity } from '../../app/bootstrap/stubs';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { drainLogCloses } from '#/_base/log/logService';

async function fixture(home: TestHome) {
  const { app } = bootstrap({ homeDir: home.dataDir, osHomeDir: home.home, clientIdentity: stubClientIdentity },
    logSeed(resolveLoggingConfig({ homeDir: home.dataDir, env: { KIMI_LOG_LEVEL: 'off' } })));
  const projects = app.accessor.get(IProjectService);
  const project = await projects.create({ root: home.workspace });
  const sessions = app.accessor.get(ISessionManager);
  const logs = app.accessor.get(IAppendLogStore);
  const reader = app.accessor.get(ICronReadModel);
  const index = app.accessor.get(ISessionIndex);
  const scope = (id: string) => `sessions/${project.id}/${id}/agents/main`;
  return {
    project, projects, sessions, reader, index, config: app.accessor.get(IConfigService), aliases: app.accessor.get(IProjectAliases),
    query: { workspaceId: project.id }, workDir: home.workspace,
    file: (id: string) => join(home.dataDir, scope(id), AGENT_WIRE_RECORD_KEY),
    async seed(sessionId: string, clientKind?: VisibilityClientKind) {
      await sessions.create({ workspaceId: project.id, workDir: home.workspace, sessionId, clientKind, ensureMainAgent: false });
      await sessions.close(sessionId);
      return { workspaceId: project.id, sessionId, taskId: 'task' };
    },
    async append(id: string, record: WireRecord) {
      logs.append(scope(id), AGENT_WIRE_RECORD_KEY, record);
      await logs.flushLog(scope(id), AGENT_WIRE_RECORD_KEY);
    },
    async dispose() {
      app.dispose();
      await app.instantiation.disposeAsync();
      await drainAppendLogRetirements();
      await drainSessionIndexMirror();
      await drainQueryStoreDisposals();
      await drainSessionMetadataWrites();
      await drainLogCloses();
    },
  };
}

const test = base.extend<HomeFixtures & { host: Awaited<ReturnType<typeof fixture>> }>({
  ...homeFixtures(),
  host: async ({ testHome }, use) => {
    const host = await fixture(testHome);
    try {
      await use(host);
    } finally {
      await host.dispose();
    }
  },
});

function add(id = 'task', createdAt = 100) {
  return { type: 'cron.add', task: { id, createdAt, cron: '* * * * *', prompt: 'report' } };
}

test('lists dormant sessions without materializing main agents', async ({ host }) => {
  const ref = await host.seed('a');
  await host.seed('b');
  await host.sessions.archive('b');
  await host.append('a', add());
  await host.append('b', add());
  const listRecent = host.index.listRecent.bind(host.index);
  vi.spyOn(host.index, 'listRecent').mockImplementation(query => listRecent({ ...query, limit: 1 }));
  const resume = vi.spyOn(host.sessions, 'resume');
  const first = await host.reader.listTasks({ ...host.query, limit: 1 });
  const second = await host.reader.listTasks({ ...host.query, before: first.nextCursor });
  expect([...first.items, ...second.items].map(task => task.sessionId)).toEqual(['a', 'b']);
  expect(second.nextCursor).toBeUndefined();
  expect(await host.reader.getTask(ref)).toMatchObject({ runCondition: 'unloaded', historyIncomplete: false, latestExecution: undefined });
  expect(resume).not.toHaveBeenCalled();
  expect(host.sessions.list()).toHaveLength(0);
  await expect(host.reader.listExecutions({ ...ref, before: first.nextCursor })).rejects.toThrow(/cursor/i);
  await host.projects.delete(host.project.id);
  expect((await host.reader.listTasks(host.query)).items).toEqual([]);
  expect(await host.reader.getTask(ref)).toBeUndefined();
  expect(await readFile(host.file('a'), 'utf8')).toContain('report');
});

test('retains non-undoable cron state after undo and clears inherited history on fork', async ({ host }) => {
  const ref = await host.seed('a');
  await host.append('a', add());
  await host.append('a', { type: 'agent.switched', reason: 'undo', branch: 'undo', base: { branch: 'main', line: 0 } });
  expect(await host.reader.getTask(ref)).toMatchObject({ taskId: 'task' });
  await host.append('a', { type: 'forked', agentId: 'main' });
  await host.append('a', add('child'));
  expect((await host.reader.listTasks(host.query)).items.map(item => item.taskId)).toEqual(['child']);
});

test('invalidates a cache after a wire append and an equal-length external rewrite', async ({ host }) => {
  const ref = await host.seed('a');
  await host.append('a', add());
  expect(await host.reader.getTask(ref)).toMatchObject({ planState: 'active' });
  await host.append('a', { type: 'cron.delete', ids: ['task'] });
  expect(await host.reader.getTask(ref)).toMatchObject({ planState: 'legacy_ended', historyIncomplete: true });
  const wire = await readFile(host.file('a'), 'utf8');
  await writeFile(host.file('a'), wire.replace('report', 'review'));
  expect(await host.reader.getTask(ref)).toMatchObject({ task: { prompt: 'review' } });
});

test('reports an unreadable session without hiding other tasks or leaking hidden sessions', async ({ host }) => {
  const ref = await host.seed('bad', 'cli');
  await host.seed('good', 'desktop');
  await host.append('bad', add());
  await host.append('good', add());
  await host.reader.getTask(ref);
  await appendFile(host.file('bad'), '{"truncated"');
  const partial = await host.reader.listTasks(host.query, 'desktop');
  expect(partial.incompleteSessionIds).toEqual([]);
  expect(partial.items.map(item => item.sessionId)).toEqual(['good']);
  expect(await host.reader.getTask(ref, 'desktop')).toBeUndefined();
  expect((await host.reader.listTasks(host.query, 'cli')).incompleteSessionIds).toEqual(['bad']);
  expect((await host.reader.listTasks(host.query, 'cli')).items.map(item => item.sessionId)).toEqual(['good']);
  expect((await host.reader.listTasks(host.query, 'acp')).incompleteSessionIds).toEqual([]);
  await expect(host.reader.getTask(ref)).rejects.toThrow(/incomplete/i);
  await expect(host.reader.getExecution({ ...ref, executionId: 'run' })).rejects.toThrow(/incomplete/i);
  expect(await readFile(host.file('bad'), 'utf8')).toMatch(/\{"truncated"$/);
  await writeFile(host.file('bad'), '{"type":"metadata","protocol_version":"999","min_protocol_version":"999","created_at":0}\n');
  expect((await host.reader.listExecutions(ref)).incompleteSessionIds).toEqual(['bad']);
});

test('scopes execution details and keyset pagination to their task and workspace', async ({ host }) => {
  const ref = await host.seed('a');
  await host.append('a', add());
  for (const executionId of ['a', 'b', 'c']) {
    await host.append('a', { type: 'cron.execution_queued', taskId: 'task', trigger: 'manual', executionId,
      idempotencyKey: executionId, promptId: executionId, requestedAt: executionId === 'c' ? 2 : 1 });
  }
  const first = await host.reader.listExecutions({ ...ref, limit: 2 });
  expect(first.items.map(item => item.executionId)).toEqual(['c', 'a']);
  expect((await host.reader.listExecutions({ ...ref, before: first.nextCursor })).items.map(item => item.executionId)).toEqual(['b']);
  expect((await host.reader.getTask(ref))?.latestExecution?.executionId).toBe('c');
  expect(await host.reader.getExecution({ ...ref, taskId: 'other', executionId: 'b' })).toBeUndefined();
  await expect(host.reader.listExecutions({ ...ref, taskId: 'other', before: first.nextCursor })).rejects.toThrow(/cursor/i);
});

test('requires registered alias membership on every page and detail read', async ({ host }) => {
  const ref = await host.seed('a');
  await host.append('a', add());
  const alias = { ...ref, workspaceId: 'old-alias' };
  vi.spyOn(host.aliases, 'resolveAliasIds').mockResolvedValue([host.project.id, alias.workspaceId]);
  expect(await host.reader.getTask(alias)).toMatchObject(alias);
  expect((await host.reader.listTasks(alias)).items).toHaveLength(1);
  expect(await host.reader.getTask({ ...ref, workspaceId: 'other' })).toBeUndefined();
  await host.sessions.delete('a');
  expect(await host.reader.getTask(alias)).toBeUndefined();
});

test('preserves a known gap in execution history after a later recorded run', async ({ host }) => {
  const ref = await host.seed('a');
  await host.append('a', add());
  await host.append('a', { type: 'cron.cursor', id: 'task', lastFiredAt: 500 });
  await host.append('a', { type: 'cron.execution_queued', taskId: 'task', trigger: 'manual',
    executionId: 'new', idempotencyKey: 'new', promptId: 'new', requestedAt: 501 });
  expect(await host.reader.getTask(ref)).toMatchObject({ historyIncomplete: true, latestExecution: { executionId: 'new' } });
});

test('pages tasks with bounded sizes without creating a main agent in a loaded session', async ({ host }) => {
  const sessionId = 'parked';
  const session = await host.sessions.create({ ...host.query, workDir: host.workDir, sessionId, ensureMainAgent: false });
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  const mainCreated = vi.fn();
  const listener = lifecycle.onDidCreateScope(mainCreated);
  try {
    for (let i = 0; i < 101; i++) await host.append(sessionId, add(String(i), i));
    const first = await host.reader.listTasks(host.query);
    expect(first.items).toHaveLength(50);
    expect(first.items[0]).toMatchObject({ taskId: '100', runCondition: 'unloaded' });
    const second = await host.reader.listTasks({ ...host.query, before: first.nextCursor, limit: 1000 });
    expect(second.items).toHaveLength(51);
    expect(new Set([...first.items, ...second.items].map(item => item.taskId)).size).toBe(101);
    expect((await host.reader.listTasks({ ...host.query, limit: 101 })).items).toHaveLength(100);
    expect(lifecycle.handleOf(MAIN_AGENT_ID)).toBeUndefined();
    expect(mainCreated).not.toHaveBeenCalled();
  } finally {
    listener.dispose();
  }
});

for (const corrupt of [false, true]) {
  test(`keeps the active session write gate stale after inspecting an external append (corrupt=${corrupt})`, async ({ host }) => {
    const sessionId = 'active';
    const session = await host.sessions.create({ ...host.query, workDir: host.workDir, sessionId, ensureMainAgent: true });
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    const wire = agent.accessor.get(IWireService);
    const gate = session.accessor.get(ISessionRunGate);
    await wire.flush();
    wire.readRestoreChains();
    expect(wire.externallyModified()).toBe(false);
    await appendFile(host.file(sessionId), corrupt ? '{truncated' : JSON.stringify(add()) + '\n');
    expect(wire.externallyModified()).toBe(true);
    const page = await host.reader.listTasks(host.query);
    expect(page.incompleteSessionIds).toEqual(corrupt ? [sessionId] : []);
    expect(wire.externallyModified()).toBe(true);
    expect(() => gate.acquire()).toThrow(expect.objectContaining({ code: SessionErrors.codes.SESSION_STALE }));
  });
}

for (const [label, fork, accepted] of [
  ['legacy', { type: 'forked' }, true],
  ['main', { type: 'forked', agentId: MAIN_AGENT_ID }, true],
  ['another agent', { type: 'forked', agentId: 'other' }, false],
  ['malformed', { type: 'forked', agentId: null }, false],
] as const) {
  test(`checks ${label} fork scope before clearing the main journal`, async ({ host }) => {
    const ref = await host.seed('main-session');
    const records = [add(), fork];
    for (const record of records) await host.append(ref.sessionId, record);
    const agent = createTestAgent();
    try {
      await agent.open();
      const cron = agent.get(IAgentCronService);
      await agent.restore(records);
      expect(cron.list().map(task => task.id)).toEqual(accepted ? [] : ['task']);
      const page = await host.reader.listTasks(host.query);
      expect(page.incompleteSessionIds).toEqual(accepted ? [] : [ref.sessionId]);
      const [detail] = await Promise.allSettled([host.reader.getTask(ref)]);
      const incomplete = { status: 'rejected', reason: expect.any(CronHistoryIncompleteError) };
      expect(detail).toEqual(accepted ? { status: 'fulfilled', value: undefined } : incomplete);
    } finally {
      await agent.dispose();
    }
  });
}

test('reports whether the original agent is loaded even when scheduling is disabled', async ({ host }) => {
  const ref = await host.seed('source');
  await host.append('source', add());
  await host.config.set('cron', { disabled: true }, ConfigTarget.Memory);
  expect(await host.reader.getTask(ref)).toMatchObject({ runCondition: 'disabled', sourceLoaded: false });
  const session = await host.sessions.resume(ref.sessionId);
  await ensureMainAgent(session!);
  expect(await host.reader.getTask(ref)).toMatchObject({ runCondition: 'disabled', sourceLoaded: true });
});

test('reads the host expiry rule for cold one-time and recurring plans', async ({ host }) => {
  const ref = await host.seed('source');
  await host.append('source', add());
  const single = add('once');
  await host.append('source', { ...single, task: { ...single.task, recurring: false } });
  expect(await host.reader.getTask(ref)).toMatchObject({ staleThresholdAt: 604800100 });
  expect(await host.reader.getTask({ ...ref, taskId: 'once' })).toMatchObject({ staleThresholdAt: null });
  await host.config.set('cron', { noStale: true }, ConfigTarget.Memory);
  expect(await host.reader.getTask(ref)).toMatchObject({ staleThresholdAt: null });
  expect(host.sessions.list()).toHaveLength(0);
});

test('projects pending work independently of the latest summary when request times tie or move backwards', async ({ host }) => {
  const ref = await host.seed('source');
  await host.append('source', add());
  await host.append('source', add('available'));
  for (const executionId of ['a', 'b']) {
    await host.append('source', { type: 'cron.execution_queued', taskId: 'task', trigger: 'manual', executionId,
      idempotencyKey: executionId, promptId: executionId, requestedAt: 500 });
    if (executionId === 'a') await host.append('source', { type: 'cron.execution_finished', executionId, state: 'finished', finishedAt: 501 });
  }
  expect(await host.reader.getTask(ref)).toMatchObject({ latestExecution: { executionId: 'a', state: 'finished' }, hasUnresolvedExecution: true });
  expect(await host.reader.getTask({ ...ref, taskId: 'available' })).toMatchObject({ hasUnresolvedExecution: false });
  await host.append('source', { type: 'cron.execution_finished', executionId: 'b', state: 'finished', finishedAt: 502 });
  expect(await host.reader.getTask(ref)).toMatchObject({ hasUnresolvedExecution: false });
  await host.append('source', { type: 'cron.execution_queued', taskId: 'task', trigger: 'manual', executionId: 'c',
    idempotencyKey: 'c', promptId: 'c', requestedAt: 499 });
  expect(await host.reader.getTask(ref)).toMatchObject({ latestExecution: { executionId: 'a' }, hasUnresolvedExecution: true });
  await host.append('source', { type: 'cron.execution_finished', executionId: 'c', state: 'needs_review', finishedAt: 503 });
  const page = await host.reader.listTasks(host.query);
  expect(page.items.find(row => row.taskId === ref.taskId)).toMatchObject({ latestExecution: { executionId: 'a' }, hasUnresolvedExecution: true });
});

test('reads a dormant source by its persisted workspace when it records a Windows environment directory', async ({ host }) => {
  const sessionId = 'windows-source';
  const cwd = String.raw`C:\Example Workspace\报价`;
  const session = await host.sessions.create({ ...host.query, workDir: host.workDir, sessionId, ensureMainAgent: false });
  await session.accessor.get(ISessionMetadata).update({ cwd, environmentCwd: cwd, environmentId: 'windows-source-environment' });
  await host.sessions.close(sessionId);
  await host.append(sessionId, add());
  expect(await host.index.get(sessionId)).toMatchObject({ workspaceId: host.project.id, cwd, environmentCwd: cwd });
  const resume = vi.spyOn(host.sessions, 'resume');
  expect((await host.reader.listTasks(host.query)).items).toMatchObject([{ workspaceId: host.project.id, sessionId, taskId: 'task', sourceLoaded: false }]);
  expect(await host.reader.getTask({ ...host.query, sessionId, taskId: 'task' })).toMatchObject({ runCondition: 'unloaded' });
  expect(await host.reader.getTask({ workspaceId: cwd, sessionId, taskId: 'task' })).toBeUndefined();
  expect(resume).not.toHaveBeenCalled();
});
