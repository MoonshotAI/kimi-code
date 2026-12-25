import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, watch } from 'vue';
import type { AppProjectDetail, AppProjectSummary, AppProjectThread, AppSession } from '../../../src/renderer/core/api';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { handleProjectPushEvent } from '../../../src/renderer/client/composables/projectEvents';
import { projectsStore } from '../../../src/renderer/client/stores/projects';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { configStore } from '../../../src/renderer/client/stores/config';
import { threadMentionCandidates, withThreadReferences } from '../../../src/renderer/client/lib/threadReferences';
import { useMentionMenu } from '../../../src/renderer/client/composables/useMentionMenu';
import { useSessionViews } from '../../../src/renderer/client/composables/useSessionViews';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const SAMPLE_SUMMARY: AppProjectSummary = {
  id: 'proj_1',
  name: 'Alpha Project',
  description: 'Beta workspace',
  files: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const SAMPLE_DETAIL: AppProjectDetail = {
  ...SAMPLE_SUMMARY,
  instructions: 'Follow rules',
  memory: [],
  outputs: [],
  pins: [],
  roles: [],
  paths: {
    rootDir: '/tmp/projects/proj_1',
    filesDir: '/tmp/projects/proj_1/files',
    memoryDir: '/tmp/projects/proj_1/memory',
    outputsDir: '/tmp/projects/proj_1/outputs',
    rolesDir: '/tmp/projects/proj_1/roles',
  },
};

const SAMPLE_THREAD: AppProjectThread = {
  id: 'thread_fe',
  title: 'Frontend UI',
  brief: 'Build panels',
  role: 'frontend',
  status: 'working',
  model: 'claude-sonnet',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T01:00:00.000Z',
};

const SAMPLE_THREAD_WAITING: AppProjectThread = {
  id: 'thread_db',
  title: 'Database Schema',
  brief: 'Design tables',
  status: 'waiting_on_you',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:30:00.000Z',
};

describe('projectsStore and thread references', () => {
  beforeEach(() => {
    projectActions().resetProjects();
    sessionsStore().sessions = [];
    sessionsStore().activeSessionId = null;
    configStore().homeDir = '/home/kimi';
  });

  afterEach(() => {
    projectActions().resetProjects();
    sessionsStore().sessions = [];
    sessionsStore().activeSessionId = null;
    resetClientApi();
  });

  it('loads projects, details, and applies WS push events live', async () => {
    const getProject = vi
      .fn()
      .mockResolvedValueOnce(SAMPLE_DETAIL)
      .mockResolvedValueOnce({ ...SAMPLE_DETAIL, instructions: 'Updated instructions' });
    const listProjects = vi.fn().mockResolvedValue([SAMPLE_SUMMARY]);
    const listSessionThreads = vi.fn().mockResolvedValue([SAMPLE_THREAD, SAMPLE_THREAD_WAITING]);

    initClientApi(createFakeKimiWebApi({ listProjects, getProject, listSessionThreads }));

    await projectActions().loadProjects();
    await projectActions().loadProject('proj_1');
    expect(projectsStore().projects).toHaveLength(1);
    expect(projectsStore().detailById['proj_1']?.instructions).toBe('Follow rules');

    expect(
      handleProjectPushEvent({
        type: 'projectUpdated',
        projectId: 'proj_1',
        areas: ['instructions'],
        updatedAt: '2026-01-01T02:00:00.000Z',
      }),
    ).toBe(true);
    await vi.waitFor(() => {
      expect(projectsStore().detailById['proj_1']?.instructions).toBe('Updated instructions');
    });

    expect(
      handleProjectPushEvent({
        type: 'sessionThreadsUpdated',
        sessionId: 'sess_1',
        threadId: 'thread_fe',
      }),
    ).toBe(true);
    await vi.waitFor(() => {
      expect(projectsStore().threadsFor('sess_1')).toHaveLength(2);
    });

    expect(
      handleProjectPushEvent({
        type: 'projectUpdated',
        projectId: 'proj_1',
        areas: ['deleted'],
        updatedAt: '2026-01-01T03:00:00.000Z',
      }),
    ).toBe(true);
    expect(projectsStore().projects).toHaveLength(0);
    expect(projectsStore().detailById['proj_1']).toBeUndefined();
  });

  it('takes over many continued threads in one change and keeps newer ones', async () => {
    const thread = (index: number, status: AppProjectThread['status'], updatedAt: string): AppProjectThread =>
      ({ id: `t${index}`, title: `T${index}`, brief: '', status, createdAt: updatedAt, updatedAt });
    const before = Array.from({ length: 1000 }, (_, index) => thread(index, 'interrupted', '2026-01-01T00:00:00.000Z'));
    before[7] = thread(7, 'done', '2026-03-01T00:00:00.000Z');
    initClientApi(createFakeKimiWebApi({
      continueSessionThreads: async () => before.map((_, index) => thread(index, 'working', '2026-02-01T00:00:00.000Z')),
    }));
    const store = projectsStore();
    projectActions().setSessionThreads('sess_many', before);
    let changes = 0;
    const stop = watch(() => store.threadsBySession['sess_many'], () => { changes += 1; }, { flush: 'sync' });
    await projectActions().continueInterrupted('sess_many');
    stop();
    expect(changes).toBe(1);
    const statuses = store.threadsFor('sess_many').map((item) => item.status);
    expect(statuses.filter((status) => status === 'working')).toHaveLength(999);
    expect(statuses[7]).toBe('done');
  });

  it('sorts thread mention candidates by priority and renders <referenced_threads>', () => {
    const candidates = threadMentionCandidates([SAMPLE_THREAD, SAMPLE_THREAD_WAITING]);
    expect(candidates.map((c) => c.id)).toEqual(['thread_db', 'thread_fe']);

    const session: AppSession = {
      id: 'sess_1',
      title: 'Coord',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      busy: false,
      archived: false,
      cwd: '/repo',
      model: 'claude-sonnet',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalCostUsd: 0,
        contextTokens: 0,
        contextLimit: 0,
        turnCount: 0,
      },
      messageCount: 0,
      workspaceId: 'ws_1',
      projectId: 'proj_1',
    };
    sessionsStore().sessions = [session];
    sessionsStore().activeSessionId = 'sess_1';
    projectActions().setSessionThreads('sess_1', [SAMPLE_THREAD, SAMPLE_THREAD_WAITING]);

    const expanded = withThreadReferences('Check [Frontend UI](kimi-code://threads/thread_fe) please');
    expect(expanded).toContain('<referenced_threads>');
    expect(expanded).toContain(
      '<thread id="thread_fe" title="Frontend UI" status="working" log="/home/kimi/sessions/ws_1/sess_1/agents/thread_fe/wire.jsonl" />',
    );
  });

  it('offers and selects thread mentions in useMentionMenu', async () => {
    const text = ref('@front');
    const editorRef = ref({
      selectionStart: 6,
      setSelectionRange: () => {},
      focus: () => {},
    });
    const inserted: unknown[] = [];

    const menu = useMentionMenu({
      text,
      editorRef,
      searchFiles: () => undefined,
      threads: () => threadMentionCandidates([SAMPLE_THREAD, SAMPLE_THREAD_WAITING]),
      insertMention: (entry, range) => inserted.push({ entry, range }),
    });

    menu.update();
    await nextTick();

    expect(menu.open.value).toBe(true);
    expect(menu.items.value[0]).toMatchObject({
      kind: 'thread',
      thread: { id: 'thread_fe', title: 'Frontend UI' },
    });

    menu.select(menu.items.value[0]!);
    expect(inserted).toEqual([
      {
        entry: { kind: 'thread', name: 'Frontend UI', path: 'thread_fe' },
        range: { start: 0, end: 6 },
      },
    ]);
  });

  it('partitions project sessions in sidebar views and merges pending project messages + optimistic thread prompts', () => {
    const projectSession: AppSession = {
      id: 'sess_proj',
      title: 'Alpha Project',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T02:00:00.000Z',
      busy: false,
      archived: false,
      cwd: '/repo',
      model: 'claude-sonnet',
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalCostUsd: 0,
        contextTokens: 0,
        contextLimit: 0,
        turnCount: 0,
      },
      messageCount: 0,
      workspaceId: 'ws_1',
      projectId: 'proj_1',
    };
    const regularSession: AppSession = {
      ...projectSession,
      id: 'sess_regular',
      title: 'Normal Chat',
      lastPrompt: 'Hello',
      messageCount: 2,
      projectId: undefined,
    };
    sessionsStore().sessions = [projectSession, regularSession];

    const views = useSessionViews();
    expect(views.projectSessions.value.map((s) => s.id)).toEqual(['sess_proj']);
    expect(views.flatSessionsAll.value.map((s) => s.id)).toEqual(['sess_regular']);

    initClientApi(createFakeKimiWebApi());
    projectsStore().setSessionPendingMessages('sess_proj', [
      {
        id: 'pmsg_1',
        from: 'main',
        fromLabel: 'Coordinator',
        to: 'thread_fe',
        targetLabel: 'Frontend UI',
        summary: 'Forwarded request',
        content: 'Please update CSS tokens',
        delivery: 'turn',
        forwarded: true,
        note: 'High priority',
        createdAt: '2026-01-01T02:01:00.000Z',
      },
    ]);
    const pendingTurns = projectsStore().pendingProjectMessageTurnsFor('sess_proj', 'thread_fe', [], 1);
    expect(pendingTurns).toHaveLength(1);
    expect(pendingTurns[0]?.projectMessage).toMatchObject({
      pending: true,
      forwarded: true,
      note: 'High priority',
    });

    projectsStore().setThreadQueue('sess_proj', 'thread_fe', [
      { promptId: 'q_1', content: [{ type: 'text', text: 'Check dark mode too' }] },
    ]);
    expect(projectActions().queuedThreadPromptsFor('sess_proj', 'thread_fe')).toHaveLength(1);
  });
});
