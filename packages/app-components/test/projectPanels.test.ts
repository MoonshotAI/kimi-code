// @vitest-environment jsdom
import { createApp, h, nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { agentStatesStore, modelsStore, projectsStore, sessionsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
import { createFakeKimiWebApi } from '@moonshot-ai/app-client/testing';
import type { AppProjectDetail, AppProjectSummary, AppProjectThread } from '@moonshot-ai/app-core/api';
import ProjectsHub from '../src/projects/ProjectsHub.vue';
import ProjectPanel from '../src/projects/ProjectPanel.vue';
import ProjectOverviewPanel from '../src/projects/ProjectOverviewPanel.vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: {
    props: ['text'],
    template: '<div class="md-stub">{{ text }}</div>',
  },
}));

const mountedApps: Array<{ unmount: () => void; host: HTMLElement }> = [];

function mountComponent(
  component: Component,
  props: Record<string, unknown>,
  options?: { locale?: 'en' | 'zh' },
): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(component, props) });
  app.use(createKimiI18n({ locale: options?.locale ?? 'en' }));
  app.mount(host);
  mountedApps.push({ unmount: () => app.unmount(), host });
  return host;
}

function makeProjectDetail(overrides: Partial<AppProjectDetail> = {}): AppProjectDetail {
  return {
    id: 'proj_1',
    name: 'Kimi Research',
    description: 'Deep synthesis workspace',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T01:00:00.000Z',
    fileCount: 1,
    memoryCount: 2,
    roleCount: 0,
    files: [
      {
        id: 'file_1',
        name: 'architecture.md',
        kind: 'file',
        path: '/repo/docs/architecture.md',
        mimeType: 'text/markdown',
        createdAt: '2026-12-20T00:10:00.000Z',
        updatedAt: '2026-12-20T00:10:00.000Z',
      },
      {
        id: 'link_1',
        name: 'API Spec',
        kind: 'link',
        path: 'https://platform.moonshot.cn/docs',
        createdAt: '2026-12-20T00:12:00.000Z',
        updatedAt: '2026-12-20T00:12:00.000Z',
      },
      {
        id: 'text_1',
        name: 'Latency Target',
        kind: 'text',
        path: '',
        content: 'P99 under 150ms',
        createdAt: '2026-12-20T00:15:00.000Z',
        updatedAt: '2026-12-20T00:15:00.000Z',
      },
    ],
    instructions: 'Always verify contracts before editing.',
    memory: [
      {
        file: 'MEMORY.md',
        isIndex: true,
        updatedAt: '2026-12-20T00:10:00.000Z',
        size: 120,
      },
      {
        file: 'design.md',
        isIndex: false,
        updatedAt: '2026-12-20T00:20:00.000Z',
        size: 340,
      },
    ],
    outputs: [
      {
        id: 'out_1',
        name: 'report.md',
        path: 'outputs/report.md',
        size: 2048,
        mimeType: 'text/markdown',
        updatedAt: '2026-12-20T00:45:00.000Z',
      },
    ],
    roles: [],
    paths: {
      rootDir: '/tmp/projects/proj_1',
      filesDir: '/tmp/projects/proj_1/files',
      memoryDir: '/tmp/projects/proj_1/memory',
      outputsDir: '/tmp/projects/proj_1/outputs',
      rolesDir: '/tmp/projects/proj_1/roles',
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  initClientApi(createFakeKimiWebApi());
});

afterEach(() => {
  while (mountedApps.length > 0) {
    const entry = mountedApps.pop()!;
    entry.unmount();
    entry.host.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetClientApi();
  projectsStore().resetProjects();
  agentStatesStore().$resetSession('sess_1');
  sessionsStore().activeSessionId = undefined;
  modelsStore().models = [];
  workspacesStore().workspaces = [];
});

describe('Projects Beta UI panels', () => {
  it('renders ProjectsHub cards and emits openProject', async () => {
    const store = projectsStore();
    vi.spyOn(store, 'loadProjects').mockResolvedValue([]);
    const summary: AppProjectSummary = {
      id: 'proj_alpha',
      name: 'Alpha Project',
      description: 'Core architecture work',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T01:00:00.000Z',
      fileCount: 3,
      memoryCount: 2,
      roleCount: 1,
      files: [],
    };
    store.projects = [summary];
    store.listLoaded = true;

    const opened: AppProjectSummary[] = [];
    const host = mountComponent(
      ProjectsHub,
      {
        onOpenProject: (p: AppProjectSummary) => opened.push(p),
      },
      { locale: 'en' },
    );
    await nextTick();

    expect(host.textContent).toContain('Alpha Project');
    expect(host.textContent).toContain('Core architecture work');
    host.querySelector<HTMLElement>('.ph-card')?.click();
    expect(opened.map((p) => p.id)).toEqual(['proj_alpha']);
  });

  it('renders ProjectPanel with inline title/description editing, bookmarks context list, outputs, and conversational role creation', async () => {
    const store = projectsStore();
    const detail = makeProjectDetail();
    store.detailById = { [detail.id]: detail };
    vi.spyOn(store, 'loadProject').mockResolvedValue(detail);
    const updateSpy = vi.spyOn(store, 'updateProject').mockResolvedValue(detail);

    const rolePrompts: string[] = [];
    const host = mountComponent(
      ProjectPanel,
      {
        projectId: detail.id,
        onRequestCreateRole: (prompt: string) => rolePrompts.push(prompt),
      },
      { locale: 'en' },
    );
    await nextTick();

    expect(host.textContent).toContain('Kimi Research');
    expect(host.textContent).toContain('Deep synthesis workspace');
    expect(host.textContent).toContain('Always verify contracts before editing.');
    expect(host.textContent).toContain('architecture.md');
    expect(host.textContent).toContain('API Spec');
    expect(host.textContent).toContain('Latency Target');
    expect(host.textContent).toContain('report.md');
    expect(host.querySelector('button[aria-label="Edit name and description"]')).toBeNull();
    expect(host.querySelector('button[aria-label="All projects"]')).toBeNull();

    const titleEl = host.querySelector<HTMLElement>('.pp-title.pp-inline-editable');
    expect(titleEl).not.toBeNull();
    titleEl?.click();
    await nextTick();

    const titleInput = host.querySelector<HTMLInputElement>('.pp-inline-title-input');
    expect(titleInput).not.toBeNull();
    titleInput!.value = 'Kimi Research v2';
    titleInput!.dispatchEvent(new Event('input', { bubbles: true }));
    titleInput!.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(updateSpy).toHaveBeenCalledWith('proj_1', { name: 'Kimi Research v2' });

    const descEl = host.querySelector<HTMLElement>('.pp-desc.pp-inline-editable');
    expect(descEl).not.toBeNull();
    descEl?.click();
    await nextTick();

    const descInput = host.querySelector<HTMLTextAreaElement>('.pp-inline-desc-input');
    expect(descInput).not.toBeNull();
    descInput!.value = 'Updated workspace scope';
    descInput!.dispatchEvent(new Event('input', { bubbles: true }));
    descInput!.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(updateSpy).toHaveBeenCalledWith('proj_1', { description: 'Updated workspace scope' });

    const addRoleBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('.pp-roles-section button')).find(
      (btn) => btn.textContent?.includes('Add role'),
    );
    expect(addRoleBtn).toBeDefined();
    addRoleBtn?.click();
    await nextTick();
    expect(rolePrompts).toHaveLength(1);
    expect(rolePrompts[0]).toContain('custom role');
  });

  it('sends the role creation prompt in the current app language, also after switching it', async () => {
    const store = projectsStore();
    const detail = makeProjectDetail({ name: 'Launch Plan' });
    store.detailById = { [detail.id]: detail };
    vi.spyOn(store, 'loadProject').mockResolvedValue(detail);
    const i18n = createKimiI18n({ locale: 'zh' });
    const inLocale = (locale: 'en' | 'zh', key: string) => i18n.global.t(key, {}, { locale });
    const prompt = { en: inLocale('en', 'projects.panel.roles.createRolePrompt'), zh: inLocale('zh', 'projects.panel.roles.createRolePrompt') };
    expect(prompt.zh).not.toBe(prompt.en);
    const rolePrompts: string[] = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp({
      render: () =>
        h(ProjectPanel, { projectId: detail.id, onRequestCreateRole: (prompt: string) => rolePrompts.push(prompt) }),
    });
    app.use(i18n);
    app.mount(host);
    mountedApps.push({ unmount: () => app.unmount(), host });
    await nextTick();

    const addRoleButton = (label: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('.pp-roles-section button')).find((btn) =>
        btn.textContent?.includes(label),
      );
    addRoleButton(inLocale('zh', 'projects.panel.roles.addRole'))?.click();
    i18n.global.locale.value = 'en';
    await nextTick();
    addRoleButton(inLocale('en', 'projects.panel.roles.addRole'))?.click();

    expect(rolePrompts).toEqual([prompt.zh, prompt.en]);
  });

  it('renders ProjectOverviewPanel with status groups and model display names (never raw IDs)', async () => {
    const store = projectsStore();
    vi.spyOn(store, 'loadSessionThreads').mockResolvedValue([]);
    modelsStore().models = [
      {
        id: 'kimi-k2.5-raw-id',
        provider: 'managed:kimi-code',
        model: 'kimi-k2.5-raw-id',
        displayName: 'Kimi K2.5',
        maxContextSize: 200000,
        supportEfforts: ['low', 'medium', 'high'],
      },
    ];
    const threads: AppProjectThread[] = [
      {
        id: 'thread_1',
        title: 'API Schema Audit',
        brief: 'Audit routes',
        status: 'waiting_on_you',
        model: 'kimi-k2.5-raw-id',
        thinking: 'high',
        statusNote: 'Approve contract update?',
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:10:00.000Z',
      },
      {
        id: 'thread_2',
        title: 'Frontend Polishing',
        brief: 'Refine spacing',
        status: 'working',
        model: 'kimi-k2.5-raw-id',
        thinking: 'medium',
        turnProgress: [
          { content: 'Audit CSS tokens', status: 'completed' },
          { content: 'Align headers', status: 'in_progress' },
        ],
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:12:00.000Z',
      },
    ];
    store.setSessionThreads('sess_1', threads);
    agentStatesStore().setUsage('sess_1', 'thread_2', {
      inputTokens: 170000,
      outputTokens: 2000,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 170000,
      contextLimit: 200000,
      turnCount: 3,
    });

    const opened: AppProjectThread[] = [];
    const host = mountComponent(
      ProjectOverviewPanel,
      {
        sessionId: 'sess_1',
        projectId: 'proj_1',
        onOpenThread: (th: AppProjectThread) => opened.push(th),
      },
      { locale: 'en' },
    );
    await nextTick();

    expect(host.textContent).toContain('API Schema Audit');
    expect(host.textContent).toContain('Approve contract update?');
    expect(host.textContent).toContain('Frontend Polishing');
    expect(host.textContent).toContain('Align headers');
    expect(host.textContent).toContain('Kimi K2.5');
    expect(host.textContent).toContain('85%');
    expect(host.textContent).toContain('166k / 195k');
    expect(host.textContent).not.toContain('kimi-k2.5-raw-id');
    expect(host.textContent).not.toContain('thread_1');

    host.querySelector<HTMLElement>('.ov-card')?.click();
    expect(opened.map((th) => th.id)).toEqual(['thread_1']);
    expect(host.querySelector('select')).toBeNull();
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host.textContent).not.toContain('New thread');

    const configBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Configure"]');
    expect(configBtn).not.toBeNull();
    configBtn?.click();
    await nextTick();
    expect(document.body.querySelector('select')).toBeNull();
    expect(document.body.querySelectorAll('[role="combobox"]').length).toBeGreaterThanOrEqual(2);
  });

  it('preserves multi-folder workspaces by workspaceId in ProjectsHub and uses app-ui Select', async () => {
    const store = projectsStore();
    vi.spyOn(store, 'loadProjects').mockResolvedValue([]);
    const createSpy = vi.spyOn(store, 'createProject').mockResolvedValue(
      makeProjectDetail({
        id: 'proj_multi',
        name: 'Fullstack Release',
        workspaceId: 'ws_multi',
        workspacePath: '/work/frontend',
      }),
    );

    workspacesStore().workspaces = [
      {
        id: 'ws_single',
        name: 'frontend',
        root: '/work/frontend',
        kind: 'implicit',
        additionalDirs: [],
        sessionCount: 1,
      },
      {
        id: 'ws_multi',
        name: 'Fullstack App',
        root: '/work/frontend',
        kind: 'managed',
        additionalDirs: ['/work/backend', '/work/shared'],
        sessionCount: 2,
      },
    ];
    store.projects = [
      {
        id: 'proj_existing',
        name: 'Existing Multi',
        description: 'Multi-folder card',
        workspaceId: 'ws_multi',
        workspacePath: '/work/frontend',
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T01:00:00.000Z',
        files: [],
      },
    ];
    store.listLoaded = true;

    const host = mountComponent(ProjectsHub, {}, { locale: 'en' });
    await nextTick();

    expect(host.textContent).toContain('Fullstack App · 3 folders');
    expect(host.querySelector('button[aria-label="New chat"]')).toBeNull();

    const newBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('New project'),
    );
    newBtn?.click();
    await nextTick();

    const nameInput = document.body.querySelector<HTMLInputElement>('input[placeholder*="Q3 Product Launch"]');
    expect(nameInput).not.toBeNull();
    nameInput!.value = 'Fullstack Release';
    nameInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    const combo = document.body.querySelector<HTMLButtonElement>('[role="combobox"]');
    expect(combo).not.toBeNull();
    combo?.click();
    await nextTick();

    const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    const multiOpt = options.find((opt) => opt.textContent?.includes('Fullstack App'));
    expect(multiOpt).toBeDefined();
    expect(multiOpt?.textContent).toContain('3 folders');
    multiOpt?.click();
    await nextTick();

    expect(document.body.textContent).toContain('3 folders · frontend, backend, shared');

    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[type="submit"]')).find(
      (b) => b.textContent?.includes('Create project'),
    );
    expect(submitBtn?.disabled).toBe(false);
    submitBtn?.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await nextTick();

    expect(createSpy).toHaveBeenCalledWith({
      name: 'Fullstack Release',
      description: undefined,
      workspaceId: 'ws_multi',
      workspacePath: '/work/frontend',
      instructions: undefined,
    });
  });
});
