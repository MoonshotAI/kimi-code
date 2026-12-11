import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize, basename, dirname } from 'pathe';

import { say } from '@moonshot-ai/testkit/model';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft } from 'immer';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { EnvironmentLease } from '#/environment/environment';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { ProfileData } from '#/agent/profile/profile';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { createReminderStub } from '../../features/reminder/stubs';
import type { ContextInjectionProvider } from '#/features/reminder/types';
import { IEventBus } from '#/app/event/eventBus';
import { EventBusService } from '#/app/event/eventBusService';
import { ContextUndone } from '#/agent/undo/undoService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import type { WatchChange } from '#human/utils/watch';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { SkillCatalog, SkillDefinition } from '#/features/skill/catalog/types';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import type { AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import type { SecondaryModelConfig } from '#/features/subagent/session/configSection';
import { normalizeAgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { agentProfileFromFile } from '#/project/projectAgentProfileLoader/internal/agentProfileFromFile';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { AgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifierService';
import { ContextApplyCompaction, ContextClear } from '#/agent/contextMemory/contextEvents';
import { event2FromRecord } from '#/app/event/event2';
import type { FoldContext } from '#/state/state';
import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  ChangeNotifierSnapshotEvent,
  changeNotifierSnapshotKey,
  type ChangeNotifierSnapshotState,
} from '#/agent/changeNotifier/changeNotifierOps';
import { registerLogServices } from '../../_base/log/stubs';
import { stubAgentContext } from '../agentContext/stubs';
import { testkitAgentFixtures } from '../../harness';

let disposables: DisposableStore;
let homeDir: string;
let workDir: string;

beforeEach(async () => {
  disposables = new DisposableStore();
  homeDir = await mkdtemp(join(tmpdir(), 'kimi-notifier-home-'));
  workDir = await mkdtemp(join(tmpdir(), 'kimi-notifier-work-'));
  await mkdir(join(workDir, '.git'));
});

afterEach(async () => {
  disposables.dispose();
  await rm(homeDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });
});

interface CapturedReminder {
  readonly content: string;
  readonly variant: string;
}

interface Harness {
  readonly ix: TestInstantiationService;
  readonly notifier: IAgentChangeNotifierService;
  readonly reminders: CapturedReminder[];
  beginStep(options?: { readonly isNewTurn?: boolean }): Promise<void>;
  clearInjected(): void;
  compactHistory(keepLastInjections?: number): void;
  runAfterRestore(): Promise<void>;
  readonly eventBus: EventBusService;
  readonly instructionsChange: Emitter<readonly WatchChange[]>;
  readonly skillCatalogChange: Emitter<string>;
  readonly agentCatalogChange: Emitter<string>;
  readonly workspaceDirsChange: Emitter<void>;
  readonly workspaceDirs: {
    additionalDirs: readonly string[];
    primaryByWorkspace: Readonly<Record<string, string>>;
  };
  readonly beforeSnapshotDispatch: { handler?: () => Promise<void> };
  readonly skillListing: { value: string };
  readonly skillDefs: { value: readonly SkillDefinition[] | undefined };
  readonly profileNames: { value: readonly string[] };
  readonly profileMeta: {
    value: Readonly<
      Record<
        string,
        {
          readonly description?: string;
          readonly whenToUse?: string;
          readonly subagents?: readonly string[];
          readonly tools?: readonly string[];
          readonly disallowedTools?: readonly string[];
          readonly prompt?: string;
        }
      >
    >;
  };
  readonly sessionDisabledTools: { value: readonly string[] };
  readonly secondaryModel: { value: SecondaryModelConfig | undefined };
}

function makeProfileData(overrides: Partial<ProfileData>): ProfileData {
  return {
    modelAlias: 'test-model',
    modelCapabilities: {},
    thinkingLevel: 'off',
    systemPrompt: '',
    disallowedTools: [],
    ...overrides,
  } as unknown as ProfileData;
}

const contextFold: FoldContext = {
  silent: false,
  checkpoint() {},
  clearCheckpoints() {},
  undoToCheckpoint() {},
  emit() {},
};

function foldChangeNotifierContextReset(
  h: Harness,
  event: ContextApplyCompaction | ContextClear,
): void {
  const fold = changeNotifierSnapshotKey.replayable.folds.get(
    event instanceof ContextApplyCompaction ? ContextApplyCompaction : ContextClear,
  )!;
  const states = h.ix.get(IAgentStateService);
  const current = { ...states.get(changeNotifierSnapshotKey) } as Draft<ChangeNotifierSnapshotState>;
  const next = fold(current, event, contextFold);
  if (next !== undefined) states.set(changeNotifierSnapshotKey, next);
}

