import { vi } from 'vitest';
import { defineComponent, h, reactive, ref, type InjectionKey } from 'vue';
import type {
  AppAgentState,
  AppEvent,
  AppQueuedInput,
  AppSession,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
} from '../../../../src/renderer/core/api';
import type {
  AssistantMessageItem,
  ConversationFrame,
  ConversationItem,
  ConversationOutcome,
  ConversationTurn,
  UserMessageItem,
} from '../../../../src/renderer/core/conversation';
import type { ConversationStatus } from '../../../../src/renderer/types';
import { initClientApi } from '../../../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../../../src/renderer/client/client/deps';
import { startKimiClient } from '../../../../src/renderer/client/client/startKimiClient';
import { registerSendFlowHost, type SendFlowHost } from '../../../../src/renderer/client/composables/sendFlowHost';
import { useActiveSession } from '../../../../src/renderer/client/composables/useActiveSession';
import { useMessageEdit } from '../../../../src/renderer/client/composables/useMessageEdit';
import { useOnboarding } from '../../../../src/renderer/client/composables/useOnboarding';
import { usePromptPipeline } from '../../../../src/renderer/client/composables/usePromptPipeline';
import { usePromptSubmission } from '../../../../src/renderer/client/composables/usePromptSubmission';
import { useQueuedPrompts } from '../../../../src/renderer/client/composables/useQueuedPrompts';
import { useSessionActivity } from '../../../../src/renderer/client/composables/useSessionActivity';
import { useSessionSelection } from '../../../../src/renderer/client/composables/useSessionSelection';
import { useWorkspaceBoot } from '../../../../src/renderer/client/composables/useWorkspaceBoot';
import { useWorkspaceViews } from '../../../../src/renderer/client/composables/useWorkspaceViews';
import { sessionShellStore, warningsStore, workspacesStore } from '../../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../../src/renderer/client/testing';
import ConversationPane from '../../../../src/renderer/components/chat/ConversationPane.vue';
import { AppToasts, ConfirmDialogHost } from '../../../../src/renderer/features';
import { msg, render, settle, type Rendered } from './dom';

export const eventually = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { interval: 5, timeout: 3000 });

const AT = '2026-01-01T00:00:00.000Z';
const AFTER = '2026-01-01T00:00:05.000Z';

export type PaneHandle = InstanceType<typeof ConversationPane>;

export function userMessage(id: string, text: string, extra: Partial<UserMessageItem> = {}): UserMessageItem {
  return {
    type: 'user_message',
    item_id: id,
    status: 'ended',
    outcome: 'completed',
    created_at: AT,
    placement: 'opener',
    prompt_ids: [id],
    origin: { kind: 'user' },
    text,
    attachments: [],
    skills: [],
    ...extra,
  };
}

export function reply(id: string, text: string): AssistantMessageItem {
  return { type: 'assistant_message', item_id: id, status: 'ended', outcome: 'completed', created_at: AT, text };
}

export function turnOf(ordinal: number, items: ConversationItem[], extra: Partial<ConversationTurn> = {}): ConversationTurn {
  return {
    turn_id: `t${ordinal}`,
    ordinal,
    turn_number: ordinal + 1,
    kind: 'agent',
    status: 'ended',
    outcome: 'completed',
    started_at: AT,
    ended_at: AFTER,
    steps: [],
    items,
    ...extra,
  };
}

export function exchange(ordinal: number, question: string, answer: string): ConversationTurn {
  return turnOf(ordinal, [userMessage(`u${ordinal}`, question), reply(`a${ordinal}`, answer)]);
}

export function appSessionOf(id: string, extra: Partial<AppSession> = {}): AppSession {
  return {
    id,
    title: `Title of ${id}`,
    createdAt: AT,
    updatedAt: AT,
    busy: false,
    mainTurnActive: false,
    pendingInteraction: 'none',
    archived: false,
    cwd: '/workspace',
    model: 'model-1',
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
    messageCount: 1,
    workspaceId: 'workspace-1',
    ...extra,
  };
}

