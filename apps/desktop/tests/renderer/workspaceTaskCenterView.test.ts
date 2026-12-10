// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n, KimiI18nKey } from '@moonshot-ai/app-i18n';
import type { TaskCenterTarget } from '@moonshot-ai/app-core/lib';

const api = vi.hoisted(() => ({ getMeta: vi.fn(), listSessions: vi.fn(), listWorkspaceTasks: vi.fn(), getWorkspaceTask: vi.fn(),
  runWorkspaceTask: vi.fn(), cancelWorkspaceTask: vi.fn(), getWorkspaceTaskRun: vi.fn(), listWorkspaceTaskRuns: vi.fn(), getMarketCardRun: vi.fn(), getSessionMediaBlob: vi.fn() }));
const device = vi.hoisted(() => vi.fn(() => api));
const connection = ref('connected');
const workspaceHost = ref<string | undefined>('remote');
const extraProjects = ref<Array<{ id: string; name: string; hostId?: string }>>([]);
const noProjects = ref(false);
const session = { id: 's', workspaceId: 'w', hostId: 'remote', title: 'Source' };
const target = ref<TaskCenterTarget | { kind: 'overview' }>({ workspaceId: 'w' });
const client = { taskCenterTarget: target, openTaskCenter: (page: TaskCenterTarget | { kind: 'overview' } = { kind: 'overview' }) => { target.value = page; }, sessionsForView: ref([session]), activeSessionId: ref('s'), loadAllSessions: vi.fn(),
  experimentalFlags: ref<Record<string, boolean>>({}) };
vi.mock('../../../../packages/app-client/src/client/api', () => ({ getClientApi: () => api, getDeviceApi: device }));
vi.mock('@moonshot-ai/app-client/client', () => ({ useKimiWebClient: () => client, getClientApi: () => api, getDeviceApi: device }));
vi.mock('@moonshot-ai/app-client/stores', () => ({ connectionStore: () => ({ get connection() { return connection.value; } }),
  sessionsStore: () => ({ sessions: [session] }),
  hostsStore: () => ({ displayState: () => 'ready', hostLabel: (id: string) => `Device ${id}` }),
  formatTime: () => 'now', workspacesStore: () => ({
    get workspaceById() { return new Map(this.workspacesView.map(project => [project.id, project])); },
    get workspacesView() { return noProjects.value ? [] : [{ id: 'w', name: 'Project One', hostId: workspaceHost.value }, ...extraProjects.value]; },
    sessionBelongsToWorkspace: () => true,
  }) }));
vi.mock('@moonshot-ai/app-components', async () => ({
  WorkspaceTaskCenter: (await import('../../../../packages/app-components/src/task-center/WorkspaceTaskCenter.vue')).default,
  TaskRunDetail: (await import('../../../../packages/app-components/src/task-center/TaskRunDetail.vue')).default,
  MarketCardEvidence: (await import('../../../../packages/app-components/src/market-cards/MarketCardEvidence.vue')).default,
  SearchSessionsDialog: { props: ['sessions'], setup: (props: { sessions: { title: string }[] }) => () => h('div', props.sessions.map(row => row.title).join(', ')) }, FilePreview: { props: ['file', 'documentBlob'], setup: (props: { file?: { content: string } }) => () => h('div', props.file?.content) },
}));
vi.mock('../../../../packages/app-components/src/FilePreview.vue', () => ({ default: {} }));
import View from '../../src/renderer/components/WorkspaceTaskCenterView.vue';
import WorkspaceTaskProject from '../../src/renderer/components/WorkspaceTaskProject.vue';

afterEach(() => { document.body.replaceChildren(); target.value = { workspaceId: 'w' }; extraProjects.value = []; noProjects.value = false; client.activeSessionId.value = 's'; client.experimentalFlags.value = {}; vi.useRealTimers(); vi.clearAllMocks(); });
async function mount(locale = 'en') {
  const host = document.createElement('div');
  const conversation = vi.fn();
  const i18n = createKimiI18n({ locale });
  const app = createApp(View, { onConversation: conversation }).use(i18n);
  app.provide(KimiI18nKey, { t: (key, params) => i18n.global.t(key, params as never), get locale() { return i18n.global.locale.value; } });
  document.body.append(host);
  app.mount(host);
  await vi.advanceTimersByTimeAsync(0);
  return { host: document.body, conversation, app, i18n };
}

