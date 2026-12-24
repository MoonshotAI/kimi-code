import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { dirname, join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { AgentPermissionGate } from '#/agent/permissionGate/permissionGateService';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { AgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicyService';
import type { PermissionMode, PermissionPolicyContext } from '#/agent/permissionPolicy/types';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IBashParserService } from '#/app/bashParser/bashParser';
import { BashParserService } from '#/app/bashParser/bashParserService';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IGitService } from '#/app/git/git';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import {
  AgentProjectGuardService,
  IAgentProjectGuardService,
} from '#/features/project/projectPermissions';
import { ISessionProjectService } from '#/features/project/projectSession';
import { IProjectStoreService } from '#/features/project/projectStore';
import { ProjectStoreService } from '#/features/project/projectStoreService';
import {
  PROJECT_THREAD_READ_ONLY_LABEL_KEY,
  type ProjectDirectoryPaths,
  type ProjectThreadRecord,
} from '#/features/project/projectTypes';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentLabels } from '#/session/agentLifecycle/subagentMetadata';
import {
  type AgentMeta,
  ISessionMetadata,
  type SessionMeta,
} from '#/session/sessionMetadata/sessionMetadata';
import { sessionMetadataDataKey } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { ToolAccesses } from '#/tool/toolContract';

import { stubPermissionModeService } from '../../agent/permissionMode/stubs';
import { stubToolExecutorEvents } from '../../agent/toolExecutor/stubs';
import { recordingTelemetry } from '../../app/telemetry/stubs';

const WRITABLE = 'thread-writable';
const READ_ONLY = 'thread-read-only';
const IN_WORKTREE = 'thread-in-worktree';
const READ_ONLY_CHILD = 'child-of-read-only';
const READ_ONLY_GRANDCHILD = 'grandchild-of-read-only';
const WORKTREE_CHILD = 'child-of-worktree';
const LABEL_ONLY = 'thread-known-by-label-only';