function createHarness(options: {
  readonly agentId?: string;
  readonly profile: ProfileData;
  readonly skillReady?: Promise<void>;
  readonly workspaceReady?: Promise<void>;
}): Harness {
  const reminders: CapturedReminder[] = [];
  const reminderProviders = new Map<string, ContextInjectionProvider>();
  const injected: ContextMessage[] = [];
  const eventBus = disposables.add(new EventBusService());
  const instructionsChange = disposables.add(new Emitter<readonly WatchChange[]>());
  const skillCatalogChange = disposables.add(new Emitter<string>());
  const agentCatalogChange = disposables.add(new Emitter<string>());
  const workspaceDirsChange = disposables.add(new Emitter<void>());
  const workspaceDirs = {
    additionalDirs: [] as readonly string[],
    primaryByWorkspace: {} as Readonly<Record<string, string>>,
  };
  const beforeSnapshotDispatch: { handler?: () => Promise<void> } = {};
  const skillListing = { value: '' };
  const skillDefs = { value: undefined as readonly SkillDefinition[] | undefined };
  const profileNames = { value: ['default'] as readonly string[] };
  const profileMeta = {
    value: {} as Readonly<
      Record<
        string,
        {
          readonly description?: string;
          readonly whenToUse?: string;
          readonly subagents?: readonly string[];
          readonly tools?: readonly string[];
          readonly disallowedTools?: readonly string[];
          readonly prompt?: string;
        }
      >
    >,
  };
  const sessionDisabledTools = { value: [] as readonly string[] };
  const secondaryModel = { value: undefined as SecondaryModelConfig | undefined };
  const hostFs = new HostFileSystem();
  const hostEnvironment = {
    _serviceBrand: undefined,
    homeDir,
    pathClass: 'posix',
  } as unknown as IHostEnvironment;
  const agentState = new AgentStateService();
  const afterRestoreTasks: Array<() => void | Promise<void>> = [];
  const ix = createServices(disposables, {
    additionalServices: (reg) => {
      registerLogServices(reg);
      reg.defineInstance(IAgentScopeContext, {
        _serviceBrand: undefined,
        agentId: options.agentId ?? 'main',
        agentContext: stubAgentContext(options.agentId ?? 'main', 0),
        scope: (sub?: string): string => (sub ? `agents/main/${sub}` : 'agents/main'),
      } satisfies IAgentScopeContext);
      reg.defineInstance(IAgentLoopService, {
        data: () => options.profile,
        history: () => injected,
      } as unknown as IAgentLoopService);
      reg.defineInstance(ISessionInstructionsProvider, {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        agentsMd: undefined,
        agentsMdWarning: undefined,
        agentsMdPaths: undefined,
        onDidChange: instructionsChange.event,
      } satisfies ISessionInstructionsProvider);
      reg.defineInstance(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        ready: options.skillReady ?? Promise.resolve(),
        onDidChange: skillCatalogChange.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
        catalog: {
          getModelSkillListing: () => skillListing.value,
          listInvocableSkills: () => skillDefs.value ?? skillsFromListing(skillListing.value),
        } as unknown as SkillCatalog,
      } satisfies ISessionSkillCatalog);
      reg.defineInstance(ISessionAgentProfileCatalog, {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        onDidChange: agentCatalogChange.event,
        load: async () => {},
        reload: async () => {},
        get: (name: string) => {
          const { prompt, ...meta } = profileMeta.value[name] ?? {};
          return {
            name,
            ...meta,
            ...(prompt !== undefined ? { systemPrompt: () => prompt } : {}),
          } as unknown as AgentProfile;
        },
        getDefault: () => ({ name: 'default' }) as unknown as AgentProfile,
        inspect: () => undefined,
        list: () =>
          profileNames.value.map((name) => {
            const { prompt, ...meta } = profileMeta.value[name] ?? {};
            return {
              name,
              ...meta,
              ...(prompt !== undefined ? { systemPrompt: () => prompt } : {}),
            } as unknown as AgentProfile;
          }),
      } as unknown as ISessionAgentProfileCatalog);
      reg.defineInstance(
        IAgentReminderService,
        createReminderStub({
          register: (variant, provider) => {
            reminderProviders.set(variant, provider as ContextInjectionProvider);
            return { dispose: () => { reminderProviders.delete(variant); } };
          },
          notify: (content, notification) => {
            reminders.push({ content, variant: notification.variant });
          },
        }),
      );
      reg.defineInstance(ISessionToolPolicy, {
        _serviceBrand: undefined,
        disabledTools: () => sessionDisabledTools.value,
      } as unknown as ISessionToolPolicy);
      reg.defineInstance(ISessionToolPolicyGate, {
        _serviceBrand: undefined,
        disabledTools: [],
      } as unknown as ISessionToolPolicyGate);
      reg.defineInstance(IAgentStateService, agentState);
      reg.defineInstance(IConfigService, {
        get: (domain: string) =>
          domain === 'secondaryModel' ? secondaryModel.value : undefined,
      } as unknown as IConfigService);
      reg.defineInstance(ISessionContext, {
        _serviceBrand: undefined,
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        sessionDir: workDir,
        metaScope: 'sessions/workspace-1/session-1',
        cwd: workDir,
        scope: (sub?: string): string =>
          sub ? `sessions/workspace-1/session-1/${sub}` : 'sessions/workspace-1/session-1',
      } satisfies ISessionContext);
      reg.defineInstance(ISessionProjectInfo, {
        _serviceBrand: undefined,
        ready: options.workspaceReady ?? Promise.resolve(),
        get additionalDirs() {
          return workspaceDirs.additionalDirs;
        },
        get primaryByWorkspace() {
          return workspaceDirs.primaryByWorkspace;
        },
        onDidChange: workspaceDirsChange.event,
      } satisfies ISessionProjectInfo);
      reg.defineInstance(IBootstrapService, {
        homeDir,
        getEnv: () => undefined,
      } as unknown as IBootstrapService);
      reg.defineInstance(IHostFileSystem, hostFs);
      reg.defineInstance(IHostEnvironment, hostEnvironment);
      reg.defineInstance(IAgentEnvironmentService, {
        _serviceBrand: undefined,
        onDidChange: () => ({ dispose: () => {} }),
        isAvailable: () => true,
        inspect() {
          return this.acquire().environment;
        },
        acquire: (): EnvironmentLease => ({
          environment: {
            identity: { environmentId: 'local', generation: 'test' },
            capabilities: new Set(['fs', 'process']),
            host: hostEnvironment,
            path: {
              separator: '/',
              delimiter: ':',
              isAbsolute: (path: string) => path.startsWith('/'),
              join,
              relative: (from: string, to: string) =>
                normalize(to).replace(`${normalize(from)}/`, ''),
              resolve: (...paths: readonly string[]) => normalize(join(...paths)),
              basename: (path: string) => basename(path),
              dirname: (path: string) => dirname(path),
            },
            workspace: { mapRoots: (roots) => roots },
            fs: hostFs,
            status: 'ready',
            onDidChangeStatus: () => ({ dispose: () => {} }),
            dispose: () => {},
          },
          track: (resource) => resource,
          dispose: () => {},
        }),
        async acquireWhenReady() {
          return this.acquire();
        },
        workspaceRoots: () => ({ workDir }),
      } satisfies IAgentEnvironmentService);
      reg.defineInstance(IAgentEnvironmentBindingService, {
        _serviceBrand: undefined,
        current: { environmentId: 'local' },
      } as IAgentEnvironmentBindingService);
      reg.defineInstance(IEventDispatcher, {
        _serviceBrand: undefined,
        afterRestore: (_id: string, task: () => void | Promise<void>) => {
          afterRestoreTasks.push(task);
          return { dispose: () => {} };
        },
        dispatch: async (event: unknown) => {
          if (event instanceof ChangeNotifierSnapshotEvent) {
            await beforeSnapshotDispatch.handler?.();
            agentState.set(changeNotifierSnapshotKey, {
              agentsMdHash: event.agentsMdHash ?? undefined,
              agentsMdFiles: event.agentsMdFiles ?? undefined,
              skillsHash: event.skillsHash ?? undefined,
              subagentNames: event.subagentNames ?? undefined,
              subagentProfiles: event.subagentProfiles ?? undefined,
              modelPool: event.modelPool ?? undefined,
              workspacePrimaryByWorkspace: event.workspacePrimaryByWorkspace ?? undefined,
              workspaceAdditionalDirs: event.workspaceAdditionalDirs ?? undefined,
            });
          }
        },
      } as unknown as IEventDispatcher);
      reg.defineInstance(IEventBus, eventBus);
      reg.define(IAgentChangeNotifierService, AgentChangeNotifierService);
    },
    strict: true,
  });
  const notifier = ix.get(IAgentChangeNotifierService);
  return {
    ix,
    notifier,
    reminders,
    eventBus,
    runAfterRestore: async () => {
      for (const task of afterRestoreTasks) await task();
    },
    beginStep: async ({ isNewTurn = true } = {}) => {
      for (const [variant, provider] of reminderProviders) {
        const injectedPositions = injected.flatMap((entry, index) =>
          entry.origin?.kind === 'injection' && entry.origin.variant === variant ? [index] : [],
        );
        const lastInjectedAt = injectedPositions.at(-1) ?? null;
        const lastInjection = lastInjectedAt === null ? undefined : injected[lastInjectedAt];
        const lastDisclosure = lastInjection?.origin?.kind === 'injection' ? lastInjection.origin.disclosure : undefined;
        const result = await provider({
          injectedPositions,
          lastInjectedAt,
          lastInjection,
          lastDisclosure,
          isNewTurn,
        });
        if (result === undefined) continue;
        const resolved = typeof result === 'object' && !Array.isArray(result) && 'content' in result
          ? result
          : { content: result, disclosure: undefined };
        const content = typeof resolved.content === 'string' ? resolved.content : '';
        if (content.trim().length === 0) continue;
        reminders.push({ content, variant });
        injected.push({
          role: 'user',
          content: [{ type: 'text', text: content }],
          toolCalls: [],
          origin: { kind: 'injection', variant, disclosure: resolved.disclosure },
        } as unknown as ContextMessage);
      }
    },
    clearInjected: () => {
      injected.length = 0;
    },
    compactHistory: (keepLastInjections = 0) => {
      const kept = keepLastInjections > 0 ? injected.slice(injected.length - keepLastInjections) : [];
      injected.length = 0;
      injected.push({ role: 'user', content: [], toolCalls: [], origin: { kind: 'compaction_summary' } } as unknown as ContextMessage);
      injected.push(...kept);
    },
    instructionsChange,
    skillCatalogChange,
    agentCatalogChange,
    workspaceDirsChange,
    workspaceDirs,
    beforeSnapshotDispatch,
    skillListing,
    skillDefs,
    profileNames,
    profileMeta,
    sessionDisabledTools,
    secondaryModel,
  };
}

