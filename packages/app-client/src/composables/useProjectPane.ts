import { computed, effectScope, readonly, ref, watch, type Ref } from 'vue';
import { safeGetString, safeRemove, safeSetString } from '@moonshot-ai/app-core/lib';
import { onPanelContextDestroyed } from '../panel/panelPersistence';

export type ProjectDetailsPath =
  | { section: 'files'; fileId?: string; path?: string }
  | { section: 'files-all'; kind?: 'made' };

export interface ProjectPaneState {
  view: 'threads' | 'details';
  threadId?: string;
  expandedThreadId?: string;
  detailsPath?: ProjectDetailsPath;
  listFolded: Record<string, boolean>;
  search: string;
}

export interface ProjectThreadRequest {
  threadId: string;
  messageId?: string;
  focus?: boolean;
}

export interface OpenProjectThreadOptions {
  expand?: boolean;
  messageId?: string;
  focus?: boolean;
}

export interface ProjectPaneReveal {
  sessionId: string;
  view: ProjectPaneState['view'];
}

const PREFIX = 'kimi-web.project-pane.v1:';

const states = new Map<string, Ref<ProjectPaneState>>();
const requests = ref<Record<string, ProjectThreadRequest | undefined>>({});
const lastReveal = ref<ProjectPaneReveal>();
const scope = effectScope(true);

export const projectPaneReveal = readonly(lastReveal);

function emptyState(): ProjectPaneState {
  return { view: 'threads', listFolded: {}, search: '' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function detailsPathOf(value: unknown): ProjectDetailsPath | undefined {
  if (!isRecord(value)) return undefined;
  if (value['section'] === 'files-all') return { section: 'files-all', ...(value['kind'] === 'made' ? { kind: 'made' } : {}) };
  if (value['section'] !== 'files') return undefined;
  return { section: 'files', fileId: textOf(value['fileId']), path: textOf(value['path']) };
}

function readState(sessionId: string): ProjectPaneState {
  try {
    const stored: unknown = JSON.parse(safeGetString(PREFIX + sessionId) ?? 'null');
    if (!isRecord(stored)) return emptyState();
    const folded = isRecord(stored['listFolded']) ? Object.entries(stored['listFolded']) : [];
    return {
      view: stored['view'] === 'details' ? 'details' : 'threads',
      threadId: textOf(stored['threadId']),
      expandedThreadId: textOf(stored['expandedThreadId']),
      detailsPath: detailsPathOf(stored['detailsPath']),
      listFolded: Object.fromEntries(
        folded.filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
      ),
      search: '',
    };
  } catch {
    return emptyState();
  }
}

function stateOf(sessionId: string): Ref<ProjectPaneState> {
  const known = states.get(sessionId);
  if (known !== undefined) return known;
  const state = ref(readState(sessionId));
  states.set(sessionId, state);
  scope.run(() => {
    watch(
      () => {
        const { search: _search, ...kept } = state.value;
        return JSON.stringify(kept);
      },
      (kept) => {
        if (states.get(sessionId) === state) safeSetString(PREFIX + sessionId, kept);
      },
      { flush: 'sync' },
    );
  });
  return state;
}

function reveal(sessionId: string, view: ProjectPaneState['view']): void {
  stateOf(sessionId).value.view = view;
  lastReveal.value = { sessionId, view };
}

function setRequest(sessionId: string, request: ProjectThreadRequest | undefined): void {
  requests.value = { ...requests.value, [sessionId]: request };
}

export function forgetProjectPane(sessionId: string): void {
  const state = states.get(sessionId);
  if (state !== undefined) state.value = emptyState();
  setRequest(sessionId, undefined);
  safeRemove(PREFIX + sessionId);
}

onPanelContextDestroyed(forgetProjectPane);

export function resetProjectPanes(): void {
  states.clear();
  requests.value = {};
  lastReveal.value = undefined;
}

export function projectPaneState(sessionId: string): ProjectPaneState {
  return stateOf(sessionId).value;
}

export function openProjectThread(
  sessionId: string,
  threadId: string,
  options?: OpenProjectThreadOptions,
): void {
  const state = stateOf(sessionId).value;
  const { messageId, focus } = options ?? {};
  setRequest(
    sessionId,
    messageId === undefined && focus !== true ? undefined : { threadId, messageId, focus },
  );
  if (options?.expand === true || state.expandedThreadId === threadId) {
    state.expandedThreadId = threadId;
    if (state.threadId === threadId) state.threadId = undefined;
    return;
  }
  state.threadId = threadId;
  reveal(sessionId, 'threads');
}

export function showProjectThreads(sessionId: string): void {
  reveal(sessionId, 'threads');
}

export function dropRemovedThreads(sessionId: string, exists: (threadId: string) => boolean): void {
  if (!states.has(sessionId) && safeGetString(PREFIX + sessionId) === null) return;
  const state = stateOf(sessionId).value;
  if (state.threadId !== undefined && !exists(state.threadId)) state.threadId = undefined;
  if (state.expandedThreadId !== undefined && !exists(state.expandedThreadId)) {
    state.expandedThreadId = undefined;
  }
}

export function useProjectPane(sessionId: Readonly<Ref<string | undefined>>) {
  const detached = ref(emptyState());

  const state = computed<ProjectPaneState>({
    get: () => (sessionId.value === undefined ? detached.value : stateOf(sessionId.value).value),
    set: (next) => {
      if (sessionId.value === undefined) detached.value = next;
      else stateOf(sessionId.value).value = next;
    },
  });

  const request = computed(() =>
    sessionId.value === undefined ? undefined : requests.value[sessionId.value],
  );

  function clearRequest(): void {
    if (sessionId.value !== undefined) setRequest(sessionId.value, undefined);
  }

  function openThread(threadId: string, options?: OpenProjectThreadOptions): void {
    if (sessionId.value !== undefined) openProjectThread(sessionId.value, threadId, options);
  }

  function closeThread(): void {
    state.value.threadId = undefined;
  }

  function expandThread(threadId: string): void {
    openThread(threadId, { expand: true });
  }

  function collapseThread(): void {
    const { expandedThreadId } = state.value;
    if (expandedThreadId === undefined) return;
    state.value.expandedThreadId = undefined;
    state.value.threadId = expandedThreadId;
    state.value.view = 'threads';
  }

  function showDetails(path?: ProjectDetailsPath): void {
    state.value.detailsPath = path;
    if (sessionId.value !== undefined) reveal(sessionId.value, 'details');
  }

  function showThreads(): void {
    if (sessionId.value !== undefined) reveal(sessionId.value, 'threads');
  }

  return {
    state,
    request,
    clearRequest,
    openThread,
    closeThread,
    expandThread,
    collapseThread,
    showDetails,
    showThreads,
  };
}