async function mountDialog() {
  const dialogTarget = ref<Extract<TaskCenterTarget, { taskId: string }>>({ workspaceId: 'w', sessionId: 's', taskId: 't', expectedHostId: 'remote' });
  const visible = ref(true);
  const open = vi.fn((page: TaskCenterTarget) => {
    if (page.taskId) dialogTarget.value = page;
  });
  const close = vi.fn(() => { visible.value = false; });
  const conversation = vi.fn();
  const host = document.createElement('div');
  const i18n = createKimiI18n({ locale: 'en' });
  const app = createApp({ render: () => h('div', [
    h('p', { 'data-testid': 'conversation' }, 'Current conversation'),
    visible.value ? h(WorkspaceTaskProject, { workspaceId: 'w', dialogTarget: dialogTarget.value, onOpen: open, onClose: close, onConversation: conversation }) : null,
  ]) }).use(i18n);
  app.provide(KimiI18nKey, { t: (key, params) => i18n.global.t(key, params as never), get locale() { return i18n.global.locale.value; } });
  document.body.append(host);
  app.mount(host);
  await vi.advanceTimersByTimeAsync(0);
  return { host: document.body, app, open, close, conversation, dialogTarget };
}

it('shows all projects and keeps matching task IDs bound to their own host', async () => {
  vi.useFakeTimers();
  client.openTaskCenter();
  extraProjects.value = [{ id: 'second', name: 'Project Two', hostId: 'remote-two' }];
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listSessions.mockResolvedValue({ items: [] });
  api.listWorkspaceTasks.mockImplementation(async (workspaceId: string) => ({ items: [{
    workspaceId, sessionId: 's', taskId: 'same', task: { prompt: `Report for ${workspaceId}`, cron: '* * * * *' },
    planState: 'active', runCondition: 'idle', sourceLoaded: true, hasUnresolvedExecution: false, timeZone: 'UTC',
  }], incompleteSessionIds: [] }));
  api.runWorkspaceTask.mockResolvedValue({ executionId: 'run-second' });
  api.getWorkspaceTask.mockResolvedValue({ workspaceId: 'second', sessionId: 's', taskId: 'same', task: { prompt: 'Report for second', cron: '* * * * *' }, planState: 'active', timeZone: 'UTC' });
  api.listWorkspaceTaskRuns.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  const { host, app } = await mount();
  try {
    expect(host.textContent).toContain('Project One');
    expect(host.textContent).toContain('Project Two');
    expect(host.querySelectorAll('.task-card')).toHaveLength(2);
    const second = host.querySelector('[data-workspace-id="second"]')!;
    second.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
    await nextTick();
    [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === 'Run now')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.runWorkspaceTask).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'second', sessionId: 's', taskId: 'same' }), expect.anything(), expect.objectContaining({ expectedHostId: 'remote-two' }));
    expect(host.querySelector('[data-workspace-id="w"]')?.textContent).not.toContain('Execution request accepted');
    second.querySelector<HTMLButtonElement>('.instruction')!.click();
    await nextTick();
    expect(target.value).toEqual({ workspaceId: 'second', sessionId: 's', taskId: 'same', expectedHostId: 'remote-two' });
    host.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    await nextTick();
    expect(target.value).toEqual({ kind: 'overview' });
    expect(host.querySelectorAll('.task-card')).toHaveLength(2);
  } finally { app.unmount(); api.listWorkspaceTasks.mockReset(); }
});

it('keeps successful project tasks visible when another project cannot be read', async () => {
  vi.useFakeTimers();
  client.openTaskCenter();
  extraProjects.value = [{ id: 'second', name: 'Project Two', hostId: 'remote-two' }];
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listSessions.mockResolvedValue({ items: [] });
  api.listWorkspaceTasks.mockImplementation(async (workspaceId: string) => {
    if (workspaceId === 'second') throw new Error('Remote task list failed');
    return { items: [{ workspaceId, sessionId: 's', taskId: 't', task: { prompt: 'Keep this task', cron: '* * * * *' }, planState: 'active', timeZone: 'UTC' }], incompleteSessionIds: [] };
  });
  const { host, app } = await mount();
  try {
    expect(host.textContent).toContain('Keep this task');
    expect(host.querySelector('[data-workspace-id="second"]')?.textContent).toContain('Remote task list failed');
    expect(host.querySelectorAll('.task-card')).toHaveLength(1);
  } finally { app.unmount(); api.listWorkspaceTasks.mockReset(); }
});