function agentsMdPrompt(path: string, content: string): string {
  return `intro\n\n<!-- From: ${path} -->\n${content}\n\noutro`;
}

function skillsFromListing(listing: string): SkillDefinition[] {
  const skills: SkillDefinition[] = [];
  for (const line of listing.split('\n')) {
    const match = /^- ([^:]+): (.*)$/.exec(line);
    if (match === null) continue;
    const name = match[1]!;
    skills.push({
      name,
      description: match[2]!,
      path: `/skills/${name}/SKILL.md`,
      dir: `/skills/${name}`,
      content: '',
      metadata: {},
      source: 'user',
    });
  }
  return skills;
}

async function flushWatch(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('notifyAgentsMdChanges', () => {
  it('does not remind when the prompt copy is current, then reminds on modification once', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);

    await writeFile(agentsMdPath, 'v2 content');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
    expect(h.reminders[0]?.content).not.toContain('(deleted)');

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);

    await writeFile(agentsMdPath, 'v3 content');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(2);
  });

  it('reminds when content is deleted from the end of an injected AGENTS.md', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'line one\nline two\nline three');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'line one\nline two\nline three'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);

    await writeFile(agentsMdPath, 'line one\nline two');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('detects an AGENTS.md truncated before the first check of a legacy session', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'line one\nline two');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'line one\nline two\nline three'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('detects an AGENTS.md emptied before the first check of a legacy session', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, '');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('reminds with (deleted) when an injected file is removed', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    await rm(agentsMdPath, { force: true });
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(`${agentsMdPath} (deleted)`);
  });

  it('reminds about newly appeared files that were never injected', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: 'no instructions here',
        agentsMdPaths: [],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);

    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'brand new rules');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
    expect(h.reminders[0]?.content).toContain('were not included in your system prompt');
  });

  it('reports (deleted) when a previously announced new file is removed', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: 'no instructions here',
        agentsMdPaths: [],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);

    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'brand new rules');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);

    await rm(agentsMdPath, { force: true });
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain(`${agentsMdPath} (deleted)`);
  });

  it('ignores non-main agents', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      agentId: 'sub-1',
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: 'different prompt',
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await writeFile(agentsMdPath, 'v2 content');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);
  });

  it('fires through the watch channel on an instructions change', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await writeFile(agentsMdPath, 'v2 content');
    h.instructionsChange.fire([{ path: agentsMdPath, action: 'modified', kind: 'file' }]);
    await vi.waitFor(() => {
      expect(h.reminders).toHaveLength(1);
    });
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('does not repeat a notification the watch channel already delivered before reload', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await writeFile(agentsMdPath, 'v2 content');
    h.instructionsChange.fire([{ path: agentsMdPath, action: 'modified', kind: 'file' }]);
    await vi.waitFor(() => {
      expect(h.reminders).toHaveLength(1);
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
  });

  it('does not repeat a reload notification when the watch channel fires afterwards', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'v1 content'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await writeFile(agentsMdPath, 'v2 content');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);

    h.instructionsChange.fire([{ path: agentsMdPath, action: 'modified', kind: 'file' }]);
    await flushWatch();
    expect(h.reminders).toHaveLength(1);
  });

  it('stays silent on a watch event when the profile is not bound yet', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({ profileName: undefined }),
    });

    h.instructionsChange.fire([{ path: agentsMdPath, action: 'modified', kind: 'file' }]);
    await flushWatch();
    expect(h.reminders).toHaveLength(0);
  });
});

