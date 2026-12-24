import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { AgentToolDecisionContext } from '#/agent/toolExecutor/toolExecutor';
import type { IAgentPermissionGate, ToolAuthorizationRule } from '#/agent/permissionGate/permissionGate';
import type { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import type { IAgentReminderService } from '#/features/reminder/reminderService';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import { AskUserQuestionInputSchema } from '#/features/interaction/tools/ask-user-question/ask-user-question';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { SessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinatorService';
import type { ISessionMetadata, SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import type { ISessionStateService } from '#/session/state/sessionState';
import type { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import {
  AgentProjectContextInjectionService,
  KIMI_PROJECT_CONTEXT_REMINDER_VARIANT,
  truncateMemoryIndex,
} from '#/features/project/projectContextInjection';
import { AgentProjectGuardService } from '#/features/project/projectPermissions';
import type { ISessionProjectService } from '#/features/project/projectSession';
import { buildCoordinatorOpeningMessage, SessionProjectService } from '#/features/project/projectSessionService';
import { ProjectStoreService } from '#/features/project/projectStoreService';
import {
  PROJECT_MEMORY_INDEX_FILE,
  PROJECT_MEMORY_MAX_LINES,
  PROJECT_THREAD_READ_ONLY_LABEL_KEY,
} from '#/features/project/projectTypes';

function createMockLog(): ILogService {
  return {
    _serviceBrand: undefined,
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: () => createMockLog(),
  } as unknown as ILogService;
}

function createMockBootstrap(homeDir: string): IBootstrapService {
  return {
    _serviceBrand: undefined,
    homeDir,
  } as unknown as IBootstrapService;
}

describe('ProjectStoreService', () => {
  let homeDir: string;
  let workspaceDir: string;
  let store: ProjectStoreService;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-project-home-'));
    workspaceDir = await mkdtemp(join(tmpdir(), 'kimi-project-ws-'));
    store = new ProjectStoreService(createMockBootstrap(homeDir), createMockLog());
  });

  afterEach(async () => {
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it('creates, updates, lists, and deletes projects with initialized layout', async () => {
    const events: Array<{ projectId: string; areas: readonly string[] }> = [];
    store.onDidChangeProject((e) => events.push(e));

    const created = await store.create({
      name: 'Alpha Research',
      description: 'Deep architecture notes',
      workspaceId: 'ws_multi_1',
      workspacePath: workspaceDir,
      defaultThreadModel: 'kimi-k2.5',
      defaultThreadThinking: 'high',
      maxConcurrentThreads: 4,
    });

    expect(created.name).toBe('Alpha Research');
    expect(created.description).toBe('Deep architecture notes');
    expect(created.workspaceId).toBe('ws_multi_1');
    expect(created.workspacePath).toBe(workspaceDir);
    expect(created.defaultThreadModel).toBe('kimi-k2.5');
    expect(created.defaultThreadThinking).toBe('high');
    expect(created.maxConcurrentThreads).toBe(4);

    const paths = store.pathsOf(created.id);
    expect((await stat(paths.memoryDir)).isDirectory()).toBe(true);
    expect((await stat(paths.filesDir)).isDirectory()).toBe(true);
    expect((await stat(paths.outputsDir)).isDirectory()).toBe(true);
    expect((await stat(paths.rolesDir)).isDirectory()).toBe(true);
    expect((await stat(paths.memoryIndexFile)).isFile()).toBe(true);

    const updated = await store.update(created.id, {
      name: 'Alpha Research v2',
      description: 'Updated description',
    });
    expect(updated.name).toBe('Alpha Research v2');
    expect(updated.description).toBe('Updated description');

    const listed = await store.list();
    expect(listed.map((p) => p.id)).toEqual([created.id]);

    await store.delete(created.id);
    expect(await store.get(created.id)).toBeUndefined();
    expect(events.some((e) => e.areas.includes('deleted'))).toBe(true);
  });

  it('rejects project creation without an existing local workspace directory', async () => {
    await expect(store.create({ name: 'Missing Workspace', workspacePath: '' })).rejects.toThrow(
      /workspace directory is required/i,
    );
    await expect(
      store.create({ name: 'Nonexistent Workspace', workspacePath: join(homeDir, 'does-not-exist') }),
    ).rejects.toThrow(/does not exist/i);
  });

  it('manages instructions, two-layer memory, and protects MEMORY.md from deletion', async () => {
    const project = await store.create({ name: 'Memory Test', workspacePath: workspaceDir });
    await store.writeInstructions(project.id, 'Always respond in concise Markdown.');
    expect(await store.readInstructions(project.id)).toBe('Always respond in concise Markdown.');

    await store.writeMemory(project.id, 'MEMORY.md', '# Index\n- auth.md: Auth decisions');
    await store.writeMemory(project.id, 'auth', '# Auth\nUse OAuth PKCE.');

    const list = await store.listMemory(project.id, { includeContent: true });
    expect(list.map((m) => m.file)).toEqual([PROJECT_MEMORY_INDEX_FILE, 'auth.md']);
    expect(list[0]?.isIndex).toBe(true);
    expect(list[1]?.content).toContain('OAuth PKCE');

    await expect(store.deleteMemory(project.id, 'MEMORY.md')).rejects.toThrow(/cannot be deleted/i);
    await store.deleteMemory(project.id, 'auth.md');
    const afterDelete = await store.listMemory(project.id);
    expect(afterDelete.map((m) => m.file)).toEqual([PROJECT_MEMORY_INDEX_FILE]);
  });

  it('records pinned context items (file, link, text) without copying files and manages external path access', async () => {
    const externalDir = await mkdtemp(join(tmpdir(), 'kimi-project-ext-'));
    try {
      const project = await store.create({ name: 'Context Test', workspacePath: workspaceDir });
      const wsFilePath = join(workspaceDir, 'README.md');
      await writeFile(wsFilePath, '# Workspace Readme', 'utf8');
      const extFilePath = join(externalDir, 'secret-spec.md');
      await writeFile(extFilePath, '# External Spec', 'utf8');

      const fileItem = await store.addContextItem(project.id, {
        kind: 'file',
        path: wsFilePath,
        note: 'Repo readme',
      });
      expect(fileItem.kind).toBe('file');
      expect(fileItem.name).toBe('README.md');
      expect(fileItem.path).toBe(wsFilePath);

      const linkItem = await store.addContextItem(project.id, {
        kind: 'link',
        path: 'https://platform.moonshot.cn/docs',
        name: 'Moonshot Docs',
      });
      expect(linkItem.kind).toBe('link');
      expect(linkItem.path).toBe('https://platform.moonshot.cn/docs');

      const textItem = await store.addContextItem(project.id, {
        kind: 'text',
        name: 'API Note',
        content: 'Keep latency below 150ms.',
      });
      expect(textItem.kind).toBe('text');
      expect(textItem.content).toBe('Keep latency below 150ms.');

      const beforeGrant = await store.inspectPathAccess(project.id, extFilePath);
      expect(beforeGrant.status).toBe('outside_workspace');
      expect(beforeGrant.readable).toBe(true);

      const afterMeta = await store.grantPathAccess(project.id, extFilePath);
      expect(afterMeta.authorizedPaths).toContain(extFilePath);
      const afterGrant = await store.inspectPathAccess(project.id, extFilePath);
      expect(afterGrant.status).toBe('granted');
      expect(afterGrant.readable).toBe(true);

      const resolvedWs = await store.resolveFileContent(project.id, fileItem.id);
      expect(resolvedWs?.absolutePath).toBe(wsFilePath);
      const resolvedText = await store.resolveFileContent(project.id, textItem.id);
      expect(resolvedText?.textContent).toBe('Keep latency below 150ms.');

      await store.deleteFile(project.id, fileItem.id);
      expect(await readFile(wsFilePath, 'utf8')).toBe('# Workspace Readme');
    } finally {
      await rm(externalDir, { recursive: true, force: true });
    }
  });

  it('lists outputs recursively and resolves output previews safely', async () => {
    const project = await store.create({ name: 'Outputs Test', workspacePath: workspaceDir });
    const paths = store.pathsOf(project.id);
    await mkdir(join(paths.outputsDir, 'charts'), { recursive: true });
    await writeFile(join(paths.outputsDir, 'report.md'), '# Report', 'utf8');
    await writeFile(join(paths.outputsDir, 'charts', 'plot.png'), Buffer.from([1, 2, 3]));

    const outputs = await store.listOutputs(project.id);
    expect(outputs.map((o) => o.path).toSorted()).toEqual(['charts/plot.png', 'report.md']);

    const resolved = await store.resolveFileContent(project.id, 'output:charts/plot.png');
    expect(resolved?.source).toBe('output');
    expect(resolved?.mimeType).toBe('image/png');

    const escaped = await store.resolveFileContent(project.id, 'output:../project.json');
    expect(escaped).toBeUndefined();
  });

  it('manages project custom roles in standard agent markdown format', async () => {
    const project = await store.create({ name: 'Roles Test', workspacePath: workspaceDir });
    const { role } = await store.writeRole(project.id, 'deep-researcher', {
      description: 'Thorough research specialist',
      model: 'kimi-k2.5',
      thinking: 'high',
      disallowedTools: ['Write', 'Edit'],
      prompt: 'Focus on primary sources and write concise findings.',
    });

    expect(role.name).toBe('deep-researcher');
    expect(role.model).toBe('kimi-k2.5');
    expect(role.thinking).toBe('high');
    expect(role.disallowedTools).toEqual(['Write', 'Edit']);

    const listed = await store.listRoles(project.id);
    expect(listed.length).toBe(1);
    expect(listed[0]?.prompt).toContain('primary sources');

    await store.deleteRole(project.id, 'deep-researcher');
    expect(await store.listRoles(project.id)).toEqual([]);
  });
});

describe('AgentProjectGuardService & Project Permissions', () => {
  let homeDir: string;
  let workspaceDir: string;
  let store: ProjectStoreService;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-guard-home-'));
    workspaceDir = await mkdtemp(join(tmpdir(), 'kimi-guard-ws-'));
    store = new ProjectStoreService(createMockBootstrap(homeDir), createMockLog());
  });

  afterEach(async () => {
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  });

  function setupGuard(
    agentId: string,
    projectId: string,
    readOnly = false,
  ): { rule: ToolAuthorizationRule; dispose: () => void } {
    let capturedRule: ToolAuthorizationRule | undefined;
    const permissionGate: IAgentPermissionGate = {
      _serviceBrand: undefined,
      data: () => ({ mode: 'yolo', rules: [] }),
      registerAuthorization: (rule) => {
        capturedRule = rule;
        return { dispose: () => {} };
      },
      registerReviewer: () => ({ dispose: () => {} }),
    };
    const toolApproval: IAgentToolApprovalService = {
      _serviceBrand: undefined,
      resolvePermissionResolution: vi.fn(),
      requestToolApproval: vi.fn(),
      formatDenyMessage: (message) => message,
      formatApprovalRejectionMessage: () => '',
    };
    const sessionMeta: SessionMeta = {
      id: 'sess-1',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      kimiProjectId: projectId,
      agents: readOnly
        ? { [agentId]: { type: 'independent', labels: { [PROJECT_THREAD_READ_ONLY_LABEL_KEY]: 'true' } } }
        : {},
    };
    const sessionState = {
      has: (key: unknown) => key === sessionMetadataDataKey,
      get: (key: unknown) => (key === sessionMetadataDataKey ? sessionMeta : undefined),
    } as unknown as ISessionStateService;
    const sessionMetadata = {
      read: async () => sessionMeta,
    } as unknown as ISessionMetadata;
    const workspaceCtx = {
      workDir: workspaceDir,
      additionalDirs: [],
    } as unknown as ISessionWorkspaceContext;
    const sessionProject: ISessionProjectService = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      projectId,
      paths: store.pathsOf(projectId),
      onDidChangeProjectBinding: new Emitter<string | undefined>().event,
      bindProject: async () => {},
      sync: () => {},
      seedCoordinatorOpeningMessage: async () => false,
    };
    const guard = new AgentProjectGuardService(
      { _serviceBrand: undefined, agentId, agentDir: '', agentScope: '' } as never,
      sessionProject,
      store,
      workspaceCtx,
      sessionState,
      sessionMetadata,
      permissionGate,
      toolApproval,
    );
    return {
      rule: capturedRule!,
      dispose: () => guard.dispose(),
    };
  }

  function makeDecisionContext(toolName: string, path: string): AgentToolDecisionContext {
    return {
      call: { type: 'function', id: 'tc-1', name: toolName, arguments: JSON.stringify({ path }) },
      args: { path },
      prepared: { path },
      context: { origin: 'agent', turnId: 1 },
    } as unknown as AgentToolDecisionContext;
  }

  it('enforces the exact read/write partition matrix for Coordinator and Thread Workers', async () => {
    const project = await store.create({ name: 'Guard Project', workspacePath: workspaceDir });
    const paths = store.pathsOf(project.id);

    const coord = setupGuard(MAIN_AGENT_ID, project.id);
    const worker = setupGuard('thread-1', project.id, false);
    const roWorker = setupGuard('thread-2', project.id, true);

    try {
      expect(await coord.rule(makeDecisionContext('Write', join(paths.memoryDir, 'MEMORY.md')))).toEqual({
        kind: 'approve',
        final: true,
      });
      expect(await coord.rule(makeDecisionContext('Edit', join(paths.outputsDir, 'summary.md')))).toEqual({
        kind: 'approve',
        final: true,
      });
      expect(await coord.rule(makeDecisionContext('Write', join(paths.rolesDir, 'architect.md')))).toEqual({
        kind: 'approve',
        final: true,
      });
      expect((await coord.rule(makeDecisionContext('Write', join(paths.filesDir, 'doc.md'))))?.kind).toBe('deny');
      expect((await coord.rule(makeDecisionContext('Write', paths.instructionsFile)))?.kind).toBe('deny');
      expect((await coord.rule(makeDecisionContext('Write', join(workspaceDir, 'app.ts'))))?.kind).toBe('deny');

      expect(await worker.rule(makeDecisionContext('Write', join(paths.outputsDir, 'out.md')))).toEqual({
        kind: 'approve',
        final: true,
      });
      expect((await worker.rule(makeDecisionContext('Write', join(paths.rolesDir, 'r.md'))))?.kind).toBe('deny');
      expect(await worker.rule(makeDecisionContext('Write', join(workspaceDir, 'app.ts')))).toBeUndefined();

      expect((await roWorker.rule(makeDecisionContext('Write', join(workspaceDir, 'app.ts'))))?.kind).toBe('deny');
      expect(await roWorker.rule(makeDecisionContext('Write', join(paths.outputsDir, 'review.md')))).toEqual({
        kind: 'approve',
        final: true,
      });
    } finally {
      coord.dispose();
      worker.dispose();
      roWorker.dispose();
    }
  });
});

describe('AgentProjectContextInjectionService', () => {
  let homeDir: string;
  let workspaceDir: string;
  let store: ProjectStoreService;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-inject-home-'));
    workspaceDir = await mkdtemp(join(tmpdir(), 'kimi-inject-ws-'));
    store = new ProjectStoreService(createMockBootstrap(homeDir), createMockLog());
  });

  afterEach(async () => {
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it('truncates MEMORY.md at 200 lines / 25KB', () => {
    const manyLines = Array.from({ length: 250 }, (_, i) => `Line ${String(i + 1)}`).join('\n');
    const result = truncateMemoryIndex(manyLines);
    expect(result.truncated).toBe(true);
    expect(result.text.split('\n').length).toBe(PROJECT_MEMORY_MAX_LINES);
  });

  it('injects startup context and append-only <project_updates> deltas across Coordinator and Threads without breaking KV cache', async () => {
    const project = await store.create({
      name: 'Inject Project',
      description: 'Initial desc',
      workspacePath: workspaceDir,
    });
    await store.writeInstructions(project.id, 'Rule 1');
    await store.writeMemory(project.id, 'MEMORY.md', '# Memory Index');
    await store.addContextItem(project.id, {
      kind: 'link',
      path: 'https://example.com/spec',
      name: 'Architecture Spec',
    });

    const providers = new Map<string, ContextInjectionProvider>();
    const makeReminder = (): IAgentReminderService => ({
      _serviceBrand: undefined,
      register: (variant, provider) => {
        providers.set(variant, provider as ContextInjectionProvider);
        return { dispose: () => {} };
      },
      notify: vi.fn(),
    });
    const sessionProject: ISessionProjectService = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      projectId: project.id,
      paths: store.pathsOf(project.id),
      onDidChangeProjectBinding: new Emitter<string | undefined>().event,
      bindProject: async () => {},
      sync: () => {},
      seedCoordinatorOpeningMessage: async () => false,
    };

    const coordSvc = new AgentProjectContextInjectionService(
      { _serviceBrand: undefined, agentId: MAIN_AGENT_ID } as never,
      makeReminder(),
      sessionProject,
      store,
    );
    const coordProvider = providers.get(KIMI_PROJECT_CONTEXT_REMINDER_VARIANT)!;

    const initial = await coordProvider({
      injectedPositions: [],
      lastInjectedAt: null,
      lastInjection: undefined,
      lastDisclosure: undefined,
      isNewTurn: true,
    });
    expect(initial).toBeDefined();
    const initialResult = initial as { content: string; disclosure: unknown };
    expect(initialResult.content).toContain('<project_context>');
    expect(initialResult.content).toContain('Rule 1');
    expect(initialResult.content).toContain('# Memory Index');
    expect(initialResult.content).toContain('<project_pinned_context>');
    expect(initialResult.content).toContain('Architecture Spec');

    const unchanged = await coordProvider({
      injectedPositions: [0],
      lastInjectedAt: 0,
      lastInjection: undefined,
      lastDisclosure: initialResult.disclosure,
      isNewTurn: true,
    });
    expect(unchanged).toBeUndefined();

    await store.writeInstructions(project.id, 'Rule 1 + Rule 2');
    const delta = await coordProvider({
      injectedPositions: [0],
      lastInjectedAt: 0,
      lastInjection: undefined,
      lastDisclosure: initialResult.disclosure,
      isNewTurn: true,
    });
    expect(delta).toBeDefined();
    const deltaResult = delta as { content: string; disclosure: unknown };
    expect(deltaResult.content).toContain('<project_updates>');
    expect(deltaResult.content).toContain('Rule 1 + Rule 2');

    coordSvc.dispose();

    providers.clear();
    const threadSvc = new AgentProjectContextInjectionService(
      { _serviceBrand: undefined, agentId: 'thread-1' } as never,
      makeReminder(),
      sessionProject,
      store,
    );
    const threadProvider = providers.get(KIMI_PROJECT_CONTEXT_REMINDER_VARIANT)!;
    const threadInit = (await threadProvider({
      injectedPositions: [],
      lastInjectedAt: null,
      lastInjection: undefined,
      lastDisclosure: undefined,
      isNewTurn: true,
    })) as { content: string; disclosure: unknown };
    expect(threadInit.content).toContain('Rule 1 + Rule 2');
    expect(threadInit.content).toContain('Architecture Spec');

    await store.addContextItem(project.id, {
      kind: 'text',
      name: 'Shared Snippet',
      content: 'Use semantic CSS tokens only.',
    });
    const threadMidTurn = await threadProvider({
      injectedPositions: [0],
      lastInjectedAt: 0,
      lastInjection: undefined,
      lastDisclosure: threadInit.disclosure,
      isNewTurn: false,
    });
    expect(threadMidTurn).toBeUndefined();

    const threadDelta = (await threadProvider({
      injectedPositions: [0],
      lastInjectedAt: 0,
      lastInjection: undefined,
      lastDisclosure: threadInit.disclosure,
      isNewTurn: true,
    })) as { content: string; disclosure: unknown };
    expect(threadDelta.content).toContain('<project_updates>');
    expect(threadDelta.content).toContain('Shared Snippet');

    await store.writeInstructions(project.id, 'Rule 3');
    const threadAfterCompact = (await threadProvider({
      injectedPositions: [],
      lastInjectedAt: null,
      lastInjection: undefined,
      lastDisclosure: undefined,
      isNewTurn: true,
    })) as { content: string };
    expect(threadAfterCompact.content).toContain('Rule 3');
    threadSvc.dispose();
  });

  it('lists all folders of a multi-folder workspace in project_context without duplicating project dirs', async () => {
    const extraDir = await mkdtemp(join(tmpdir(), 'kimi-inject-extra-'));
    try {
      const project = await store.create({
        name: 'Multi Folder Inject',
        workspaceId: 'ws_multi',
        workspacePath: workspaceDir,
      });
      const paths = store.pathsOf(project.id);
      const providers = new Map<string, ContextInjectionProvider>();
      const reminder: IAgentReminderService = {
        _serviceBrand: undefined,
        register: (variant, provider) => {
          providers.set(variant, provider as ContextInjectionProvider);
          return { dispose: () => {} };
        },
        notify: vi.fn(),
      };
      const sessionProject: ISessionProjectService = {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        projectId: project.id,
        paths,
        onDidChangeProjectBinding: new Emitter<string | undefined>().event,
        bindProject: async () => {},
        sync: () => {},
        seedCoordinatorOpeningMessage: async () => false,
      };
      const workspaceCtx = {
        workDir: workspaceDir,
        additionalDirs: [extraDir, paths.filesDir, paths.memoryDir, paths.outputsDir],
      } as unknown as ISessionWorkspaceContext;
      const svc = new AgentProjectContextInjectionService(
        { _serviceBrand: undefined, agentId: MAIN_AGENT_ID } as never,
        reminder,
        sessionProject,
        store,
        undefined,
        workspaceCtx,
      );
      const provider = providers.get(KIMI_PROJECT_CONTEXT_REMINDER_VARIANT)!;
      const initial = (await provider({
        injectedPositions: [],
        lastInjectedAt: null,
        lastInjection: undefined,
        lastDisclosure: undefined,
        isNewTurn: true,
      })) as { content: string };
      expect(initial.content).toContain('Linked workspace folders:');
      expect(initial.content).toContain(`- Primary: ${workspaceDir}`);
      expect(initial.content).toContain(`- Additional: ${extraDir}`);
      expect(initial.content).not.toContain(`- Additional: ${paths.filesDir}`);
      svc.dispose();
    } finally {
      await rm(extraDir, { recursive: true, force: true });
    }
  });
});

