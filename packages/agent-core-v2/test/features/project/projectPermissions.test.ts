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
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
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
  PROJECT_THREAD_LABEL_KEY,
  PROJECT_THREAD_LABEL_VALUE,
  PROJECT_THREAD_ROLE_LABEL_KEY,
  type ProjectDirectoryPaths,
  type ProjectThreadRecord,
  type ProjectRoleAccess,
  type ProjectToolGroup,
  type RoleLimits,
} from '#/features/project/projectTypes';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { NO_ACCESS, PROJECT_TOOL_GROUPS } from '#/features/project/roleFields';
import { qualifyMcpToolName, rememberMcpToolServer } from '#/mcpCore/tool-naming';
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
const NO_CHANGES = 'thread-whose-role-changes-nothing';
const IN_WORKTREE = 'thread-in-worktree';
const NO_CHANGES_CHILD = 'child-of-no-changes';
const NO_CHANGES_GRANDCHILD = 'grandchild-of-no-changes';
const WORKTREE_CHILD = 'child-of-worktree';
const PLAIN_CHILD = 'child-of-main';
const LABEL_ONLY = 'thread-known-by-label-only';
const NO_CHANGES_REFUSAL = 'The template "Reader" can\'t edit files or run commands.';
const CHANGES_NOTHING: RoleLimits = { access: { off: ['edit', 'commands'], servers: {}, newServers: true } };
const ROLE_LABEL_ONLY = 'thread-with-role-known-by-label-only';
const WORKTREE_OWNER = IN_WORKTREE;