const status: ConversationStatus = {
  model: 'model-1',
  modelId: 'model-1',
  ctxUsed: 0,
  ctxMax: 100_000,
  permission: 'manual',
  branch: '',
  cwd: '/workspace',
  isGitRepo: false,
};

const scripted: Partial<KimiWebApi> = {};
const pages = new Map<string, { turns: ConversationTurn[]; hasMore: boolean } | null>();
const sessions = new Map<string, AppSession>();
let handlers: KimiEventHandlers | undefined;
let booted: Promise<void> | undefined;
let sessionCount = 0;

const connection: KimiEventConnection = {
  subscribeConversation: (sessionId, agentId) => {
    const page = pages.get(`${sessionId}/${agentId}`);
    if (page === null) return;
    queueMicrotask(() => {
      handlers?.onConversation?.(sessionId, agentId, { type: 'turns', turns: page?.turns ?? [], has_more: page?.hasMore ?? false });
    });
  },
  unsubscribeConversation: () => {},
  setDebugContext: () => {},
  watchTaskOutput: () => {},
  unwatchTaskOutput: () => {},
  stopTask: () => Promise.reject(new Error('stopTask is not scripted')),
  backgroundTask: () => Promise.reject(new Error('backgroundTask is not scripted')),
  health: () => ({ connected: true, open: true, stale: false }),
  reconnect: () => {},
  close: () => {},
};

const base: Partial<KimiWebApi> = {
  getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: null }),
  getConfig: async () => ({ providers: {}, defaultModel: 'model-1' }),
  listWorkspaces: async () => [
    { id: 'workspace-1', root: '/workspace', name: 'Workspace', kind: 'managed', additionalDirs: [], sessionCount: 1 },
    { id: 'workspace-2', root: '/elsewhere', name: 'Elsewhere', kind: 'managed', additionalDirs: [], sessionCount: 0 },
    { id: 'workspace-3', root: '/third', name: 'Third', kind: 'managed', additionalDirs: [], sessionCount: 0 },
  ],
  getSession: async (id: string) => sessions.get(id) ?? appSessionOf(id),
  getGitStatus: async () => ({ branch: '', ahead: 0, behind: 0, entries: {}, additions: 0, deletions: 0, pullRequest: null }),
  getFileUrl: (fileId: string) => `https://files.example/${fileId}`,
  getSessionMediaUrl: (sessionId: string, fileId: string) => `https://files.example/${sessionId}/${fileId}`,
  predictNextPrompt: async () => null,
  cancelPromptPrediction: async () => true,
  generateSessionTitle: async () => null,
  getTurnFileChanges: async () => [],
  connectEvents: (next: KimiEventHandlers) => {
    handlers = next;
    return connection;
  },
} as Partial<KimiWebApi>;

export function stubBrowser(): void {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ font: '', measureText: (text: string) => ({ width: text.length * 7 }) } as never);
  vi.spyOn(document.defaultView!, 'scrollBy').mockImplementation(() => {});
  document.elementFromPoint = () => null;
  layOutText(() => [rectFrom(0, 20)]);
}

function layOutText(rects: (range: Range) => DOMRect[]): void {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value(this: Range) {
      return rects(this);
    },
  });
}

const PANE_HEIGHT = 600;
const ROW_HEIGHT = 1000;

function rectFrom(top: number, height: number): DOMRect {
  return { x: 0, y: top, top, left: 0, width: 800, height, right: 800, bottom: top + height, toJSON: () => ({}) };
}