it('preserves an in-flight run and its confirmation when a project is renamed in the overview', async () => {
  vi.useFakeTimers();
  client.openTaskCenter();
  extraProjects.value = [{ id: 'second', name: 'Project Two', hostId: 'remote-two' }];
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listSessions.mockResolvedValue({ items: [] });
  api.listWorkspaceTasks.mockImplementation(async (workspaceId: string) => ({ items: [{
    workspaceId, sessionId: 's', taskId: 'task', task: { prompt: 'Scheduled report', cron: '* * * * *' },
    planState: 'active', runCondition: 'idle', sourceLoaded: true, hasUnresolvedExecution: false, timeZone: 'UTC',
  }], incompleteSessionIds: [] }));
  let resolveRun!: (result: { executionId: string }) => void;
  api.runWorkspaceTask.mockReturnValue(new Promise<{ executionId: string }>(resolve => { resolveRun = resolve; }));
  const { host, app } = await mount();
  try {
    const project = host.querySelector('[data-workspace-id="second"]')!;
    project.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
    await nextTick();
    [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === 'Run now')!.click();
    await nextTick();
    const signal = api.runWorkspaceTask.mock.calls[0]![2].signal as AbortSignal;
    extraProjects.value = [{ id: 'second', name: 'Renamed Project', hostId: 'remote-two' }];
    await nextTick();
    expect(project.textContent).toContain('Renamed Project');
    expect(signal.aborted).toBe(false);
    resolveRun({ executionId: 'run-second' });
    await vi.advanceTimersByTimeAsync(0);
    expect(project.textContent).toContain('Execution request accepted');
    extraProjects.value = [{ id: 'second', name: 'Project Two Again', hostId: 'remote-two' }];
    await nextTick();
    expect(project.textContent).toContain('Execution request accepted');
    expect(api.runWorkspaceTask).toHaveBeenCalledTimes(1);
  } finally { app.unmount(); resolveRun({ executionId: 'run-second' }); api.listWorkspaceTasks.mockReset(); }
});

it('opens an empty overview with no project and offers to add one without making task requests', async () => {
  vi.useFakeTimers();
  noProjects.value = true;
  client.openTaskCenter();
  const { host, app } = await mount();
  try {
    expect(host.querySelector('main h1')?.textContent).toBe('Task Center');
    expect(host.textContent).toContain('No projects yet');
    expect(host.querySelector('button')?.textContent).toBe('Add project');
    expect(host.textContent).not.toContain('Invalid task link');
    expect(api.listWorkspaceTasks).not.toHaveBeenCalled();
  } finally { app.unmount(); }
});
it('checks the owner capability and does not poll an older remote host', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValue({ capabilities: {} });
  const { host, app } = await mount();
  try {
    expect(device).toHaveBeenCalledWith('remote');
    expect(host.textContent).toContain('This host does not support Task Center');
    await vi.advanceTimersByTimeAsync(6000);
    expect(api.listWorkspaceTasks).not.toHaveBeenCalled();
  } finally { app.unmount(); }
});

