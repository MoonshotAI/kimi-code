import { FILE_PREVIEW_MAX_BYTES, type FileData } from '@moonshot-ai/app-core/client';
import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { v4 as uuid } from 'uuid';
import { isFileTooLargeError, type ListSessionsInput, type AppMarketArtifactKind, type AppWorkspaceTaskResultRef, type AppWorkspaceTask, type AppWorkspaceTaskPage, type AppWorkspaceTaskRef, type AppWorkspaceTaskRun, type AppWorkspaceTaskRunRef } from '@moonshot-ai/app-core/api';
import type { TaskCenterTarget } from '@moonshot-ai/app-core/lib';
import { getClientApi, getDeviceApi } from '../client/api';

interface TaskPageContext {
  target: TaskCenterTarget | null;
  hostId?: string;
  enabled: boolean;
}

async function allPages<T>(read: (before?: string) => Promise<AppWorkspaceTaskPage<T>>, signal: AbortSignal) {
  const items: T[] = [];
  const incomplete = new Set<string>();
  const seen = new Set<string>();
  let before: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await read(before);
    items.push(...page.items);
    for (const id of page.incompleteSessionIds) incomplete.add(id);
    before = page.nextCursor;
    if (before && seen.has(before)) throw new Error('Task pagination did not advance');
    if (before) seen.add(before);
  } while (before);
  return { items, incomplete };
}

export function canRunWorkspaceTask(task: AppWorkspaceTask): boolean {
  return task.planState === 'active' && (task.runCondition === 'idle' || task.runCondition === 'busy')
    && !task.hasUnresolvedExecution;
}