describe('notifyAgentsMdChanges in a real turn', () => {
  it('tells the model which AGENTS.md changed on disk after its system prompt was rendered', async (context) => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'Indent with tabs.\n');
    const profile = normalizeAgentProfile({
      name: 'agents-md-change',
      systemPrompt: ({ agentsMd }) => `Follow the project instructions.\n${agentsMd ?? ''}`,
    });
    const fixtures = testkitAgentFixtures({ cwd: workDir });
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await agent.get(IAgentLoopService).applyProfile(profile);
        model.script(say('Using tabs.'), say('Switched to spaces.'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Format the file' }] });
        await agent.untilTurnEnd();

        await writeFile(agentsMdPath, 'Indent with spaces.\n');
        await agent.get(IAgentChangeNotifierService).notifyAgentsMdChanges();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Format it again' }] });
        await agent.untilTurnEnd();

        const [first, second] = model
          .requests('main')
          .map((request) => request.remindersSinceReply.filter((reminder) => reminder.includes('AGENTS.md')));
        expect(first).toEqual([]);
        expect(second).toEqual([
          expect.stringMatching(/^The AGENTS\.md instruction file\(s\) below changed on disk after they were injected into the system prompt:\n- [^\n]*\/AGENTS\.md\n/),
        ]);
      });
    });
  });
});

describe('seedBeliefs', () => {
  it('detects a trailing deletion on the first evaluation after seeding', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'line one\nline two\nline three');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'line one\nline two\nline three'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.seedBeliefs({ agentsMd: agentsMdPrompt(agentsMdPath, 'line one\nline two\nline three'), agentsMdPaths: [agentsMdPath], skillsListing: LISTING_A });

    await writeFile(agentsMdPath, 'line one\nline two');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('anchors the skill listing so an unchanged catalog stays silent without prompt coverage', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default', systemPrompt: 'no listing here' }),
    });
    h.skillListing.value = LISTING_A;

    await h.notifier.seedBeliefs({ agentsMd: '', agentsMdPaths: [], skillsListing: LISTING_A });
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
  });

  it('anchors subagent names and the model pool at seed time', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    h.secondaryModel.value = { defaultModel: 'k1', models: { k1: '' } };

    await h.notifier.seedBeliefs({ agentsMd: '', agentsMdPaths: [], skillsListing: '' });

    h.profileNames.value = ['default', 'deploy'];
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');

    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
  });

  it('re-detects content matching a stale overall hash after a reseed', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'content A');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'content A'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(0);

    await writeFile(agentsMdPath, 'content B');
    await h.notifier.seedBeliefs({ agentsMd: agentsMdPrompt(agentsMdPath, 'content B'), agentsMdPaths: [agentsMdPath], skillsListing: '' });

    await writeFile(agentsMdPath, 'content A');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
  });

  it('anchors beliefs to the rendered snapshot rather than a reread of disk', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'disk version B');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: agentsMdPrompt(agentsMdPath, 'rendered version A'),
        agentsMdPaths: [agentsMdPath],
      }),
    });

    await h.notifier.seedBeliefs({
      agentsMd: agentsMdPrompt(agentsMdPath, 'rendered version A'),
      agentsMdPaths: [agentsMdPath],
      skillsListing: '',
    });

    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('agents_md_change');
    expect(h.reminders[0]?.content).toContain(agentsMdPath);
  });

  it('splits multi-file rendered content so only the changed file is reported', async () => {
    const globalPath = join(homeDir, 'AGENTS.md');
    const projectPath = join(workDir, 'AGENTS.md');
    await writeFile(globalPath, 'global rules');
    await writeFile(projectPath, 'project rules');
    const rendered = `<!-- From: ${globalPath} -->\nglobal rules\n\n<!-- From: ${projectPath} -->\nproject rules`;
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `intro\n\n${rendered}\n\noutro`,
        agentsMdPaths: [globalPath, projectPath],
      }),
    });

    await h.notifier.seedBeliefs({
      agentsMd: rendered,
      agentsMdPaths: [globalPath, projectPath],
      skillsListing: '',
    });

    await writeFile(projectPath, 'project rules v2');
    await h.notifier.notifyAgentsMdChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(projectPath);
    expect(h.reminders[0]?.content).not.toContain(globalPath);
  });
});

const LISTING_A = 'DISREGARD any earlier skill listings. Current available skills:\n- skill-a: does A';
const LISTING_AB = `${LISTING_A}\n- skill-b: does B`;