it.each([undefined, false])('returns to the conversation with the retired flag set to %s and timestamps its disconnected snapshot', async flag => {
  vi.useFakeTimers();
  client.experimentalFlags.value = flag === undefined ? {} : { workspace_task_center: flag };
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.listSessions.mockResolvedValue({ items: [session] });
  const { host, app, conversation } = await mount();
  try {
    expect(host.querySelector('main h1')?.textContent).toBe('Task Center');
    expect(host.textContent).toContain('No scheduled tasks');
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Create in conversation')!;
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(conversation).toHaveBeenCalledWith({ sessionId: 's', workspaceId: 'w', expectedHostId: 'remote' }, { compose: true });
    connection.value = 'disconnected';
    await nextTick();
    expect(host.textContent).toContain('Last updated');
    expect(button.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(1);
  } finally { app.unmount(); connection.value = 'connected'; }
});

it('opens source-session media and the referenced market run only after an explicit click', async () => {
  vi.useFakeTimers();
  target.value = { workspaceId: 'w', sessionId: 's', taskId: 'task', executionId: 'execution' };
  client.activeSessionId.value = 'unrelated';
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.getWorkspaceTask.mockResolvedValue({ sessionId: 's', task: { prompt: 'Example report' } });
  api.listWorkspaceTaskRuns.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.getWorkspaceTaskRun.mockResolvedValue({ executionId: 'execution', state: 'needs_review', trigger: 'manual', turnNumbers: [4], toolCallIds: [], requestedAt: 1,
    resultRefs: [{ kind: 'file', artifactId: 'source-file' }, { kind: 'market', workspaceId: 'w', cardId: 'card', runId: 'prior-run' }] });
  api.getSessionMediaBlob.mockResolvedValue({ size: 6, type: 'text/plain', text: async () => 'Source text' });
  const create = vi.fn(() => 'blob:source-file');
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL { static override createObjectURL = create; static override revokeObjectURL = revoke; });
  const { host, app } = await mount();
  try {
    expect(api.getSessionMediaBlob).not.toHaveBeenCalled();
    expect(api.getMarketCardRun).not.toHaveBeenCalled();
    const click = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click();
    click('source-file');
    await vi.advanceTimersByTimeAsync(0);
    expect(device).toHaveBeenLastCalledWith('remote');
    expect(api.getSessionMediaBlob).toHaveBeenCalledWith('s', 'source-file', { workspaceId: 'w', expectedHostId: 'remote', maxBytes: expect.any(Number), signal: expect.any(AbortSignal) });
    expect(host.textContent).toContain('Source text');
    const previews = host.querySelectorAll('[role="dialog"]');
    expect(previews).toHaveLength(2);
    previews[1]!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    await nextTick();
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    click('prior-run');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.getMarketCardRun).toHaveBeenCalledWith('w', 'card', 'prior-run', { expectedHostId: 'remote', signal: expect.any(AbortSignal) });
    expect(revoke).toHaveBeenCalledWith('blob:source-file');
  } finally { app.unmount(); vi.unstubAllGlobals(); }
});

it('names unloaded sources from owner summaries and refreshes after actions and visibility changes', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  const task = { workspaceId: 'w', sessionId: 'archived-source', taskId: 't', task: { prompt: 'Review notes', cron: '* * * * *' },
    planState: 'active', nextFireAt: null, hasUnresolvedExecution: false, staleThresholdAt: null, runCondition: 'busy', sourceLoaded: true, timeZone: 'UTC' };
  api.listWorkspaceTasks.mockResolvedValue({ items: [task], incompleteSessionIds: [] });
  api.listSessions.mockResolvedValueOnce({ items: [], nextPageToken: 'next' })
    .mockResolvedValueOnce({ items: [{ id: 'archived-source', title: 'Older conversation' }], nextPageToken: null });
  api.runWorkspaceTask.mockResolvedValue({ executionId: 'r' });
  api.cancelWorkspaceTask.mockResolvedValue(undefined);
  const { host, app } = await mount();
  const hidden = vi.spyOn(document, 'hidden', 'get');
  try {
    const row = host.querySelector('li')!;
    expect(row.textContent).toContain('Older conversation');
    expect(api.listSessions).toHaveBeenLastCalledWith({ workspaceId: 'w', archived: 'all', localOnly: true, pageToken: 'next' }, { expectedHostId: 'remote', signal: expect.any(AbortSignal) });
    const click = async (label: string) => {
      row.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
      await nextTick();
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === label)!.click();
    };
    await click('Run now');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.runWorkspaceTask).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Execution request accepted');
    await click('Cancel future schedule');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.cancelWorkspaceTask).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Work already handed off and manual requests continue');
    expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(3);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(9000);
    expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(3);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(4);
  } finally { app.unmount(); hidden.mockRestore(); }
});