export function useWorkspaceTasks(context: Readonly<Ref<TaskPageContext>>, api = getClientApi()) {
  function resource<T>(initial: T) {
    const cached: Ref<T> = shallowRef(initial);
    const error = ref('');
    const updatedAt = ref<number>();
    const refreshing = ref(false);
    const data = computed(() => error.value && context.value.enabled ? initial : cached.value);
    async function load(read: () => Promise<T>, signal: AbortSignal) {
      refreshing.value = true;
      try {
        const value = await read();
        if (signal.aborted) return;
        cached.value = value;
        updatedAt.value = Date.now();
        error.value = '';
      } catch (cause) {
        if (!signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
      } finally {
        if (!signal.aborted) refreshing.value = false;
      }
    }
    function reset() {
      cached.value = initial;
      updatedAt.value = undefined;
      error.value = '';
    }
    return { load, reset, data, error, updatedAt, refreshing };
  }

  const list = resource<{ items: AppWorkspaceTask[]; incomplete: Set<string> }>({ items: [], incomplete: new Set() });
  const task = resource<AppWorkspaceTask | undefined>(undefined);
  const history = resource<{ items: AppWorkspaceTaskRun[]; incomplete: Set<string> }>({ items: [], incomplete: new Set() });
  const execution = resource<AppWorkspaceTaskRun | undefined>(undefined);
  const resources = [list, task, history, execution];
  const incomplete = computed(() => [...new Set([...list.data.value.incomplete, ...history.data.value.incomplete])]);
  const error = computed(() => [...new Set(resources.map(item => item.error.value).filter(Boolean))].join('\n'));
  const updatedAt = computed(() => {
    const target = context.value.target;
    if (target?.executionId) return execution.updatedAt.value;
    if (!target?.taskId) return list.updatedAt.value;
    const times = [task.updatedAt.value, history.updatedAt.value].filter(time => time !== undefined);
    return times.length ? Math.min(...times) : undefined;
  });
  const loading = ref(false);
  const pending = ref(false);
  const accepted = shallowRef<AppWorkspaceTaskRunRef>();
  const notice = ref<'accepted' | 'cancelled'>();
  const actionError = ref('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let readController: AbortController | undefined;
  let scope = new AbortController();

  async function reload() {
    clearTimeout(timer);
    readController?.abort();
    const { enabled, target } = context.value;
    if (!enabled || !target || scope.signal.aborted) return;
    readController = new AbortController();
    const signal = AbortSignal.any([scope.signal, readController.signal]);
    const options = { signal, expectedHostId: context.value.hostId ?? null };
    const executionId = target.executionId;
    loading.value = true;
    try {
      await Promise.all([
        list.load(() => allPages(before => api.listWorkspaceTasks(target.workspaceId, { before }, options), signal), signal),
        target.taskId && task.load(() => api.getWorkspaceTask(target, options), signal),
        target.taskId && history.load(() => allPages(before => api.listWorkspaceTaskRuns(target, { before }, options), signal), signal),
        executionId && execution.load(() => api.getWorkspaceTaskRun({ ...target, executionId }, options), signal),
      ]);
    } finally {
      if (!signal.aborted) {
        loading.value = false;
        timer = setTimeout(() => void reload(), 3000);
      }
    }
  }

  async function act(task: AppWorkspaceTaskRef, kind: 'run' | 'cancel') {
    const { enabled, target } = context.value;
    if (pending.value || !enabled || task.workspaceId !== target?.workspaceId) return;
    const { signal } = scope;
    const options = { signal, expectedHostId: context.value.hostId ?? null };
    pending.value = true;
    notice.value = undefined;
    accepted.value = undefined;
    actionError.value = '';
    try {
      if (kind === 'run') {
        const { executionId } = await api.runWorkspaceTask(task, { idempotencyKey: uuid() }, options);
        if (!signal.aborted) accepted.value = { workspaceId: task.workspaceId, sessionId: task.sessionId, taskId: task.taskId, executionId };
      } else await api.cancelWorkspaceTask(task, options);
      if (!signal.aborted) notice.value = kind === 'run' ? 'accepted' : 'cancelled';
    } catch (cause) {
      if (!signal.aborted) actionError.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (!signal.aborted) {
        await reload();
        if (!signal.aborted) pending.value = false;
      }
    }
  }

  function stop() {
    scope.abort();
    clearTimeout(timer);
    readController?.abort();
  }
  watch(context, (next, previous) => {
    stop();
    scope = new AbortController();
    if (next.hostId !== previous?.hostId || next.target?.workspaceId !== previous?.target?.workspaceId ||
        next.target?.sessionId !== previous?.target?.sessionId || next.target?.taskId !== previous?.target?.taskId ||
        next.target?.executionId !== previous?.target?.executionId) {
      const workspaceChanged = next.hostId !== previous?.hostId || next.target?.workspaceId !== previous?.target?.workspaceId;
      for (const item of workspaceChanged ? resources : [task, history, execution]) item.reset();
    }
    pending.value = false;
    loading.value = false;
    notice.value = undefined;
    accepted.value = undefined;
    actionError.value = '';
    void reload();
  }, { immediate: true, flush: 'sync' });
  onScopeDispose(stop);
  return { tasks: computed(() => list.data.value.items), detail: task.data, sourceLoaded: computed(() => !task.refreshing.value && task.data.value?.sourceLoaded === true), runs: computed(() => history.data.value.items),
    run: execution.data, incomplete, updatedAt, loading, pending, notice, accepted, error, actionError, reload,
    runNow: (task: AppWorkspaceTaskRef) => act(task, 'run'), cancelSchedule: (task: AppWorkspaceTaskRef) => act(task, 'cancel') };
}

export function useTaskHostCapability(hostId: Readonly<Ref<string | undefined>>, workspaceId: Readonly<Ref<string | undefined>>, readable: Readonly<Ref<boolean>>) {
  const probe = ref(0);
  const supported = ref<boolean>();
  const probeError = ref('');
  watch([hostId, workspaceId, readable, probe], async (_, __, cleanup) => {
    supported.value = undefined;
    probeError.value = '';
    if (!readable.value) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    try {
      const meta = await getDeviceApi(hostId.value).getMeta({ signal: controller.signal });
      if (!controller.signal.aborted) supported.value = meta.capabilities?.workspace_task_center === true;
    } catch (cause) {
      if (!controller.signal.aborted) probeError.value = cause instanceof Error ? cause.message : String(cause);
    }
  }, { immediate: true, flush: 'sync' });
  return { supported, probeError, retryProbe: () => { probe.value++; } };
}

export function useTaskResultPreview(
  context: Readonly<Ref<TaskPageContext>>,
  result: Readonly<Ref<AppWorkspaceTaskResultRef | undefined>>,
  sameHost: (workspaceId: string) => boolean,
  sizeError: () => string,
) {
  const blob = shallowRef<Blob>();
  const file = shallowRef<FileData>();
  const url = ref('');
  const fileError = ref('');
  watch(result, async (value, _, cleanup) => {
    blob.value = undefined;
    file.value = undefined;
    url.value = '';
    fileError.value = '';
    const { target, hostId } = context.value;
    if (value?.kind !== 'file' || !target?.sessionId) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    cleanup(() => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); });
    try {
      const data = await getClientApi().getSessionMediaBlob(target.sessionId, value.artifactId, { workspaceId: target.workspaceId, expectedHostId: hostId ?? null, signal: controller.signal, maxBytes: FILE_PREVIEW_MAX_BYTES });
      controller.signal.throwIfAborted();
      if (data.size > FILE_PREVIEW_MAX_BYTES) throw new Error(sizeError());
      const mime = data.type.split(';')[0] || 'application/octet-stream';
      const text = mime.startsWith('text/') || /json|xml/.test(mime);
      const content = text ? await data.text() : '';
      controller.signal.throwIfAborted();
      blob.value = data;
      objectUrl = URL.createObjectURL(data);
      url.value = objectUrl;
      file.value = { path: value.artifactId, mime, size: data.size, isBinary: !text, encoding: text ? 'utf-8' : 'base64', content };
    } catch (cause) {
      if (!controller.signal.aborted) fileError.value = isFileTooLargeError(cause) ? sizeError() : cause instanceof Error ? cause.message : String(cause);
    }
  }, { flush: 'sync' });
  const market = computed(() => {
    const value = result.value;
    if (value?.kind !== 'market' || !sameHost(value.workspaceId)) return;
    const api = getClientApi();
    const expectedHostId = context.value.hostId ?? null;
    return { ...value,
      getRun: (card: string, id: string, signal?: AbortSignal) => api.getMarketCardRun(value.workspaceId, card, id, { signal, expectedHostId }),
      readArtifact: (card: string, id: string, kind: AppMarketArtifactKind, signal?: AbortSignal) => api.readMarketCardArtifact(value.workspaceId, card, id, kind, { signal, expectedHostId }) };
  });
  return { blob, file, url, fileError, market };
}