describe('skills_change reminder', () => {

  it('does not remind when the prompt listing is current, reminds with the fresh listing on change, then dedups', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;

    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
    expect(h.reminders[0]?.content).toContain('skill-b');

    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
  });

  it('reminds when the catalog becomes empty after the prompt had a listing', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.skillListing.value = '';
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('no skills are currently available');
  });

  it('stays silent for a fresh agent whose prompt already covers the empty catalog', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: 'no skills section',
      }),
    });
    h.skillListing.value = '';
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);
  });

  it('waits for the next step instead of injecting eagerly on catalog change events', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.skillListing.value = LISTING_AB;
    h.skillCatalogChange.fire('user');
    await flushWatch();
    expect(h.reminders).toHaveLength(0);

    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
    expect(h.reminders[0]?.content).toContain('skill-b');
  });

  it('stays silent when catalog churn settles back to the current listing before the next step', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.skillListing.value = LISTING_AB;
    h.skillCatalogChange.fire('user');
    await flushWatch();
    h.skillListing.value = LISTING_A;
    h.skillCatalogChange.fire('user');
    await flushWatch();

    await h.beginStep();
    expect(h.reminders).toHaveLength(0);
  });

  it('delivers only the latest listing when the catalog changes repeatedly between steps', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.skillListing.value = `${LISTING_A}\n- skill-b: does B`;
    h.skillCatalogChange.fire('user');
    await flushWatch();
    h.skillListing.value = LISTING_AB;
    h.skillCatalogChange.fire('user');
    await flushWatch();

    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('skill-b');
  });

  it('re-delivers the changed listing after compaction drops the earlier reminder', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.compactHistory();
    foldChangeNotifierContextReset(h, new ContextApplyCompaction({ agentId: 'main', summary: 's', compactedCount: 1 }));
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.variant).toBe('skills_change');
    expect(h.reminders[1]?.content).toContain('skill-b');
  });

  it('re-sends the full listing when compaction keeps a delta but drops the full baseline', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = `${LISTING_AB}\n- skill-c: does C`;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Added:\n- skill-c: does C');

    h.compactHistory(1);
    foldChangeNotifierContextReset(h, new ContextApplyCompaction({ agentId: 'main', summary: 's', compactedCount: 1 }));
    await h.beginStep();
    expect(h.reminders).toHaveLength(3);
    expect(h.reminders[2]?.content).toContain('The skill catalog changed since your system prompt was rendered');
    expect(h.reminders[2]?.content).toContain('- skill-b: does B');
  });

  it('stays silent after compaction when the listing matches the system prompt again', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);

    h.compactHistory();
    foldChangeNotifierContextReset(h, new ContextApplyCompaction({ agentId: 'main', summary: 's', compactedCount: 1 }));
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
  });

  it('does not deliver skill reminders for subagents', async () => {
    const h = createHarness({
      agentId: 'worker',
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);
  });

  it('reminds again when the listing returns to the prompt copy after a delivered reminder', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.variant).toBe('skills_change');
    expect(h.reminders[1]?.content).toContain(
      'The following skills were added, updated, or removed (all other skills remain unchanged):',
    );
    expect(h.reminders[1]?.content).toContain('Removed:\n- skill-b');
    expect(h.reminders[1]?.content).not.toContain('skill-a');
  });

  it('delivers only added, updated, and removed entries on subsequent changes', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = 'DISREGARD any earlier skill listings. Current available skills:\n- skill-a: does A v2\n- skill-c: does C';
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    const delta = h.reminders[1]!.content;
    expect(delta).toContain('Updated:\n- skill-a: does A v2');
    expect(delta).toContain('Added:\n- skill-c: does C');
    expect(delta).toContain('Removed:\n- skill-b');
    expect(delta).not.toContain('does A\n');

    h.skillListing.value = '';
    await h.beginStep();
    expect(h.reminders).toHaveLength(3);
    expect(h.reminders[2]?.content).toContain(
      'The following skills were removed; no skills are currently available:',
    );
    expect(h.reminders[2]?.content).not.toContain('All other skills remain unchanged.');
  });

  it('tracks same-name skills across workspaces as separate variants', async () => {
    const variant = (workspaceDir: string, description: string): SkillDefinition => ({
      name: 'deploy',
      description,
      path: `${workspaceDir}/.agents/skills/deploy/SKILL.md`,
      dir: `${workspaceDir}/.agents/skills/deploy`,
      content: '',
      metadata: {},
      source: 'project',
      workspaceDir,
    });
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/work/a/.agents/skills\``;
    h.skillDefs.value = [variant('/work/a', 'deploy a'), variant('/work/b', 'deploy b')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/work/b/.agents/skills\``;
    h.skillDefs.value = [variant('/work/b', 'deploy b')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Removed:\n- deploy\n  Workspace: /work/a');
  });

  it('reports a relocated skill as updated instead of added and removed', async () => {
    const skillAt = (dir: string, description: string): SkillDefinition => ({
      name: 'deploy',
      description,
      path: `${dir}/deploy/SKILL.md`,
      dir: `${dir}/deploy`,
      content: '',
      metadata: {},
      source: 'user',
    });
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/skills-old\``;
    h.skillDefs.value = [skillAt('/skills-old', 'old deploy')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/skills-new\``;
    h.skillDefs.value = [skillAt('/skills-new', 'new deploy')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    const delta = h.reminders[1]!.content;
    expect(delta).toContain('Updated:\n- deploy: new deploy');
    expect(delta).not.toContain('Removed:');
    expect(delta).not.toContain('Added:');
  });

  it('keeps added and removed entries when same-name skills change in different folders', async () => {
    const variant = (workspaceDir: string): SkillDefinition => ({
      name: 'deploy',
      description: 'Deploy the service',
      path: `${workspaceDir}/.agents/skills/deploy/SKILL.md`,
      dir: `${workspaceDir}/.agents/skills/deploy`,
      content: '',
      metadata: {},
      source: 'project',
      workspaceDir,
    });
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/work/a/.agents/skills\``;
    h.skillDefs.value = [variant('/work/a'), variant('/work/b')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/work/c/.agents/skills\``;
    h.skillDefs.value = [variant('/work/b'), variant('/work/c')];
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    const delta = h.reminders[1]!.content;
    expect(delta).toContain('Added:\n- deploy: Deploy the service\n  Workspace: /work/c');
    expect(delta).toContain('Removed:\n- deploy\n  Workspace: /work/a');
    expect(delta).not.toContain('Updated:');
  });

  it('stays silent when only skill roots change after a reminder snapshot exists', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = `${LISTING_AB}\n### Skill roots\n- \`/work/extra/.agents/skills\``;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
  });

  it('continues delivering skill reminders while the Skill tool is disabled', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();

    h.sessionDisabledTools.value = ['Skill'];
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('skill-b');

    h.sessionDisabledTools.value = [];
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Removed:\n- skill-b');
  });

  it('delivers skill reminders independently of the binding tool policy', async () => {
    const profileData = makeProfileData({ profileName: 'default', activeToolNames: ['Read'] });
    const h = createHarness({ profile: profileData });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);

    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.variant).toBe('skills_change');
  });

  it('detects a truncated skill listing before the first check of a legacy session', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_AB}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;

    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
    expect(h.reminders[0]?.content).toContain('skill-a');
  });

  it('reminds a restored agent once, at its first step, about a skill listing that changed while it was closed', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.skillListing.value = LISTING_AB;
    await h.runAfterRestore();
    expect(h.reminders).toHaveLength(0);

    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
    expect(h.reminders[0]?.content).toContain('skill-b');

    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.variant).toBe('skills_change');
    expect(h.reminders[1]?.content).toContain('Removed:\n- skill-b');
  });

  it('checks again at the next step after an undo rolls back the reminded turn', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    await h.runAfterRestore();
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    const main = stubAgentContext('main', 0);
    const sub = stubAgentContext('sub-1', 0);
    h.eventBus.activateAgent(main);
    h.eventBus.activateAgent(sub);
    h.skillListing.value = LISTING_AB;
    h.eventBus.publish(new ContextUndone({ agentId: 'main', turns: 1 }), main);
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('skill-b');

    h.eventBus.publish(new ContextUndone({ agentId: 'sub-1', turns: 1 }), sub);
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.variant).toBe('skills_change');

    h.clearInjected();
    h.skillListing.value = LISTING_AB;
    h.eventBus.publish(new ContextUndone({ agentId: 'main', turns: 1 }), main);
    await h.beginStep();
    expect(h.reminders).toHaveLength(3);
    expect(h.reminders[2]?.content).toContain('skill-b');
  });

  it('leaves a restored agent without a bound profile to the binding that seeds its beliefs', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: undefined }) });
    h.skillListing.value = LISTING_AB;

    await h.runAfterRestore();
    await h.beginStep();

    expect(h.reminders).toHaveLength(0);
  });
});