it('shows a readable older run and its source even when the latest execution corrupts the parent summary', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  target.value = { workspaceId: 'w', sessionId: 's', taskId: 'task', executionId: 'older' };
  const older = { executionId: 'older', taskId: 'task', trigger: 'manual', requestedAt: 1, state: 'finished', turnNumbers: [3], toolCallIds: [], resultRefs: [] };
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: ['s'] });
  let rejectParent!: (reason: Error) => void;
  const delayed = new Promise<never>((_, reject) => { rejectParent = reject; });
  api.getWorkspaceTask.mockReturnValueOnce(delayed).mockRejectedValue(new Error('Session task history is incomplete'));
  api.listWorkspaceTaskRuns.mockResolvedValue({ items: [older], incompleteSessionIds: ['s'] });
  api.getWorkspaceTaskRun.mockResolvedValue(older);
  const { host, app, conversation } = await mount();
  try {
    expect(host.textContent).toContain('Requested');
    rejectParent(new Error('Session task history is incomplete'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Session task history is incomplete');
    expect(host.textContent).toContain('older');
    const source = [...host.querySelectorAll('button')].find(b => b.textContent === 'Source')!;
    source.click();
    expect(conversation).toHaveBeenCalledWith({ sessionId: 's', workspaceId: 'w', expectedHostId: 'remote' }, undefined);
    target.value = { workspaceId: 'w', sessionId: 's', taskId: 'task' };
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Execution history');
    expect(host.querySelector('button[title="older"]')).not.toBeNull();
    expect(host.textContent).toContain('Could not read these sessions');
    api.getWorkspaceTaskRun.mockRejectedValue(new Error('Execution unreadable'));
    target.value = { workspaceId: 'w', sessionId: 's', taskId: 'task', executionId: 'damaged' };
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Execution unreadable');
    expect(host.textContent).not.toContain('Requested');
  } finally { app.unmount(); }
});

it('retries a failed candidate read and reports an empty workspace only after a successful read', async () => {
  vi.useFakeTimers();
  client.activeSessionId.value = 'other';
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.listSessions.mockResolvedValueOnce({ items: [], nextPageToken: 'next' })
    .mockRejectedValueOnce(new Error('Candidates unavailable')).mockResolvedValueOnce({ items: [], unavailableHosts: ['remote'], nextPageToken: null })
    .mockResolvedValueOnce({ items: [], nextPageToken: null });
  const { host, app } = await mount();
  try {
    const click = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click();
    click('Create in conversation');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Candidates unavailable');
    expect(host.textContent).not.toContain('No existing conversation');
    click('Reload');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Session list is incomplete');
    expect(host.textContent).not.toContain('No existing conversation');
    click('Reload');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('No existing conversation');
    expect(host.textContent).not.toContain('Candidates unavailable');
    expect(api.listSessions).toHaveBeenCalledWith({ workspaceId: 'w', archived: false, localOnly: true, pageToken: 'next' }, { expectedHostId: 'remote', signal: expect.any(AbortSignal) });
    expect(device).toHaveBeenLastCalledWith('remote');
  } finally { app.unmount(); }
});

it('suppresses stale resource retries offline and on an older host while allowing a failed probe to retry', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValueOnce({ capabilities: { workspace_task_center: true } })
    .mockRejectedValueOnce(new Error('Probe unavailable')).mockResolvedValueOnce({ capabilities: {} });
  api.listWorkspaceTasks.mockRejectedValue(new Error('List unavailable'));
  const { host, app } = await mount();
  try {
    expect(host.textContent).toContain('List unavailable');
    connection.value = 'disconnected';
    await nextTick();
    expect(host.textContent).not.toContain('Reload');
    connection.value = 'connected';
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Probe unavailable');
    [...host.querySelectorAll('button')].find(b => b.textContent === 'Reload')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('This host does not support Task Center');
    expect(host.textContent).not.toContain('Reload');
  } finally { app.unmount(); connection.value = 'connected'; }
});

it('uses the latest candidate title and ignores a cached active session that moved away', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.listSessions.mockResolvedValueOnce({ items: [], nextPageToken: null })
    .mockResolvedValueOnce({ items: [{ ...session, title: 'Renamed conversation', archived: false }], nextPageToken: null });
  const { host, app, conversation } = await mount();
  try {
    const create = [...host.querySelectorAll('button')].find(button => button.textContent === 'Create in conversation')!;
    create.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(conversation).not.toHaveBeenCalled();
    expect(host.textContent).toContain('No existing conversation');
    client.activeSessionId.value = 'other';
    create.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Renamed conversation');
  } finally { app.unmount(); }
});