describe('project permissions through the real policy chain', () => {
  let root: string;
  let homeDir: string;
  let mainFolder: string;
  let worktree: string;
  let paths: ProjectDirectoryPaths;
  let store: ProjectStoreService;
  let threads: Map<string, ProjectThreadRecord>;
  let disposables: DisposableStore;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'kimi-project-guard-')));
    homeDir = join(root, 'home');
    mainFolder = join(root, 'main');
    worktree = join(homeDir, 'worktrees', 'repo', 'one');
    await mkdir(join(homeDir, 'approvals', 'projects'), { recursive: true });
    await mkdir(join(worktree, 'src', 'approvals'), { recursive: true });
    await mkdir(mainFolder, { recursive: true });
    await writeFile(join(mainFolder, 'app.ts'), 'export {};\n');
    const log = { _serviceBrand: undefined, warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    store = new ProjectStoreService(
      { _serviceBrand: undefined, homeDir, osHomeDir: root } as unknown as IBootstrapService,
      log as unknown as ILogService,
    );
    const project = await store.create({ name: 'Guard', workspacePath: mainFolder });
    paths = store.pathsOf(project.id);
    threads = new Map([
      thread(WRITABLE, {}),
      thread(READ_ONLY, { readOnly: true }),
      thread(IN_WORKTREE, {
        workspace: {
          kind: 'worktree',
          worktreeId: 'wt-1',
          path: worktree,
          branch: 'kimi/one',
          baseRef: 'main',
          baseCommit: 'abc',
          link: 'attached',
        },
      }),
    ]);
    disposables = new DisposableStore();
  });

  afterEach(async () => {
    disposables.dispose();
    store.dispose();
    await rm(root, { recursive: true, force: true });
  });

  function thread(
    id: string,
    patch: Partial<ProjectThreadRecord>,
  ): [string, ProjectThreadRecord] {
    return [id, { id, title: id, brief: 'b', status: 'working', createdAt: 1, updatedAt: 1, ...patch }];
  }

  const agents: Record<string, AgentMeta> = {
    [MAIN_AGENT_ID]: { type: 'main' },
    [WRITABLE]: { type: 'independent', parentAgentId: null },
    [READ_ONLY]: { type: 'independent', parentAgentId: null },
    [IN_WORKTREE]: { type: 'independent', parentAgentId: null },
    [LABEL_ONLY]: {
      type: 'independent',
      parentAgentId: null,
      labels: { [PROJECT_THREAD_READ_ONLY_LABEL_KEY]: 'true' },
    },
    [READ_ONLY_CHILD]: { type: 'sub', labels: subagentLabels(READ_ONLY) },
    [READ_ONLY_GRANDCHILD]: { type: 'sub', labels: subagentLabels(READ_ONLY_CHILD) },
    [WORKTREE_CHILD]: { type: 'sub', labels: subagentLabels(IN_WORKTREE) },
  };

  function chainOf(
    agentId: string,
    opts: { readonly mode?: PermissionMode; readonly projectId?: string | null } = {},
  ): (context: PermissionPolicyContext) => Promise<string> {
    const events = stubToolExecutorEvents();
    let asked = false;
    const sessionMeta = { id: 's', createdAt: 1, updatedAt: 1, archived: false, agents } as unknown as SessionMeta;
    const projectId = opts.projectId === null ? undefined : nodePath.basename(paths.rootDir);
    const ix = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.defineInstance(
          IAgentPermissionModeService,
          stubPermissionModeService(() => opts.mode ?? 'yolo'),
        );
        reg.definePartialInstance(IBootstrapService, {
          homeDir,
          osHomeDir: root,
          args: { requestHeaders: {}, nonInteractive: false },
        });
        reg.definePartialInstance(IConfigService, {
          get: (() => undefined) as IConfigService['get'],
          onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
        });
        reg.defineInstance(
          IAgentScopeContext,
          makeAgentScopeContext({ agentId, agentScope: '', meta: agents[agentId] }),
        );
        reg.definePartialInstance(IAgentPermissionRulesService, {
          rules: [],
          sessionApprovalRulePatterns: [],
          recordApprovalResult: () => {},
        });
        reg.definePartialInstance(ISessionWorkspaceContext, {
          workDir: mainFolder,
          additionalDirs: [],
        });
        reg.definePartialInstance(IHostEnvironment, { pathClass: 'posix', homeDir: root });
        reg.definePartialInstance(IAgentEnvironmentService, {
          acquire: () => ({
            track: (resource) => resource,
            environment: {
              identity: { environmentId: 'local', generation: 'test' },
              capabilities: new Set(),
              status: 'ready',
              onDidChangeStatus: () => ({ dispose: () => {} }),
              dispose: () => {},
              host: { pathClass: 'posix', homeDir: root } as never,
              path: {
                separator: '/',
                delimiter: ':',
                isAbsolute: nodePath.isAbsolute,
                join: nodePath.join,
                relative: nodePath.relative,
                resolve: nodePath.resolve,
                basename: (path: string) => nodePath.basename(path),
                dirname: nodePath.dirname,
              },
              workspace: { mapRoots: (roots) => roots },
              fs: new HostFileSystem(),
            },
            dispose: () => {},
          }),
        });
        reg.defineInstance(ITelemetryService, recordingTelemetry([]));
        reg.definePartialInstance(IAgentToolApprovalService, {
          formatDenyMessage: (message) => message,
          resolvePermissionResolution: async (result) =>
            result.kind === 'deny'
              ? { kind: 'deny', result: { output: result.message ?? 'denied', isError: true } }
              : undefined,
          requestToolApproval: async () => {
            asked = true;
            return undefined;
          },
        });
        reg.defineInstance(IAgentToolExecutorService, events.executor);
        reg.definePartialInstance(IGitService, { findWorkTree: async () => null });
        reg.define(IBashParserService, BashParserService);
        reg.definePartialInstance(IManagedPolicyService, { managedRules: [] });
        reg.define(IAgentPermissionPolicyService, AgentPermissionPolicyService);
        reg.define(IAgentPermissionGate, AgentPermissionGate);
        reg.defineInstance(IProjectStoreService, store);
        reg.definePartialInstance(ISessionProjectService, {
          ready: Promise.resolve(),
          projectId,
          paths: projectId === undefined ? undefined : paths,
          onDidChangeProjectBinding: new Emitter<string | undefined>().event,
        });
        reg.definePartialInstance(ISessionThreadsService, {
          get: async (id) => threads.get(id),
        });
        reg.definePartialInstance(ISessionStateService, {
          has: ((key: unknown) => key === sessionMetadataDataKey) as ISessionStateService['has'],
          get: (() => sessionMeta) as ISessionStateService['get'],
        });
        reg.definePartialInstance(ISessionMetadata, { read: async () => sessionMeta });
        reg.define(IAgentProjectGuardService, AgentProjectGuardService);
      },
    });
    ix.get(IAgentPermissionGate);
    ix.get(IAgentProjectGuardService);
    return async (context) => {
      asked = false;
      const decision = await events.fireBeforeExecute(context);
      if (decision?.kind === 'deny') {
        return typeof decision.result.output === 'string' ? decision.result.output : 'denied';
      }
      return asked ? 'asked' : 'allowed';
    };
  }

  function file(tool: 'Write' | 'Edit' | 'Read' | 'Glob' | 'Grep' | 'ReadMediaFile', path: string) {
    const access = tool === 'Write'
      ? ToolAccesses.writeFile(path)
      : tool === 'Edit'
        ? ToolAccesses.readWriteFile(path)
        : tool === 'Glob' || tool === 'Grep'
          ? ToolAccesses.searchTree(path)
          : ToolAccesses.readFile(path);
    return call(tool, tool === 'Glob' || tool === 'Grep' ? { pattern: '*', path } : { path }, {
      accesses: access,
      path,
    });
  }

  function bash(command: string, cwd?: string): PermissionPolicyContext {
    return call('Bash', { command, ...(cwd === undefined ? {} : { cwd }) });
  }

  function call(
    name: string,
    args: Record<string, unknown>,
    prepared: Record<string, unknown> = {},
    origin: PermissionPolicyContext['origin'] = 'loop',
  ): PermissionPolicyContext {
    return {
      origin,
      turnId: 1,
      signal: new AbortController().signal,
      toolCall: { type: 'function', id: `call_${name}`, name, arguments: JSON.stringify(args) },
      args,
      execution: { approvalRule: name, ...prepared },
    };
  }

  describe.each([
    ['the thread', READ_ONLY],
    ['its subagent', READ_ONLY_CHILD],
    ['a subagent of its subagent', READ_ONLY_GRANDCHILD],
    ['a thread without a record yet', LABEL_ONLY],
  ])('read-only: %s', (_label, agentId) => {
    it('may only read the main folder', async () => {
      const decide = chainOf(agentId);
      expect(await decide(file('Read', join(mainFolder, 'app.ts')))).toBe('allowed');
      expect(await decide(file('Write', join(mainFolder, 'new.ts')))).toContain('read-only');
      expect(await decide(file('Edit', join(mainFolder, 'app.ts')))).toContain('read-only');
      expect(await decide(call('NotebookEdit', { path: join(mainFolder, 'n.ipynb') }))).toContain('read-only');
    });

    it.each([
      ['ls', 'allowed'],
      ['ls -la && git status', 'allowed'],
      ['cat app.ts | wc -l', 'allowed'],
      ['git log --oneline', 'allowed'],
      ['echo x > f', 'This thread is read-only.'],
      ['cat app.ts >> copy.ts', 'This thread is read-only.'],
      ['git commit -am wip', 'This thread is read-only.'],
      ['git checkout -b other', 'This thread is read-only.'],
      ['touch f', 'This thread is read-only.'],
      ['ls; rm app.ts', 'This thread is read-only.'],
      ['ls $(rm app.ts)', 'This thread is read-only.'],
      ['find . -name "*.ts" -delete', 'This thread is read-only.'],
      ['sed -i s/a/b/ app.ts', 'This thread is read-only.'],
      ['node -e "require(\'fs\').writeFileSync(\'f\',\'\')"', 'This thread is read-only.'],
    ])('Bash `%s`: %s', async (command, expected) => {
      expect(await chainOf(agentId)(bash(command))).toContain(expected);
    });

    it('runs MCP tools only when their server marks them read-only', async () => {
      const decide = chainOf(agentId);
      expect(await decide(call('mcp__files__write', {}))).toContain('read-only');
      expect(await decide(call('mcp__files__read', {}, { readOnlyHint: true }))).toBe('allowed');
    });

    it('may use the built-in browser, but not to reach the approvals folder', async () => {
      const decide = chainOf(agentId);
      const browser = 'mcp__desktop_browser__run';
      expect(
        await decide(call(browser, { operation: 'tab.navigate', tabId: 't', url: 'https://example.com' })),
      ).toBe('allowed');
      expect(
        await decide(
          call(browser, {
            operation: 'page.dialog.respond',
            files: [join(homeDir, 'approvals', 'projects', 'p', 'setup.sh')],
          }),
        ),
      ).toContain('approvals');
    });

    it('may still write notes and deliverables', async () => {
      const decide = chainOf(agentId);
      expect(await decide(file('Write', join(paths.memoryDir, 'note.md')))).toBe('allowed');
      expect(await decide(file('Edit', join(paths.outputsDir, 'report.md')))).toBe('allowed');
    });
  });

  it('follows a change of read-only on a live thread at the next call, both ways', async () => {
    const decide = chainOf(WRITABLE);
    const write = file('Write', join(mainFolder, 'new.ts'));
    expect(await decide(write)).toBe('allowed');
    threads.set(...thread(WRITABLE, { readOnly: true }));
    expect(await decide(write)).toContain('read-only');
    expect(await decide(bash('touch f'))).toContain('read-only');
    threads.set(...thread(WRITABLE, { readOnly: false }));
    expect(await decide(write)).toBe('allowed');
    expect(await decide(bash('touch f'))).toBe('allowed');
  });

  it('lets the record win over an old read-only label', async () => {
    threads.set(...thread(LABEL_ONLY, { readOnly: false }));
    expect(await chainOf(LABEL_ONLY)(file('Write', join(mainFolder, 'new.ts')))).toBe('allowed');
  });

  describe.each([
    ['coordinator', MAIN_AGENT_ID],
    ['thread', WRITABLE],
    ['read-only thread', READ_ONLY],
    ['worktree thread', IN_WORKTREE],
    ['subagent', WORKTREE_CHILD],
  ])('the approvals folder is closed to the %s', (_label, agentId) => {
    it('for every tool with a path', async () => {
      const decide = chainOf(agentId);
      const target = join(homeDir, 'approvals', 'projects', 'p', 'setup.sh');
      for (const tool of ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'ReadMediaFile'] as const) {
        expect(await decide(file(tool, target)), tool).toContain('approvals');
      }
      expect(await decide(file('Write', join(homeDir, 'Approvals', 'x')))).toContain('approvals');
      expect(await decide(file('Glob', join(homeDir, 'approvals')))).toContain('approvals');
      expect(await decide(call('mcp__files__read', { file: target }, { readOnlyHint: true }))).toContain('approvals');
    });

    it('through a symbolic link', async () => {
      await symlink(join(homeDir, 'approvals'), join(paths.memoryDir, 'link'));
      expect(await chainOf(agentId)(file('Write', join(paths.memoryDir, 'link', 'x')))).toContain('approvals');
    });

    it('for shell commands that name it', async () => {
      const decide = chainOf(agentId);
      const commands = [
        `cat ${homeDir}/approvals/projects/p/setup.sh`,
        `cp x "${homeDir}/approvals/x"`,
        `echo x >${homeDir}/approvals/x`,
        `cat ${homeDir}//./approvals/x`,
        'ls ~/home/approvals',
        'ls $HOME/home/approvals',
        'ls "${HOME}"/home/approvals/x',
        'ls $KIMI_CODE_HOME/approvals',
        'ls $KIMI_PROJECT_MEMORY/../../../approvals',
        `cd "${homeDir}" && cat approvals/x`,
        `ls ${homeDir}/app\\rovals`,
      ];
      for (const command of commands) {
        expect(await decide(bash(command)), command).toContain('approvals');
      }
      expect(await decide(bash('cat approvals/x', homeDir))).toContain('approvals');
    });
  });

  it('does not mistake a folder of the repository for the approvals folder', async () => {
    const decide = chainOf(IN_WORKTREE);
    expect(await decide(bash('cat src/approvals/index.ts', worktree))).toBe('allowed');
    expect(await decide(bash('cat src/approvals/index.ts'))).toBe('allowed');
    expect(await decide(file('Edit', join(worktree, 'src', 'approvals', 'index.ts')))).toBe('allowed');
  });

  describe('files of the project itself', () => {
    it.each([
      ['coordinator', MAIN_AGENT_ID],
      ['thread', WRITABLE],
      ['read-only thread', READ_ONLY],
    ])('%s', async (_label, agentId) => {
      const decide = chainOf(agentId);
      for (const allowed of [
        join(paths.memoryDir, 'MEMORY.md'),
        join(paths.outputsDir, 'deep', 'out.md'),
        join(paths.rootDir, 'setup.sh'),
        join(paths.rootDir, 'cleanup.sh'),
      ]) {
        expect(await decide(file('Write', allowed)), allowed).toBe('allowed');
      }
      for (const denied of [
        paths.projectFile,
        paths.instructionsFile,
        join(paths.filesDir, 'a.md'),
        join(paths.rolesDir, 'reviewer.md'),
        join(paths.rootDir, 'worktrees.json'),
        join(paths.memoryDir, '..', 'project.json'),
      ]) {
        expect(await decide(file('Write', denied)), denied).not.toBe('allowed');
        expect(await decide(file('Edit', denied)), denied).not.toBe('allowed');
      }
    });

    it('does not treat a link inside memory/ as memory', async () => {
      await symlink(mainFolder, join(paths.memoryDir, 'escape'));
      await symlink(join(mainFolder, 'not-there-yet.ts'), join(paths.outputsDir, 'dangling.ts'));
      const decide = chainOf(READ_ONLY);
      expect(await decide(file('Write', join(paths.memoryDir, 'escape', 'app.ts')))).toContain('read-only');
      expect(await decide(file('Write', join(paths.outputsDir, 'dangling.ts')))).toContain('read-only');
    });
  });

  it('remembers which thread last changed a script', async () => {
    const projectId = nodePath.basename(paths.rootDir);
    await chainOf(WRITABLE)(file('Edit', join(paths.rootDir, 'setup.sh')));
    expect(await store.scriptChangedBy(projectId)).toMatchObject({
      setup: { threadId: WRITABLE, title: WRITABLE },
    });
    await chainOf(WORKTREE_CHILD)(file('Write', join(paths.rootDir, 'cleanup.sh')));
    expect(await store.scriptChangedBy(projectId)).toMatchObject({
      setup: { threadId: WRITABLE },
      cleanup: { threadId: IN_WORKTREE },
    });
  });

  it('keeps the coordinator out of the workspace', async () => {
    const decide = chainOf(MAIN_AGENT_ID);
    expect(await decide(file('Write', join(mainFolder, 'app.ts')))).toContain('Coordinator');
    expect(await decide(file('Read', join(mainFolder, 'app.ts')))).toBe('allowed');
  });

  it.each(['yolo', 'auto', 'manual'] as const)('lets the coordinator use its own tools in %s mode', async (mode) => {
    const decide = chainOf(MAIN_AGENT_ID, { mode });
    for (const tool of ['RoleWrite', 'RoleDelete', 'ThreadCreate', 'ThreadConfigure', 'ThreadStop', 'ThreadList']) {
      expect(await decide(call(tool, {})), tool).toBe('allowed');
    }
  });

  it.each([
    ['the thread', IN_WORKTREE],
    ['its subagent', WORKTREE_CHILD],
  ])('worktree: %s writes in its worktree, not in the main folder', async (_label, agentId) => {
    const decide = chainOf(agentId);
    expect(await decide(file('Write', join(worktree, 'a.ts')))).toBe('allowed');
    expect(await decide(file('Edit', join(mainFolder, 'app.ts')))).toContain(`Work in your worktree: ${worktree}`);
    expect(await decide(file('Write', join(mainFolder, 'new.ts')))).toContain(`Work in your worktree: ${worktree}`);
    expect(await decide(file('Read', join(mainFolder, 'app.ts')))).toBe('allowed');
    expect(await decide(file('Write', join(dirname(mainFolder), 'elsewhere.ts')))).toBe('allowed');
  });

  it('keeps extra readable folders read-only for threads', async () => {
    const extra = join(root, 'extra');
    await mkdir(extra);
    await store.grantPathAccess(nodePath.basename(paths.rootDir), extra);
    expect(await chainOf(WRITABLE)(file('Write', join(extra, 'x')))).toContain('read-only');
  });

  it.each([
    ['coordinator', MAIN_AGENT_ID],
    ['thread', WRITABLE],
    ['subagent', READ_ONLY_CHILD],
  ])('closes a folder that the user took back to the %s, until it is given again', async (_label, agentId) => {
    const projectId = nodePath.basename(paths.rootDir);
    const extra = join(root, 'extra');
    const kept = join(extra, 'kept');
    await mkdir(kept, { recursive: true });
    const decide = chainOf(agentId);
    const read = file('Read', join(extra, 'notes.txt'));
    await store.grantPathAccess(projectId, extra);
    expect(await decide(read)).toBe('allowed');
    await store.revokeAuthorizedPath(projectId, extra);
    expect(await decide(read)).toContain('took back access');
    expect(await decide(file('Grep', extra))).toContain('took back access');
    expect(await decide(bash(`cat "${extra}/notes.txt"`))).toContain('took back access');
    expect(await decide(file('Read', join(root, 'elsewhere.txt')))).toBe('allowed');
    await store.grantPathAccess(projectId, kept);
    expect(await decide(file('Read', join(kept, 'a.txt')))).toBe('allowed');
    expect(await decide(read)).toContain('took back access');
    await store.grantPathAccess(projectId, extra);
    expect(await decide(read)).toBe('allowed');
  });

  it('stays out of the way of the user shell and of sessions without a project', async () => {
    const target = join(homeDir, 'approvals', 'x');
    expect(
      await chainOf(READ_ONLY)(call('Bash', { command: `cat ${target}; touch f` }, {}, 'shellCommand')),
    ).toBe('allowed');
    expect(await chainOf(READ_ONLY, { projectId: null })(bash('touch f'))).toBe('allowed');
  });
});