describe('notifySubagentChanges', () => {
  it('diffs profile additions through the watch channel and dedups', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });

    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileNames.value = ['default', 'deploy'];
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('subagents_change');
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');

    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
  });

  it('diffs against the pre-reload input on the reload channel', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    h.profileNames.value = ['default', 'deploy'];

    await h.notifier.notifySubagentChanges({ previousSubagentNames: ['default'] });
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');
  });

  it('does not repeat a notification the watch channel already delivered before reload', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });

    await h.notifier.notifySubagentChanges();
    h.profileNames.value = ['default', 'deploy'];
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);

    await h.notifier.notifySubagentChanges({ previousSubagentNames: ['default'] });
    expect(h.reminders).toHaveLength(1);
  });

  it('diffs profiles against persisted beliefs when the pre-reload capture is already current', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileNames.value = ['default', 'deploy'];
    await h.notifier.notifySubagentChanges({ previousSubagentNames: ['default', 'deploy'] });
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');
  });

  it('inlines description and whenToUse for added profiles when available', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    await h.notifier.notifySubagentChanges();

    h.profileNames.value = ['default', 'deploy', 'reviewer', 'silent'];
    h.profileMeta.value = {
      deploy: { description: '部署服务', whenToUse: '发布到生产环境时' },
      reviewer: { description: '只做代码评审' },
    };
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(
      'Profiles added: deploy (部署服务; 发布到生产环境时), reviewer (只做代码评审), silent',
    );
  });

  it('ignores non-main agents and unbound profiles', async () => {
    const sub = createHarness({
      agentId: 'sub-1',
      profile: makeProfileData({ profileName: 'default' }),
    });
    sub.profileNames.value = ['default', 'deploy'];
    await sub.notifier.notifySubagentChanges({ previousSubagentNames: ['default'] });
    expect(sub.reminders).toHaveLength(0);

    const unbound = createHarness({
      profile: makeProfileData({ profileName: undefined }),
    });
    unbound.profileNames.value = ['default', 'deploy'];
    await unbound.notifier.notifySubagentChanges({ previousSubagentNames: ['default'] });
    expect(unbound.reminders).toHaveLength(0);
  });

  it('advances beliefs without reminding while the Agent tool is disabled', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    await h.notifier.notifySubagentChanges();

    h.sessionDisabledTools.value = ['Agent', 'AgentSwarm'];
    h.profileNames.value = ['default', 'deploy'];
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.sessionDisabledTools.value = [];
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileNames.value = ['default', 'deploy', 'reviewer'];
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: reviewer');
  });

  it('still reminds when only AgentSwarm remains available', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    await h.notifier.notifySubagentChanges();

    h.sessionDisabledTools.value = ['Agent'];
    h.profileNames.value = ['default', 'deploy'];
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');
  });

  it('filters reminders through the bound explicit subagent allowlist', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'custom-main', subagents: ['coder'] }),
    });
    h.profileNames.value = ['default', 'custom-main'];
    await h.notifier.notifySubagentChanges();

    h.profileNames.value = ['default', 'custom-main', 'coder', 'deploy'];
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: coder');
    expect(h.reminders[0]?.content).not.toContain('deploy');
  });

  it('diffs the first watch profile change against the startup baseline of a legacy session', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    h.profileNames.value = ['default', 'deploy'];
    h.agentCatalogChange.fire('workspace');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles added: deploy');
  });

  it('notifies when a same-named profile description, whenToUse, or prompt changes and dedups', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    h.profileNames.value = ['default', 'reviewer'];
    h.profileMeta.value = {
      reviewer: { description: '旧评审描述', whenToUse: '旧时机', prompt: '旧正文 ${cwd}' },
    };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileMeta.value = {
      reviewer: { description: '新评审描述', whenToUse: '新时机', prompt: '旧正文 ${cwd}' },
    };
    h.agentCatalogChange.fire('workspace');
    await vi.waitFor(() => {
      expect(h.reminders).toHaveLength(1);
    });
    expect(h.reminders[0]?.variant).toBe('subagents_change');
    expect(h.reminders[0]?.content).toContain('Profiles updated: reviewer (新评审描述; 新时机)');
    expect(h.reminders[0]?.content).not.toContain('Profiles added:');
    expect(h.reminders[0]?.content).not.toContain('Profiles removed:');

    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);

    h.profileMeta.value = {
      reviewer: { description: '新评审描述', whenToUse: '新时机', prompt: '新正文 ${cwd}' },
    };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Profiles updated: reviewer (新评审描述; 新时机)');
  });

  it('detects adding or removing a context placeholder that renders empty in isolation', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    const basePrompt = () => ({ text: 'base', environment: { cwd: '' } });
    const reviewerProfile = (prompt: string): AgentProfile =>
      agentProfileFromFile(
        {
          name: 'reviewer',
          description: '评审',
          override: false,
          prompt,
          path: 'reviewer.md',
          source: 'project',
        },
        basePrompt,
      );
    let currentPrompt = 'Review the code.';
    const catalog = h.ix.get(ISessionAgentProfileCatalog);
    vi.spyOn(catalog, 'list').mockImplementation(() => [
      { name: 'default' } as unknown as AgentProfile,
      reviewerProfile(currentPrompt),
    ]);
    await h.notifier.notifySubagentChanges();

    currentPrompt = 'Review the code.${plugin_sections}';
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles updated: reviewer (评审)');

    currentPrompt = 'Review the code.';
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Profiles updated: reviewer (评审)');
  });

  it('keeps diffing other profiles when a same-named profile systemPrompt throws', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    h.profileNames.value = ['default', 'broken', 'reviewer'];
    h.profileMeta.value = { reviewer: { description: 'v1', prompt: 'body v1' } };
    const catalog = h.ix.get(ISessionAgentProfileCatalog);
    vi.spyOn(catalog, 'list').mockImplementation(() => [
      { name: 'default' } as unknown as AgentProfile,
      {
        name: 'broken',
        systemPrompt: () => {
          throw new Error('prompt build boom');
        },
      } as unknown as AgentProfile,
      {
        name: 'reviewer',
        description: h.profileMeta.value['reviewer']?.description,
        systemPrompt: () => h.profileMeta.value['reviewer']?.prompt ?? '',
      } as unknown as AgentProfile,
    ]);
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileMeta.value = { reviewer: { description: 'v2', prompt: 'body v2' } };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles updated: reviewer (v2)');
  });

  it('seeds a persisted snapshot without subagentProfiles silently before diffing later edits', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'default' }),
    });
    h.profileNames.value = ['default', 'coder'];
    h.profileMeta.value = { coder: { description: 'v1', prompt: 'body v1' } };
    await h.ix.get(IEventDispatcher).dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: ['default', 'coder'],
      }),
    );

    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileMeta.value = { coder: { description: 'v2', prompt: 'body v1' } };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles updated: coder (v2)');
  });

  it('advances beliefs silently for allowlist-hidden updated profiles or when Agent tools are disabled', async () => {
    const h = createHarness({
      profile: makeProfileData({ profileName: 'custom-main', subagents: ['coder'] }),
    });
    h.profileNames.value = ['custom-main', 'coder', 'deploy'];
    h.profileMeta.value = {
      coder: { description: 'coder v1' },
      deploy: { description: 'deploy v1' },
    };
    await h.notifier.notifySubagentChanges();

    h.sessionDisabledTools.value = ['Agent', 'AgentSwarm'];
    h.profileMeta.value = {
      coder: { description: 'coder v2' },
      deploy: { description: 'deploy v2' },
    };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.sessionDisabledTools.value = [];
    h.profileMeta.value = {
      coder: { description: 'coder v2' },
      deploy: { description: 'deploy v3' },
    };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.profileMeta.value = {
      coder: { description: 'coder v3' },
      deploy: { description: 'deploy v3' },
    };
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Profiles updated: coder (coder v3)');
    expect(h.reminders[0]?.content).not.toContain('deploy');
  });
});