export async function* taskSessionPages(hostId: string | undefined, input: ListSessionsInput, signal: AbortSignal) {
  const api = getClientApi();
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await api.listSessions({ ...input, pageToken, localOnly: true }, { signal, expectedHostId: hostId ?? null });
    signal.throwIfAborted();
    if (page.unavailableHosts?.length || (page.hasMore && !page.nextPageToken)) throw new Error('Session list is incomplete');
    yield page.items;
    pageToken = page.nextPageToken ?? undefined;
    if (pageToken && seen.has(pageToken)) throw new Error('Session pagination did not advance');
    if (pageToken) seen.add(pageToken);
  } while (pageToken);
}

export function useTaskSessionNames(
  context: Readonly<Ref<TaskPageContext>>,
  tasks: Readonly<Ref<AppWorkspaceTask[]>>,
  known: Readonly<Ref<ReadonlyMap<string, string>>>,
) {
  const stored = shallowRef(new Map<string, string>());
  watch([() => context.value.target?.workspaceId, () => context.value.hostId], () => {
    stored.value = new Map();
  }, { flush: 'sync' });
  const names = computed(() => new Map([...stored.value, ...known.value]));
  const missing = computed(() => JSON.stringify([...new Set(tasks.value.map(row => row.sessionId).filter(id => !names.value.has(id)))].toSorted()));
  const error = ref('');
  const retry = ref(0);
  watch([context, missing, retry], async (_, __, cleanup) => {
    const { target, enabled, hostId } = context.value;
    const ids = new Set(tasks.value.map(task => task.sessionId).filter(id => !names.value.has(id)));
    error.value = '';
    if (!target || !enabled || !ids.size) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    const resolved = new Map(stored.value);
    try {
      for await (const items of taskSessionPages(hostId, { workspaceId: target.workspaceId, archived: 'all' }, controller.signal)) {
        for (const session of items) if (ids.delete(session.id)) resolved.set(session.id, session.title);
        if (!ids.size) break;
      }
      controller.signal.throwIfAborted();
      stored.value = resolved;
    } catch (cause) {
      if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
    }
  }, { immediate: true, flush: 'sync' });
  return { names, sessionNamesError: error, retryNames: () => { retry.value++; } };
}