describe('project permissions through the real policy chain', () => {
  let root: string;
  let homeDir: string;
  let mainFolder: string;
  let worktree: string;
  let paths: ProjectDirectoryPaths;
  let store: ProjectStoreService;
  let threads: Map<string, ProjectThreadRecord>;
  let limits: Map<string, RoleLimits>;
  let mcpTools: Map<string, object>;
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
      thread(NO_CHANGES, { role: 'reader', roleName: 'Reader' }),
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
    limits = new Map([[NO_CHANGES, CHANGES_NOTHING]]);
    mcpTools = new Map();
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
    [NO_CHANGES]: { type: 'independent', parentAgentId: null },
    [IN_WORKTREE]: { type: 'independent', parentAgentId: null },
    [LABEL_ONLY]: {
      type: 'independent',
      parentAgentId: null,
      // Written by an earlier version for a read-only thread; that setting is gone.
      labels: { [PROJECT_THREAD_LABEL_KEY]: PROJECT_THREAD_LABEL_VALUE, project_read_only: 'true' },
    },
    [ROLE_LABEL_ONLY]: {
      type: 'independent',
      parentAgentId: null,
      labels: { [PROJECT_THREAD_LABEL_KEY]: PROJECT_THREAD_LABEL_VALUE, [PROJECT_THREAD_ROLE_LABEL_KEY]: 'writer' },
    },
    [PLAIN_CHILD]: { type: 'sub', parentAgentId: 'main' },
    [NO_CHANGES_CHILD]: { type: 'sub', labels: subagentLabels(NO_CHANGES) },
    [NO_CHANGES_GRANDCHILD]: { type: 'sub', labels: subagentLabels(NO_CHANGES_CHILD) },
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
          roleLimitsOf: async (id) => limits.get(id) ?? {},
        });
        reg.definePartialInstance(IAgentToolRegistryService, {
          resolve: ((name: string) => mcpTools.get(name)) as IAgentToolRegistryService['resolve'],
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
    ['the thread', NO_CHANGES],
    ['its helper', NO_CHANGES_CHILD],
    ['a helper of its helper', NO_CHANGES_GRANDCHILD],
  ])('a role without editing and commands: %s', (_label, agentId) => {
    it('may only read the main folder, and the refusal names the role', async () => {
      const decide = chainOf(agentId);
      expect(await decide(file('Read', join(mainFolder, 'app.ts')))).toBe('allowed');
      expect(await decide(file('Write', join(mainFolder, 'new.ts')))).toContain(NO_CHANGES_REFUSAL);
      expect(await decide(file('Edit', join(mainFolder, 'app.ts')))).toContain(NO_CHANGES_REFUSAL);
      expect(await decide(call('NotebookEdit', { path: join(mainFolder, 'n.ipynb') }))).toContain(NO_CHANGES_REFUSAL);
    });

    it.each([
      'ls',
      'git log --oneline',
      'echo x > f',
      'git commit -am wip',
      'touch f',
      'ls; rm app.ts',
      'ls $(rm app.ts)',
      'find . -name "*.ts" -delete',
      'node -e "require(\'fs\').writeFileSync(\'f\',\'\')"',
    ])('runs no command: Bash `%s`', async (command) => {
      expect(await chainOf(agentId)(bash(command))).toContain(NO_CHANGES_REFUSAL);
    });

    it('runs MCP tools only when their server marks them read-only', async () => {
      const decide = chainOf(agentId);
      expect(await decide(call('mcp__files__write', {}))).toContain(NO_CHANGES_REFUSAL);
      expect(await decide(call('mcp__files__write', { path: join(mainFolder, 'app.ts') }))).toContain(NO_CHANGES_REFUSAL);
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

    it('may still write notes, and puts results into Outcome with the tool', async () => {
      const decide = chainOf(agentId);
      expect(await decide(file('Write', join(paths.memoryDir, 'note.md')))).toBe('allowed');
      expect(await decide(file('Edit', join(paths.outcomeDir, 'report.md')))).toContain('only with AddToOutcome');
      expect(await decide(call('AddToOutcome', { add: [{ name: 'report.md', content: 'x' }] }))).toBe('allowed');
    });
  });

  describe.each([
    ['the thread', WORKTREE_OWNER],
    ['its helper', WORKTREE_CHILD],
  ])('what the role allows: %s', (_label, agentId) => {
    const allow = (access: Partial<ProjectRoleAccess>): void => {
      limits.set(WORKTREE_OWNER, { access: { off: [], servers: {}, newServers: true, ...access } });
    };
    const mcp = (server: string, tool?: string): PermissionPolicyContext => {
      const name = qualifyMcpToolName(server, tool ?? 'authenticate');
      const registered = {};
      rememberMcpToolServer(registered, server, tool);
      mcpTools.set(name, registered);
      return call(name, {});
    };
    const calls = (): Readonly<Record<ProjectToolGroup, readonly PermissionPolicyContext[]>> => ({
      read: (['Read', 'Glob', 'Grep', 'ReadMediaFile'] as const).map((tool) => file(tool, join(worktree, 'a.ts'))),
      edit: [file('Write', join(worktree, 'a.ts')), file('Edit', join(worktree, 'a.ts'))],
      commands: [bash('pnpm test')],
      browser: [call('mcp__desktop_browser__run', { operation: 'tab.list' })],
      web: [call('WebSearch', { query: 'x' }), call('FetchURL', { url: 'https://example.com' })],
      helpers: [call('Agent', { prompt: 'x' })],
    });

    it.each(PROJECT_TOOL_GROUPS.map((group) => [group] as const))('without "%s" only that is refused', async (off) => {
      allow({ off: [off] });
      const decide = chainOf(agentId);
      for (const [group, contexts] of Object.entries(calls())) {
        for (const context of contexts) {
          const answer = await decide(context);
          expect(answer, context.toolCall.name).toMatch(group === off ? /template/ : /^allowed$/);
        }
      }
      expect(await decide(mcp('linear', 'list'))).toBe('allowed');
      expect(await decide(call('SendMessage', { to: 'coordinator' }))).toBe('allowed');
    });

    it('without one tool only that tool is refused, beside its group', async () => {
      allow({ offTools: ['WebSearch', 'Skill'] });
      const decide = chainOf(agentId);
      expect(await decide(call('WebSearch', { query: 'x' }))).toContain('does not allow the tool WebSearch');
      expect(await decide(call('Skill', { skill: 'x' }))).toContain('does not allow the tool Skill');
      expect(await decide(call('FetchURL', { url: 'https://example.com' }))).toBe('allowed');
    });

    it('without editing it still writes notes, but not the settings of the project', async () => {
      allow({ off: ['edit'] });
      const decide = chainOf(agentId);
      expect(await decide(file('Write', join(paths.outcomeDir, 'report.md')))).toContain('only with AddToOutcome');
      expect(await decide(file('Edit', join(paths.memoryDir, 'note.md')))).toBe('allowed');
      expect(await decide(file('Write', paths.instructionsFile))).not.toBe('allowed');
      expect(await decide(file('Write', join(homeDir, 'approvals', 'x')))).toContain('approvals');
    });

    it('without editing and commands it is read-only: notes yes, commands and changing MCP tools no', async () => {
      allow({ off: ['edit', 'commands'] });
      const decide = chainOf(agentId);
      expect(await decide(file('Write', join(paths.memoryDir, 'note.md')))).toBe('allowed');
      expect(await decide(file('Read', join(paths.outcomeDir, 'report.md')))).toBe('allowed');
      expect(await decide(file('Read', join(worktree, 'a.ts')))).toBe('allowed');
      expect(await decide(bash('ls'))).toContain('run commands');
      expect(await decide(mcp('linear', 'create'))).toContain("can't edit files or run commands");
      expect(await decide({ ...mcp('linear', 'list'), execution: { approvalRule: 'x', readOnlyHint: true } } as never)).toBe('allowed');
    });

    it('decides about MCP servers by their exact names, also for tools whose names look alike', async () => {
      allow({ servers: { linear: ['list_issues'], 'my server': 'none', figma: 'all' }, newServers: false });
      const decide = chainOf(agentId);
      expect(await decide(mcp('linear', 'list_issues'))).toBe('allowed');
      expect(await decide(mcp('linear', 'list.issues'))).toContain('"linear"');
      expect(await decide(mcp('linear', 'List_issues'))).toContain('"linear"');
      expect(await decide(mcp('linear'))).toContain('"linear"');
      expect(await decide(mcp('Linear', 'list_issues'))).toContain('"Linear"');
      expect(await decide(mcp('my server', 'x'))).toContain('"my server"');
      expect(await decide(mcp('my_server', 'x'))).toContain('"my_server"');
      expect(await decide(mcp('figma', 'anything'))).toBe('allowed');
      expect(await decide(call('mcp__figma__not_registered', {}))).toContain('mcp__figma__not_registered');
      expect(await decide(call('mcp__desktop_browser__run', { operation: 'tab.list' }))).toBe('allowed');
      allow({ servers: { linear: 'none' }, newServers: true });
      expect(await decide(mcp('brand-new', 'x'))).toBe('allowed');
      expect(await decide(mcp('linear', 'list_issues'))).toContain('"linear"');
      expect(await decide(mcp('constructor', 'x'))).toBe('allowed');
    });

    it('may do nothing that a role could forbid when the role cannot be read', async () => {
      limits.set(WORKTREE_OWNER, { access: NO_ACCESS });
      const decide = chainOf(agentId);
      for (const context of [...Object.values(calls()).flat(), mcp('linear', 'list'), file('Write', join(paths.outputsDir, 'a.md'))]) {
        expect(await decide(context), context.toolCall.name).toContain('cannot be read');
      }
      expect(await decide(call('SendMessage', { to: 'coordinator' }))).toBe('allowed');
    });

    it('applies the lists of allowed and disallowed tools in addition', async () => {
      limits.set(WORKTREE_OWNER, { access: { off: ['read'], servers: {}, newServers: true }, tools: ['Read', 'Bash', 'mcp__linear__*'] });
      const { workspace } = threads.get(WORKTREE_OWNER)!;
      threads.set(...thread(WORKTREE_OWNER, { workspace, disallowedTools: ['Bash'] }));
      const decide = chainOf(agentId);
      expect(await decide(bash('ls'))).toContain('may not use the tool Bash');
      expect(await decide(file('Read', join(worktree, 'a.ts')))).toContain('read files');
      expect(await decide(file('Write', join(worktree, 'a.ts')))).toContain('does not allow the tool Write');
      expect(await decide(mcp('linear', 'x'))).toBe('allowed');
      expect(await decide(mcp('figma', 'x'))).toContain('does not allow the tool');
    });
  });

  it('gives an agent whose thread is gone nothing that its role could forbid', async () => {
    expect(await chainOf(ROLE_LABEL_ONLY)(file('Read', join(mainFolder, 'app.ts')))).toContain('cannot be read');
  });

  it('follows a change of the role on a live thread at the next call, both ways', async () => {
    const decide = chainOf(WRITABLE);
    const write = file('Write', join(mainFolder, 'new.ts'));
    expect(await decide(write)).toBe('allowed');
    limits.set(WRITABLE, CHANGES_NOTHING);
    expect(await decide(write)).toContain("can't edit files or run commands");
    expect(await decide(bash('touch f'))).toContain("can't edit files or run commands");
    limits.delete(WRITABLE);
    expect(await decide(write)).toBe('allowed');
    expect(await decide(bash('touch f'))).toBe('allowed');
  });

  it('treats a thread that an earlier version made read-only as an ordinary thread', async () => {
    expect(await chainOf(LABEL_ONLY)(file('Write', join(mainFolder, 'new.ts')))).toBe('allowed');
    threads.set(LABEL_ONLY, { ...thread(LABEL_ONLY, {})[1], readOnly: true } as ProjectThreadRecord);
    expect(await chainOf(LABEL_ONLY)(file('Write', join(mainFolder, 'new.ts')))).toBe('allowed');
    expect(await chainOf(LABEL_ONLY)(bash('touch f'))).toBe('allowed');
  });

  describe.each([
    ['coordinator', MAIN_AGENT_ID],
    ['thread', WRITABLE],
    ['thread whose role changes nothing', NO_CHANGES],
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
      // A role without commands refuses every command before the folder is looked at.
      const refusal = agentId === NO_CHANGES ? NO_CHANGES_REFUSAL : 'approvals';
      for (const command of commands) {
        expect(await decide(bash(command)), command).toContain(refusal);
      }
      expect(await decide(bash('cat approvals/x', homeDir))).toContain(refusal);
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
      ['thread whose role changes nothing', NO_CHANGES],
    ])('%s', async (_label, agentId) => {
      const decide = chainOf(agentId);
      for (const allowed of [
        join(paths.memoryDir, 'MEMORY.md'),
        join(paths.memoryDir, 'deep', 'note.md'),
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
        join(paths.outcomeDir, 'report.md'),
        join(paths.outcomeDir, 'site', 'index.html'),
      ]) {
        expect(await decide(file('Write', denied)), denied).not.toBe('allowed');
        expect(await decide(file('Edit', denied)), denied).not.toBe('allowed');
      }
    });

    it('does not treat a link inside memory/ as memory', async () => {
      await symlink(mainFolder, join(paths.memoryDir, 'escape'));
      await symlink(join(mainFolder, 'not-there-yet.ts'), join(paths.memoryDir, 'dangling.ts'));
      const decide = chainOf(NO_CHANGES);
      expect(await decide(file('Write', join(paths.memoryDir, 'escape', 'app.ts')))).toContain(NO_CHANGES_REFUSAL);
      expect(await decide(file('Write', join(paths.memoryDir, 'dangling.ts')))).toContain(NO_CHANGES_REFUSAL);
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
    ['subagent', NO_CHANGES_CHILD],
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
    expect(await decide(bash(`cat "${extra}/notes.txt"`))).toContain(
      agentId === NO_CHANGES_CHILD ? NO_CHANGES_REFUSAL : 'took back access',
    );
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
      await chainOf(NO_CHANGES)(call('Bash', { command: `cat ${target}; touch f` }, {}, 'shellCommand')),
    ).toBe('allowed');
    for (const agentId of [MAIN_AGENT_ID, PLAIN_CHILD]) {
      expect(await chainOf(agentId, { projectId: null })(bash('touch f'))).toBe('allowed');
      expect(await chainOf(agentId, { projectId: null })(file('Write', join(mainFolder, 'a')))).toBe('allowed');
    }
  });

  it.each([
    ['the session is no longer bound to it', { projectId: null }],
    ['its folder is gone', {}],
  ])('refuses every tool of a thread of a deleted project: %s', async (_label, opts) => {
    await store.delete(nodePath.basename(paths.rootDir));
    for (const agentId of [WRITABLE, NO_CHANGES, WORKTREE_CHILD, LABEL_ONLY]) {
      const decide = chainOf(agentId, opts);
      expect(await decide(bash('ls'))).toContain('was deleted');
      expect(await decide(file('Read', join(mainFolder, 'app.ts')))).toContain('was deleted');
      expect(await decide(file('Write', join(paths.outputsDir, 'late.md')))).toContain('was deleted');
    }
  });

  describe('a writable thread and the shell', () => {
    const names = (): Record<string, string> => ({
      root: paths.rootDir,
      roles: paths.rolesDir,
      files: paths.filesDir,
      memory: paths.memoryDir,
      outcome: paths.outcomeDir,
      home: homeDir,
      id: nodePath.basename(paths.rootDir),
    });
    const fill = (command: string): string =>
      command.replaceAll(/<(\w+)>/g, (match, name: string) => names()[name] ?? match);

    it.each([
      'echo x >> "<roles>/implementer.md"',
      'echo x > $KIMI_PROJECT_ROLES/implementer.md',
      'sed -i "" s/a/b/ "<root>/project.json"',
      'python3 edit.py "<root>/project.json"',
      `node -e "require('fs').writeFileSync('<root>/project.json', '')"`,
      'cp x "<root>/instructions.md"',
      'rm "<root>/worktrees.json"',
      'rm -rf "<root>"',
      'mv "<roles>" /tmp/x',
      'cd "<root>" && echo x > project.json',
      'cd "<root>"; cd roles; rm implementer.md',
      'cd $KIMI_PROJECT_ROLES/.. && tee project.json < x',
      '(cd "<root>/memory" && echo x > ../project.json)',
      'echo x > "<root>"/pro*.json',
      'echo x > "<root>"/project.jso?',
      'echo x > "<root>"/{project,other}.json',
      'echo x > "<home>"/projects/*/project.json',
      'echo x > "<home>/projects/"$(ls "<home>/projects")/project.json',
      'P="<root>"; echo x > "$P/project.json"',
      'export R="<roles>" && rm "$R"/reviewer.md',
      'F=project.json; echo x > "<root>/$F"',
      'for f in "<roles>"/*.md; do echo x >> "$f"; done',
      'bash -c "echo x > <root>/project.json"',
      'echo "<roles>/a.md" | xargs rm',
      'dd if=/dev/zero of="<root>/project.json"',
      'git -C "<root>" init && git -C "<root>" checkout project.json',
      'ln -s "<root>" here && echo x > here/project.json',
      'echo x > "<files>/a.txt"',
      'rm -r $KIMI_PROJECT_FILES/ctx_1',
      'mv a.txt "<files>/"',
      'cp a.txt "<files>/"',
    ])('may not run `%s`', async (command) => {
      expect(await chainOf(WRITABLE)(bash(fill(command)))).toContain("may not change the project's settings");
    });

    it.each([
      'cp report.md "<outcome>/"',
      'echo x > "<outcome>/report.md"',
      'rm "<outcome>/report.md"',
      'cd "<outcome>" && touch a.md',
    ])('changes Outcome only with the tool: `%s`', async (command) => {
      expect(await chainOf(WRITABLE)(bash(fill(command)))).toContain('only with AddToOutcome');
    });

    it.each([
      'cat "<root>/instructions.md"',
      'cat "<roles>/implementer.md" | head -5',
      'cp "<files>/a.csv" .',
      'python3 count.py "<files>/a.csv" > "<memory>/count.txt"',
      'unzip -o "<files>/a.zip" -d "<memory>"',
      'cat "<outcome>/report.md" > copy.md',
      'echo note >> "<memory>/MEMORY.md"',
      'echo "npm ci" > "<root>/setup.sh"',
      'rm -f build.log && npm test',
      'mkdir -p src/roles && echo x > src/roles/admin.ts',
      'echo x > project.json',
      'for f in *.ts; do sed -i "" s/a/b/ "$f"; done',
      'grep -r roles . | wc -l',
      'git commit -am "Rework roles/ and project.json"',
      'cat $(git ls-files | head -1)',
    ])('may run `%s`', async (command) => {
      expect(await chainOf(WRITABLE)(bash(fill(command)))).toBe('allowed');
    });

    it.each([
      'cat "<home>"/appro*/x',
      'cat "<home>"/*/projects/<id>/setup.sh',
      'cat "<home>"/[a]pprovals/x',
      'cat "<home>"/{approvals,x}/y',
      'cat ~/*/approvals/x',
      'cat ~/home/a?provals/x',
      'D=approvals; cat "<home>/$D/x"',
      'A=appro; B=vals; cat "<home>/$A$B/x"',
      'cat "<home>/$(echo approvals)/x"',
      'cat "<home>/`echo approvals`/x"',
      'cd "<home>" && cat app*/x',
      'cd ~ && cd home && cat approvals/x',
      'pushd "<home>"; ls approvals',
      'cat $UNKNOWN/approvals/x',
      'grep -r approve "<home>"',
      'cd "<home>" && rg approve',
      'find "<home>" -name setup.sh',
      'cp -R "<home>" /tmp/copy',
      'tar cf x.tar -C "<home>" .',
      'rm -rf "<home>"',
      'ln -s "<home>" h; cat h/approvals/x',
      'cat <"<home>/approvals/x"',
      'cat --file="<home>/approvals/x"',
      'eval "cat <home>/approvals/x"',
    ])('may not reach the approvals folder with `%s`', async (command) => {
      expect(await chainOf(WRITABLE)(bash(fill(command)))).toContain('approvals folder');
    });
  });

  it('keeps MCP tools away from the settings of the project', async () => {
    const decide = chainOf(WRITABLE);
    expect(await decide(call('mcp__files__write', { path: paths.projectFile }))).toContain('may not change');
    expect(await decide(call('mcp__files__write', { path: join(mainFolder, 'a') }))).toBe('allowed');
    expect(await decide(call('mcp__files__read', { path: paths.projectFile }, { readOnlyHint: true }))).toBe('allowed');
  });

  it('does not search below a folder that contains a closed one', async () => {
    const projectId = nodePath.basename(paths.rootDir);
    const closed = join(root, 'docs', 'private');
    await mkdir(closed, { recursive: true });
    await store.grantPathAccess(projectId, closed);
    await store.revokeAuthorizedPath(projectId, closed);
    const decide = chainOf(WRITABLE);
    for (const tool of ['Grep', 'Glob'] as const) {
      expect(await decide(file(tool, join(root, 'docs')))).toContain('took back access');
      expect(await decide(file(tool, homeDir))).toContain('approvals folder');
      expect(await decide(file(tool, mainFolder))).toBe('allowed');
    }
    expect(await decide(bash(`grep -r x "${root}/docs"`))).toContain('took back access');
    expect(await decide(bash(`ls "${root}/docs"`))).toBe('allowed');
  });

  it('closes what surrounds the main folder but not the main folder', async () => {
    const projectId = nodePath.basename(paths.rootDir);
    await store.grantPathAccess(projectId, root);
    await store.revokeAuthorizedPath(projectId, root);
    const decide = chainOf(WRITABLE);
    expect(await decide(bash(`cat "${root}/other/secret.txt"`))).toContain('took back access');
    expect(await decide(bash('cat ../other/secret.txt'))).toContain('took back access');
    expect(await decide(bash(`cat "${mainFolder}/app.ts" app.ts ./*.ts`))).toBe('allowed');
    expect(await decide(file('Read', join(root, 'other', 'secret.txt')))).toContain('took back access');
    expect(await decide(file('Write', join(paths.memoryDir, 'a.md')))).toBe('allowed');
  });
});