describe('notifyWorkspaceDirsChanges', () => {
  it('establishes a baseline, reports additions and removals, and deduplicates equivalent paths', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };

    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(0);

    h.workspaceDirs.additionalDirs = ['/work/B'];
    h.workspaceDirsChange.fire();
    await flushWatch();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('workspace_dirs_change');
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
    expect(h.reminders[0]?.content).toContain(`Default working directory: ${workDir}.`);

    h.workspaceDirs.additionalDirs = ['/work/B/'];
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(1);

    h.workspaceDirs.additionalDirs = [];
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Removed directories: /work/B.');

    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(2);
  });

  it('preserves the workspace baseline across context compaction', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    foldChangeNotifierContextReset(
      h,
      new ContextApplyCompaction({ agentId: 'main', summary: 'summary', compactedCount: 1 }),
    );
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
  });

  it('preserves the workspace baseline across context clear', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    foldChangeNotifierContextReset(h, new ContextClear({ agentId: 'main' }));
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
  });

  it('reports a primary change even when a member cwd keeps the same additional dirs', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: '/work/A' };
    h.workspaceDirs.additionalDirs = ['/work/A'];
    await h.notifier.notifyWorkspaceDirsChanges();

    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(
      `Primary directory for project wm_project: /work/A -> ${workDir}.`,
    );
    expect(h.reminders[0]?.content).not.toContain('Added directories:');
    expect(h.reminders[0]?.content).not.toContain('Removed directories:');
  });

  it('combines a primary swap into one reminder without redundant directory deltas', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.notifyWorkspaceDirsChanges();

    h.workspaceDirs.primaryByWorkspace = { wm_project: '/work/B' };
    h.workspaceDirs.additionalDirs = [workDir];
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain(
      `Primary directory for project wm_project: ${workDir} -> /work/B.`,
    );
    expect(h.reminders[0]?.content).not.toContain('Added directories:');
    expect(h.reminders[0]?.content).not.toContain('Removed directories:');
  });

  it('reports the effective cwd and complete roots for the current workspace primary swap', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { 'workspace-1': '/work/A' };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.notifyWorkspaceDirsChanges();

    h.workspaceDirs.primaryByWorkspace = { 'workspace-1': '/work/B' };
    h.workspaceDirs.additionalDirs = ['/work/A'];
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Default working directory: /work/A -> /work/B.');
    expect(h.reminders[0]?.content).toContain('Effective directories: /work/B, /work/A.');
    expect(h.reminders[0]?.content).not.toContain('Added directories:');
    expect(h.reminders[0]?.content).not.toContain('Removed directories:');

    h.workspaceDirs.additionalDirs = ['/work/A', '/work/C'];
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[1]?.content).toContain('Added directories: /work/C.');
    expect(h.reminders[1]?.content).not.toContain('Removed directories:');
    expect(h.reminders[1]?.content).toContain('Effective directories: /work/B, /work/A, /work/C.');
  });

  it('does not invent a primary change when a project leaves the cwd association', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.notifyWorkspaceDirsChanges();

    h.workspaceDirs.primaryByWorkspace = {};
    h.workspaceDirs.additionalDirs = [];
    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Removed directories: /work/B.');
    expect(h.reminders[0]?.content).not.toContain('Primary directory for project');
  });

  it('serializes rapid changes against the latest durable snapshot', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    h.beforeSnapshotDispatch.handler = async () => {
      entered += 1;
      if (entered === 1) await gate;
    };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    const first = h.notifier.notifyWorkspaceDirsChanges();
    await vi.waitFor(() => {
      expect(entered).toBe(1);
    });
    h.workspaceDirs.additionalDirs = ['/work/B', '/work/C'];
    const second = h.notifier.notifyWorkspaceDirsChanges();
    release();
    await Promise.all([first, second]);
    h.beforeSnapshotDispatch.handler = undefined;

    expect(h.reminders).toHaveLength(2);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
    expect(h.reminders[1]?.content).toContain('Added directories: /work/C.');
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(2);
  });

  it('restores the previous snapshot when muted during snapshot dispatch', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = 0;
    h.beforeSnapshotDispatch.handler = async () => {
      entered += 1;
      if (entered === 1) await gate;
    };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    const pending = h.notifier.notifyWorkspaceDirsChanges();
    await vi.waitFor(() => {
      expect(entered).toBe(1);
    });
    h.notifier.mute();
    release();
    await pending;
    h.beforeSnapshotDispatch.handler = undefined;
    expect(h.reminders).toHaveLength(0);

    h.notifier.unmute();
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
  });

  it('preserves the previous workspace snapshot when beliefs are reseeded', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    await h.notifier.notifyWorkspaceDirsChanges();

    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.notifier.seedBeliefs({ agentsMd: '', agentsMdPaths: [], skillsListing: '' });
    expect(h.reminders).toHaveLength(0);
    await h.notifier.notifyWorkspaceDirsChanges();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
  });

  it('replays a durable workspace snapshot and reports only the new difference', async () => {
    const h = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    h.workspaceDirs.primaryByWorkspace = { wm_project: workDir };
    h.workspaceDirs.additionalDirs = ['/work/B'];
    await h.ix.get(IEventDispatcher).dispatch(
      new ChangeNotifierSnapshotEvent({
        agentId: 'main',
        agentsMdHash: null,
        skillsHash: null,
        subagentNames: null,
        workspacePrimaryByWorkspace: { wm_project: workDir },
        workspaceAdditionalDirs: [],
      }),
    );

    await h.notifier.notifyWorkspaceDirsChanges();

    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.content).toContain('Added directories: /work/B.');
  });

  it('does not notify subagents and resumes main-agent notifications after unmute', async () => {
    const child = createHarness({
      agentId: 'worker',
      profile: makeProfileData({ profileName: 'default' }),
    });
    child.workspaceDirs.additionalDirs = ['/work/B'];
    child.workspaceDirsChange.fire();
    await flushWatch();
    await child.notifier.notifyWorkspaceDirsChanges();
    expect(child.reminders).toHaveLength(0);

    const main = createHarness({ profile: makeProfileData({ profileName: 'default' }) });
    await main.notifier.notifyWorkspaceDirsChanges();
    main.notifier.mute();
    main.workspaceDirs.additionalDirs = ['/work/B'];
    await main.notifier.notifyWorkspaceDirsChanges();
    expect(main.reminders).toHaveLength(0);
    main.notifier.unmute();
    await main.notifier.notifyWorkspaceDirsChanges();
    expect(main.reminders).toHaveLength(1);
  });
});