it('keeps a selected row on its host until the user explicitly reselects the moved workspace', async () => {
  vi.useFakeTimers();
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  const { host, app } = await mount();
  try {
    expect(target.value).toHaveProperty('expectedHostId', 'remote');
    workspaceHost.value = undefined;
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.textContent).toContain('Select the workspace again');
    expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(1);
    expect(target.value).toHaveProperty('expectedHostId', 'remote');
    host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.value).toHaveProperty('expectedHostId', null);
    expect(api.listWorkspaceTasks).toHaveBeenLastCalledWith('w', { before: undefined }, { expectedHostId: null, signal: expect.any(AbortSignal) });
  } finally { app.unmount(); workspaceHost.value = 'remote'; }
});

it('keeps the run visible as a historical observation during delayed or failed source checks', async () => {
  vi.useFakeTimers();
  target.value = { workspaceId: 'w', sessionId: 's', taskId: 'task', executionId: 'run' };
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.listWorkspaceTaskRuns.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  let rejectSource!: (reason: Error) => void;
  const delayed = new Promise<never>((_, reject) => { rejectSource = reject; });
  api.getWorkspaceTask.mockReturnValueOnce(delayed).mockResolvedValueOnce({ sourceLoaded: true, task: { prompt: 'Report' } });
  const record = { executionId: 'run', taskId: 'task', trigger: 'manual', requestedAt: 1, state: 'running', turnNumbers: [], toolCallIds: [], resultRefs: [] };
  api.getWorkspaceTaskRun.mockResolvedValueOnce(record).mockResolvedValue({ ...record, state: 'needs_review' });
  const { host, app } = await mount();
  try {
    expect(host.textContent).toContain('Last recorded as Running');
    rejectSource(new Error('Source unavailable'));
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Source unavailable');
    expect(host.textContent).toContain('Last recorded as Running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.textContent).toContain('Needs review');
    expect(host.textContent).not.toContain('Last recorded');
  } finally { app.unmount(); }
});

it('uses the current candidate title even when a cached session with the same ID has an older title', async () => {
  vi.useFakeTimers();
  client.activeSessionId.value = 'other';
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [], incompleteSessionIds: [] });
  api.listSessions.mockResolvedValue({ items: [{ ...session, title: 'Current source name' }] });
  const { host, app } = await mount();
  try {
    [...host.querySelectorAll('button')].find(button => button.textContent === 'Create in conversation')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Current source name');
  } finally { app.unmount(); }
});