describe('SessionProjectService & AskUserQuestion recommended option', () => {
  let homeDir: string;
  let workspaceDir: string;
  let store: ProjectStoreService;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-sessproj-home-'));
    workspaceDir = await mkdtemp(join(tmpdir(), 'kimi-sessproj-ws-'));
    store = new ProjectStoreService(createMockBootstrap(homeDir), createMockLog());
  });

  afterEach(async () => {
    store.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it('mounts project dirs/env and constrains coordinator and thread permission modes', async () => {
    const project = await store.create({ name: 'Mount Test', workspacePath: workspaceDir });
    const metaEmitter = new Emitter<{ changed: readonly (keyof SessionMeta)[] }>();
    let meta: SessionMeta = {
      id: 's1',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      kimiProjectId: project.id,
    };
    const stateMap = new Map<unknown, unknown>([[sessionMetadataDataKey, meta]]);
    const extraDirsCalls: Array<{ source: string; dirs: readonly string[]; env?: Readonly<Record<string, string>> }> = [];
    const workspaceCtx = {
      workDir: '/tmp/ws',
      additionalDirs: [],
      setExtraDirs: (source: string, dirs: readonly string[], env?: Readonly<Record<string, string>>) => {
        extraDirsCalls.push({ source, dirs, env });
      },
    } as unknown as ISessionWorkspaceContext;
    const seededMessages: unknown[] = [];
    const mockLoop = {
      ready: () => Promise.resolve(),
      snapshot: () => ({ state: 'idle' }),
      history: () => seededMessages,
      initializeHistory: async (msgs: unknown[]) => {
        seededMessages.push(...msgs);
      },
    };
    const mockLifecycle = {
      handleOf: () => ({
        accessor: {
          get: () => mockLoop,
        },
      }),
    };
    const permCoord = new SessionPermissionModeCoordinator();
    const sessionProject = new SessionProjectService(
      {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        effectiveCwd: '/tmp/ws',
        onDidChangeMetadata: metaEmitter.event,
        read: async () => meta,
        update: async (patch: Partial<SessionMeta>) => {
          meta = { ...meta, ...patch };
          stateMap.set(sessionMetadataDataKey, meta);
          metaEmitter.fire({ changed: Object.keys(patch) as (keyof SessionMeta)[] });
        },
      } as unknown as ISessionMetadata,
      {
        has: (key: unknown) => stateMap.has(key),
        get: (key: unknown) => stateMap.get(key),
      } as unknown as ISessionStateService,
      workspaceCtx,
      store,
      mockLifecycle as never,
      createMockLog(),
      permCoord,
    );

    await sessionProject.ready;
    expect(sessionProject.projectId).toBe(project.id);
    expect(extraDirsCalls.at(-1)?.dirs).toEqual([
      store.pathsOf(project.id).filesDir,
      store.pathsOf(project.id).memoryDir,
      store.pathsOf(project.id).outputsDir,
      store.pathsOf(project.id).rolesDir,
    ]);
    expect(extraDirsCalls.at(-1)?.env?.['KIMI_PROJECT_ID']).toBe(project.id);
    expect(extraDirsCalls.at(-1)?.env?.['KIMI_PROJECT_ROLES']).toBe(store.pathsOf(project.id).rolesDir);

    const seeded = await sessionProject.seedCoordinatorOpeningMessage({ locale: 'zh-CN' });
    expect(seeded).toBe(true);
    expect(seededMessages.length).toBe(1);
    const seededText = (seededMessages[0] as { content: Array<{ text: string }> }).content[0]!.text;
    expect(seededText).toBe(buildCoordinatorOpeningMessage(await store.getSnapshot(project.id) as never, 'zh-CN'));
    expect(seededText.startsWith('欢迎来到项目 **Mount Test**')).toBe(true);
    const seededAgain = await sessionProject.seedCoordinatorOpeningMessage({ locale: 'zh-CN' });
    expect(seededAgain).toBe(false);

    const coordConstraint = permCoord.constraintFor({
      agentId: MAIN_AGENT_ID,
      profileName: 'default',
      setMode: () => {},
    });
    expect(coordConstraint?.allowedModes).toEqual(['yolo', 'auto']);
    expect(coordConstraint?.fallbackMode).toBe('yolo');

    const threadConstraint = permCoord.constraintFor({
      agentId: 'thread-1',
      profileName: 'project-thread',
      setMode: () => {},
    });
    expect(threadConstraint?.allowedModes).toEqual(['yolo']);

    const threadSetMode = vi.fn();
    permCoord.join({ agentId: 'thread-1', profileName: 'project-thread', setMode: threadSetMode });
    permCoord.broadcast('auto');
    expect(threadSetMode).not.toHaveBeenCalled();

    sessionProject.dispose();
    permCoord.dispose();
  });

  it('accepts optional recommended flag on AskUserQuestion options', () => {
    const parsed = AskUserQuestionInputSchema.parse({
      questions: [
        {
          question: 'Which approach should we take?',
          header: 'Approach',
          options: [
            { label: 'Option A', description: 'Fast and clean', recommended: true },
            { label: 'Option B', description: 'More flexible' },
          ],
          multi_select: false,
        },
      ],
    });
    expect(parsed.questions[0]?.options[0]?.recommended).toBe(true);
    expect(parsed.questions[0]?.options[1]?.recommended).toBeUndefined();
  });
});