describe('mute', () => {
  it('suppresses every notification channel after mute', async () => {
    const agentsMdPath = join(workDir, 'AGENTS.md');
    await writeFile(agentsMdPath, 'v1 content');
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `${agentsMdPrompt(agentsMdPath, 'v1 content')}\n\n${LISTING_A}`,
        agentsMdPaths: [agentsMdPath],
      }),
    });
    h.skillListing.value = LISTING_A;

    await h.notifier.notifyAgentsMdChanges();
    await h.beginStep();
    await h.notifier.notifySubagentChanges();
    expect(h.reminders).toHaveLength(0);

    h.notifier.mute();

    await writeFile(agentsMdPath, 'v2 content');
    h.skillListing.value = LISTING_AB;
    h.profileNames.value = ['default', 'deploy'];
    await h.notifier.notifyAgentsMdChanges();
    await h.beginStep();
    await h.notifier.notifySubagentChanges();
    h.instructionsChange.fire([{ path: agentsMdPath, action: 'modified', kind: 'file' }]);
    h.skillCatalogChange.fire('user');
    h.agentCatalogChange.fire('workspace');
    await flushWatch();
    expect(h.reminders).toHaveLength(0);
  });

  it('resumes notifications after unmute', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.notifier.mute();
    h.skillListing.value = LISTING_AB;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    h.notifier.unmute();
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
  });

  it('suppresses an in-flight notification that started before mute', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
      skillReady: gate,
    });
    h.skillListing.value = LISTING_AB;

    const pending = h.beginStep();
    h.notifier.mute();
    release();
    await pending;

    expect(h.reminders).toHaveLength(0);
  });

  it('prepareForReload mutes notifications and restoreAfterFailure unmutes and reconciles', async () => {
    const h = createHarness({
      profile: makeProfileData({
        profileName: 'default',
        systemPrompt: `header\n\n${LISTING_A}\n\nfooter`,
      }),
    });
    h.skillListing.value = LISTING_A;
    await h.beginStep();
    expect(h.reminders).toHaveLength(0);

    const guard = h.notifier.prepareForReload();
    expect(guard.previousSubagentNames).toEqual(['default']);

    h.skillListing.value = LISTING_AB;
    await h.notifier.notifyAllChanges();
    expect(h.reminders).toHaveLength(0);

    await guard.restoreAfterFailure();
    expect(h.reminders).toHaveLength(0);
    await h.beginStep();
    expect(h.reminders).toHaveLength(1);
    expect(h.reminders[0]?.variant).toBe('skills_change');
  });
});

describe('snapshot schema evolution', () => {
  it('parses a legacy record that predates the belief fields', () => {
    const legacy = {
      type: 'changeNotifier.snapshot',
      agentId: 'main',
      agentsMdHash: 'legacy-hash',
      skillsHash: 'legacy-skills-hash',
      subagentNames: ['default'],
      modelPoolAliases: ['k1', 'k2'],
      time: 123,
    };

    const event = event2FromRecord(ChangeNotifierSnapshotEvent, legacy);
    expect(event).toBeDefined();
    const payload = event as unknown as ChangeNotifierSnapshotEvent;
    expect(payload.agentsMdHash).toBe('legacy-hash');
    expect(payload.skillsHash).toBe('legacy-skills-hash');
    expect(payload.subagentNames).toEqual(['default']);
    expect(payload.agentsMdFiles).toBeUndefined();
    expect(payload.modelPool).toBeUndefined();
    expect(payload.subagentProfiles).toBeUndefined();
  });
});