export function stackMessages(host: HTMLElement, { scroller = '.chat-scroll', rows: rowSelector = '[role="listitem"][data-row-key]' } = {}) {
  const pane = host.querySelector<HTMLElement>(scroller)!;
  let above = 0;
  const stacked = () => {
    let top = above;
    const rows: Array<{ row: HTMLElement; top: number }> = [];
    const blocks: Array<{ el: HTMLElement; top: number }> = [];
    for (const el of pane.querySelectorAll<HTMLElement>(`${rowSelector}, .transcript-space`)) {
      const height = el.hasAttribute('data-row-key') ? ROW_HEIGHT : Number.parseFloat(el.style.height) || 0;
      blocks.push({ el, top });
      if (el.hasAttribute('data-row-key')) rows.push({ row: el, top });
      top += height;
    }
    return { rows, blocks, height: top };
  };
  const topOf = (el: Element): number => {
    const { rows, blocks } = stacked();
    const hit = rows.find(({ row }) => row.contains(el))?.top ?? blocks.find((block) => el.contains(block.el))?.top ?? above;
    return hit - pane.scrollTop;
  };
  Object.defineProperties(pane, {
    clientHeight: { configurable: true, value: PANE_HEIGHT },
    scrollHeight: { configurable: true, get: () => stacked().height },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.contains(pane) ? rectFrom(0, PANE_HEIGHT) : rectFrom(topOf(this), ROW_HEIGHT);
  });
  layOutText((range) => {
    const parent = range.startContainer.parentElement!;
    for (let el: HTMLElement | null = parent; el !== null; el = el.parentElement) if (el.style.display === 'none') return [];
    return [rectFrom(topOf(parent) + ROW_HEIGHT / 2, 20)];
  });
  return {
    pane,
    scrollTo(index: number): void {
      pane.scrollTop = index * ROW_HEIGHT;
      pane.dispatchEvent(new Event('scroll'));
    },
    growAbove(pixels: number): void {
      above += pixels;
    },
    messageInView(): string {
      const middle = pane.scrollTop + PANE_HEIGHT / 2;
      const found = stacked().rows.find(({ top }) => top <= middle && middle < top + ROW_HEIGHT);
      return (found?.row.querySelector('[data-turn-id]') ?? found?.row)?.textContent ?? '';
    },
  };
}

export function watchSizes(): (target: Element) => void {
  const watched = new Map<Element, Set<() => void>>();
  vi.stubGlobal('ResizeObserver', class {
    private readonly reports = new Map<Element, () => void>();
    constructor(private readonly callback: (entries: Array<{ target: Element; contentRect: DOMRect }>) => void) {}
    observe(target: Element): void {
      const report = () => this.callback([{ target, contentRect: rectFrom(0, 100) }]);
      this.reports.set(target, report);
      watched.set(target, (watched.get(target) ?? new Set()).add(report));
    }
    unobserve(target: Element): void {
      watched.get(target)?.delete(this.reports.get(target)!);
    }
    disconnect(): void {
      for (const target of this.reports.keys()) this.unobserve(target);
    }
  });
  return (target) => {
    const reports = [...(watched.get(target) ?? [])];
    for (const report of reports) report();
  };
}

export function restoreLayout(): void {
  vi.restoreAllMocks();
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
}

async function boot(): Promise<void> {
  setKimiClientDeps({ t: msg, locale: () => 'en' });
  initClientApi(createFakeKimiWebApi(scripted));
  startKimiClient();
  useOnboarding().setOnboarded(true);
  await useWorkspaceBoot().load();
}

export interface ConversationOptions {
  api?: Partial<KimiWebApi>;
  turns?: ConversationTurn[];
  hasMore?: boolean;
  session?: Partial<AppSession>;
  props?: Record<string, unknown>;
  on?: Record<string, unknown>;
  provide?: Array<[InjectionKey<unknown> | string, unknown]>;
}

export const watchSubmit = () => vi.spyOn(usePromptSubmission(), 'submit').mockResolvedValue();
export const watchSteerQueued = () => vi.spyOn(usePromptSubmission(), 'steerQueuedPrompt').mockResolvedValue();
export const watchContinue = () => vi.spyOn(usePromptSubmission(), 'continueActiveSession').mockResolvedValue();
export const watchInterrupt = () => vi.spyOn(usePromptPipeline(), 'abortCurrentPrompt').mockResolvedValue(true);
export const watchEditMessage = () => vi.spyOn(useMessageEdit(), 'editMessage').mockResolvedValue();

export interface OpenedConversation {
  sessionId: string;
  wire: KimiEventHandlers;
  frame: (frame: ConversationFrame, sessionId?: string, agentId?: string) => void;
  agentStatus: (state: Partial<AppAgentState>, sessionId?: string, agentId?: string) => void;
}