it('opens a task dialog without losing the card, returns keyboard focus and formats the active language', async () => {
  vi.useFakeTimers();
  const task = { workspaceId: 'w', sessionId: 's', taskId: 'task', task: { id: 'task', prompt: 'Review notes\nKeep the full requirement here.', cron: '0 18 * * *', createdAt: 1 }, planState: 'active', nextFireAt: Date.UTC(2026, 11, 10, 10, 0, 42), hasUnresolvedExecution: false, staleThresholdAt: 604800001, runCondition: 'idle', sourceLoaded: true, timeZone: 'Asia/Shanghai', historyIncomplete: false };
  const record = { executionId: 'run', taskId: 'task', trigger: 'manual', requestedAt: Date.UTC(2026, 11, 10, 10, 1, 12), finishedAt: Date.UTC(2026, 11, 10, 10, 1, 55), state: 'finished', turnNumbers: [], toolCallIds: [], resultRefs: [] };
  api.getMeta.mockResolvedValue({ capabilities: { workspace_task_center: true } });
  api.listWorkspaceTasks.mockResolvedValue({ items: [task], incompleteSessionIds: [] });
  api.getWorkspaceTask.mockResolvedValue(task);
  api.listWorkspaceTaskRuns.mockResolvedValue({ items: [record], incompleteSessionIds: [] });
  api.getWorkspaceTaskRun.mockResolvedValue(record);
  const { host, app, i18n } = await mount('zh');
  try {
    const card = host.querySelector<HTMLButtonElement>('.instruction')!;
    const scroll = host.querySelector<HTMLElement>('.task-scroll')!;
    scroll.scrollTop = 150;
    expect(card.textContent).toBe('Review notes');
    expect(card.getAttribute('aria-label')).toBe(task.task.prompt);
    expect(host.querySelector('.task-time')?.textContent).toContain('12月10日');
    expect(host.querySelector('.task-time')?.textContent).toContain('18:00');
    expect(host.textContent).not.toMatch(/AM|PM/);
    i18n.global.locale.value = 'en';
    await nextTick();
    expect(host.querySelector('.task-time')?.textContent).toContain('Dec 10');
    card.focus();
    card.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.value).toEqual({ workspaceId: 'w', sessionId: 's', taskId: 'task', expectedHostId: 'remote' });
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(task.task.prompt);
    expect(dialog.textContent).toContain('0 18 * * *');
    expect(dialog.textContent).toContain('Asia/Shanghai');
    expect(dialog.textContent).toContain('18:00:42 GMT+8');
    expect(host.querySelector('.instruction')).toBe(card);
    expect(scroll.scrollTop).toBe(150);
    const history = dialog.querySelector<HTMLButtonElement>('.run-row')!;
    history.focus();
    history.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.value).toHaveProperty('executionId', 'run');
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('run');
    expect(host.querySelector('.run-detail')?.textContent).toContain(':01:12');
    expect(host.querySelector('.run-detail')?.textContent).toContain(':01:55');
    const close = dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!;
    expect(document.activeElement).toBe(close);
    const lastRunControl = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].at(-1)!;
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(lastRunControl);
    lastRunControl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(close);
    const back = host.querySelector<HTMLButtonElement>('.detail-back')!;
    back.focus();
    back.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(target.value).toEqual({ workspaceId: 'w', sessionId: 's', taskId: 'task', expectedHostId: 'remote' });
    expect(document.activeElement).toBe(close);
    const lastTaskControl = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].at(-1)!;
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(lastTaskControl);
    lastTaskControl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(close);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(target.value).toEqual({ kind: 'overview' });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(card);
    expect(scroll.scrollTop).toBe(150);
    const more = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
    more.focus();
    more.click();
    await vi.advanceTimersByTimeAsync(0);
    const menu = host.querySelector('[role="menu"]')!;
    expect(document.activeElement?.textContent).toBe('Run now');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.textContent).toBe('Cancel future schedule');
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(more);
  } finally { app.unmount(); }
});

