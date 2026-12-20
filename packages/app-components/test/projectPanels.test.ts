// @vitest-environment jsdom
import { createApp, h, nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { initClientApi, resetClientApi } from '@moonshot-ai/app-client/client';
import { modelsStore, projectsStore, sessionsStore, workspacesStore } from '@moonshot-ai/app-client/stores';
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
        kind: 'uploaded',
        path: 'files/architecture.md',
        size: 1024,
        mimeType: 'text/markdown',
        addedAt: '2026-12-20T00:10:00.000Z',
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
      instructionsPath: '/tmp/projects/proj_1/instructions.md',
      filesDir: '/tmp/projects/proj_1/files',
      memoryDir: '/tmp/projects/proj_1/memory',
      outputsDir: '/tmp/projects/proj_1/outputs',
      agentsDir: '/tmp/projects/proj_1/agents',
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

  it('renders ProjectPanel with direct metadata edit, memory protection, and outputs', async () => {
    const store = projectsStore();
    const detail = makeProjectDetail();
    store.detailById = { [detail.id]: detail };
    vi.spyOn(store, 'loadProject').mockResolvedValue(detail);
    const updateSpy = vi.spyOn(store, 'updateProject').mockResolvedValue(detail);

    const host = mountComponent(ProjectPanel, { projectId: detail.id }, { locale: 'en' });
    await nextTick();

    expect(host.textContent).toContain('Kimi Research');
    expect(host.textContent).toContain('architecture.md');
    expect(host.textContent).toContain('report.md');
    expect(host.textContent).toContain('MEMORY.md');
    expect(host.textContent).toContain('design.md');
    expect(host.textContent).not.toContain('Refresh');

    const editMetaBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit name and description"]');
    expect(editMetaBtn).not.toBeNull();
    editMetaBtn?.click();
    await nextTick();

    const saveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.trim() === 'Save',
    );
    expect(saveBtn).toBeDefined();
    saveBtn?.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await nextTick();
    expect(updateSpy).toHaveBeenCalledWith('proj_1', {
      name: 'Kimi Research',
      description: 'Deep synthesis workspace',
    });

    const memoryRows = Array.from(host.querySelectorAll<HTMLElement>('.pp-row')).filter((row) =>
      row.textContent?.includes('MEMORY.md') || row.textContent?.includes('design.md'),
    );
    const indexRow = memoryRows.find((r) => r.textContent?.includes('MEMORY.md'));
    const topicRow = memoryRows.find((r) => r.textContent?.includes('design.md'));
    expect(indexRow?.querySelector('button[aria-label="Delete note"]')).toBeNull();
    expect(topicRow?.querySelector('button[aria-label="Delete note"]')).not.toBeNull();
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