export interface ConversationRig extends Rendered, OpenedConversation {
  pane: PaneHandle;
  props: Record<string, unknown>;
  event: (event: AppEvent, sessionId?: string) => void;
  queue: (inputs: readonly AppQueuedInput[]) => void;
  startTurn: (ordinal: number, items: ConversationItem[]) => void;
  endTurn: (ordinal: number, outcome?: ConversationOutcome, extra?: Partial<ConversationTurn>) => void;
}

export function addSession(turns: ConversationTurn[] | undefined, extra: Partial<AppSession> = {}, hasMore = false): string {
  sessionCount += 1;
  const id = `session-${sessionCount}`;
  sessions.set(id, appSessionOf(id, extra));
  pages.set(`${id}/main`, turns === undefined ? null : { turns, hasMore });
  return id;
}

export async function enterConversation(options: ConversationOptions = {}): Promise<OpenedConversation> {
  for (const key of Object.keys(scripted)) Reflect.deleteProperty(scripted, key);
  Object.assign(scripted, base, options.api);
  const sessionId = addSession(options.turns, options.session, options.hasMore);
  booted ??= boot();
  await booted;
  warningsStore().setWarnings([]);
  if (useWorkspaceViews().activeWorkspaceId.value !== 'workspace-1') await useSessionSelection().selectSession(addSession([]));
  workspacesStore().clearWorkspaceTrustState(['workspace-2', 'workspace-3'], true);
  await useSessionSelection().selectSession(sessionId);
  if (options.turns !== undefined) await eventually(() => { if (sessionShellStore().sessionLoading) throw new Error('Conversation is still loading'); });
  return {
    sessionId,
    wire: handlers!,
    frame: (next, sid = sessionId, agentId = 'main') => handlers!.onConversation?.(sid, agentId, next),
    agentStatus: (state, sid = sessionId, agentId = 'main') =>
      handlers!.onAgentState?.(sid, agentId, { status: 'idle', compacting: false, planMode: false, swarmMode: false, towerMode: false, ...state }),
  };
}

export async function openConversation(options: ConversationOptions = {}): Promise<ConversationRig> {
  const opened = await enterConversation(options);
  const { sessionId, frame, agentStatus } = opened;
  const { activeSessionId } = useActiveSession();
  const { queued } = useQueuedPrompts();
  const { working } = useSessionActivity();
  const props = reactive<Record<string, unknown>>({ supportsReplyFeedback: false, status, conversationWidth: 900, ...options.props });
  const handle = ref<PaneHandle | null>(null);
  registerSendFlowHost({ composer: () => handle.value } as unknown as SendFlowHost);
  const shell = defineComponent({
    render: () => [
      h(ConversationPane as never, {
        ref: handle,
        sessionId: activeSessionId.value ?? undefined,
        queued: queued.value,
        working: working.value,
        ...props,
        ...options.on,
      }),
      h(ConfirmDialogHost),
      h(AppToasts),
    ],
  });
  const rendered = render(shell, {}, { provide: options.provide });
  await settle();
  return {
    ...rendered,
    ...opened,
    get pane() {
      return handle.value!;
    },
    props,
    queue: (inputs) => handlers!.onAgentQueue?.(sessionId, 'main', inputs),
    event: (event, sid = sessionId) => handlers!.onEvent(event, { sessionId: sid }),
    startTurn: (ordinal, items) => {
      agentStatus({ status: 'running' });
      const { items: _items, ended_at: _ended, outcome: _outcome, ...header } = turnOf(ordinal, [], { status: 'running' });
      frame({ type: 'turn.started', turn: header });
      for (const item of items) frame({ type: 'item.started', turn_id: header.turn_id, item });
    },
    endTurn: (ordinal, outcome = 'completed', extra = {}) => {
      const { items: _items, ...header } = turnOf(ordinal, [], { outcome, ...extra });
      frame({ type: 'turn.ended', turn: header });
      agentStatus({ status: 'idle' });
    },
  };
}