describe('conversation task dialog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    client.openTaskCenter();
    workspaceHost.value = 'remote';
    api.getMeta.mockReset().mockResolvedValue({ capabilities: { workspace_task_center: true } });
    api.listSessions.mockReset().mockResolvedValue({ items: [session] });
    const task = { workspaceId: 'w', sessionId: 's', taskId: 't', task: { id: 't', prompt: 'Read project notes', cron: '0 9 * * *', recurring: true },
      planState: 'active', runCondition: 'idle', sourceLoaded: true, hasUnresolvedExecution: false, timeZone: 'UTC' };
    const run = { executionId: 'r', taskId: 't', trigger: 'manual', requestedAt: 1, state: 'finished', turnNumbers: [], toolCallIds: [], resultRefs: [] };
    api.listWorkspaceTasks.mockReset().mockResolvedValue({ items: [task], incompleteSessionIds: [] });
    api.getWorkspaceTask.mockReset().mockResolvedValue(task);
    api.listWorkspaceTaskRuns.mockReset().mockResolvedValue({ items: [run], incompleteSessionIds: [] });
    api.getWorkspaceTaskRun.mockReset().mockResolvedValue(run);
  });

  afterEach(() => { workspaceHost.value = 'remote'; });

  it('navigates details and execution history through events while retaining the current page', async () => {
    const { host, app, open, close, conversation, dialogTarget } = await mountDialog();
    try {
      const dialog = host.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain('Read project notes');
      expect(dialog.textContent).toContain('Task details');
      expect(host.querySelector('.project-header')).toBeNull();
      expect(host.querySelector('.task-card')).toBeNull();
      expect(host.textContent).not.toContain('Project One');
      expect(target.value).toEqual({ kind: 'overview' });
      expect(api.getWorkspaceTask).toHaveBeenCalledWith(dialogTarget.value, expect.objectContaining({ expectedHostId: 'remote' }));

      dialog.querySelector<HTMLButtonElement>('.run-row')!.click();
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenLastCalledWith({ workspaceId: 'w', sessionId: 's', taskId: 't', executionId: 'r', expectedHostId: 'remote' });
      expect(dialog.querySelector('.run-detail')?.textContent).toContain('Finished');
      expect(api.getWorkspaceTaskRun).toHaveBeenCalledWith(dialogTarget.value, expect.objectContaining({ expectedHostId: 'remote' }));
      expect(target.value).toEqual({ kind: 'overview' });

      dialog.querySelector<HTMLButtonElement>('.detail-back')!.click();
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenLastCalledWith({ workspaceId: 'w', sessionId: 's', taskId: 't', expectedHostId: 'remote' });
      expect(dialog.querySelector('.run-detail')).toBeNull();
      expect(dialog.querySelector('.task-detail')?.textContent).toContain('Read project notes');
      dialog.querySelector<HTMLButtonElement>('.detail-source button')!.click();
      expect(conversation).toHaveBeenCalledWith({ workspaceId: 'w', sessionId: 's', expectedHostId: 'remote' }, undefined);
      expect(target.value).toEqual({ kind: 'overview' });

      dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
      await nextTick();

      expect(close).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      expect(host.querySelector('[data-testid="conversation"]')?.textContent).toBe('Current conversation');
      expect(target.value).toEqual({ kind: 'overview' });
    } finally { app.unmount(); }
  });

  it.each([
    { when: 'before opening', requests: 0 },
    { when: 'while open', requests: 1 },
  ])('keeps host changes $when inside the dialog and refuses requests on the replacement host', async ({ when, requests }) => {
    if (when === 'before opening') workspaceHost.value = 'replacement';
    const { host, app, close } = await mountDialog();
    try {
      expect(api.getWorkspaceTask).toHaveBeenCalledTimes(requests);
      if (when === 'while open') workspaceHost.value = 'replacement';
      await vi.advanceTimersByTimeAsync(6000);

      const dialog = host.querySelector('[role="dialog"]')!;
      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('The workspace host changed');
      expect(api.getWorkspaceTask).toHaveBeenCalledTimes(requests);
      expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(requests);
      expect(device).not.toHaveBeenCalledWith('replacement');
      expect(dialog.querySelector<HTMLButtonElement>('.detail-source button')?.disabled).toBe(true);
      expect(target.value).toEqual({ kind: 'overview' });
      dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
      await nextTick();

      expect(close).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      expect(target.value).toEqual({ kind: 'overview' });
    } finally { app.unmount(); }
  });

  it.each([
    { failure: 'unsupported host', message: 'This host does not support Task Center', requests: 0 },
    { failure: 'missing project', message: 'Workspace unavailable', requests: 0 },
    { failure: 'missing source', message: 'Source session unavailable', requests: 1 },
  ])('shows a closable dialog for a $failure without navigating away', async ({ failure, message, requests }) => {
    if (failure === 'unsupported host') api.getMeta.mockResolvedValue({ capabilities: {} });
    if (failure === 'missing project') noProjects.value = true;
    if (failure === 'missing source') api.getWorkspaceTask.mockRejectedValue(new Error('Source session unavailable'));
    const { host, app, close } = await mountDialog();
    try {
      const dialog = host.querySelector('[role="dialog"]')!;
      const messages = [...dialog.querySelectorAll('[role="alert"]')].map(alert => alert.textContent).join(' ');
      expect(messages).toContain(message);
      expect(api.listWorkspaceTasks).toHaveBeenCalledTimes(requests);
      expect(api.getWorkspaceTask).toHaveBeenCalledTimes(requests);
      expect(target.value).toEqual({ kind: 'overview' });
      dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
      await nextTick();

      expect(close).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="dialog"]')).toBeNull();
      expect(host.querySelector('[data-testid="conversation"]')).not.toBeNull();
      expect(target.value).toEqual({ kind: 'overview' });
    } finally { app.unmount(); }
  });
});
