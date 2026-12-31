import { watch } from 'vue';
import type { AppSessionInteractions } from '../../../core/api';
import type {
  ConversationFrame,
  ConversationItem,
  ConversationTurn,
  ConversationTurnHeader,
} from '../../../core/conversation';
import { useMainConversation } from '../../composables/useMainConversation';
import { useWorkspaceViews } from '../../composables/useWorkspaceViews';
import { agentStatesStore } from '../../stores/agentStates';
import { approvalsStore } from '../../stores/approvals';
import { getEventConn } from '../../stores/connection';
import { filesStore } from '../../stores/files';
import { goalStore } from '../../stores/goal';
import { modeStore } from '../../stores/mode';
import { modelsStore } from '../../stores/models';
import { permissionsStore } from '../../stores/permissions';
import { promptStore } from '../../stores/prompt';
import { sessionsStore } from '../../stores/sessions';
import { workspacesStore } from '../../stores/workspaces';
import { onPluginConversationFrame } from '../pluginConversationTap';
import {
  activatePluginsForSessionOpen,
  activatePluginsForToolCall,
  activateSessionHookAndToolPlugins,
  hasPendingToolCallActivationPlugins,
  hasScopePermission,
} from './securityAndPresentation';
import {
  hostState,
  nextPluginEventId,
  unwrapReactiveForClone,
  type PluginSandboxInstance,
  type PortBinding,
} from './stateAndTypes';

type PluginStreamItemKind = 'message' | 'thinking' | 'tool';

interface PluginStreamItemState {
  kind: PluginStreamItemKind;
  text: string;
  toolName?: string;
  status?: string;
}

interface PluginStreamState {
  turnId: string | null;
  order: string[];
  items: Map<string, PluginStreamItemState>;
}

const pluginStreamStates = new Map<string, PluginStreamState>();
let seenConversationFrames = new WeakMap<object, Set<string>>();
const pluginLiveTurnsBySession = new Map<string, ConversationTurn>();
const pluginActiveTurnMetaBySession = new Map<
  string,
  { turnId: string; userText?: string; promptId?: string; startedAt: string }
>();
const lastSubmittedPromptBySession = new Map<
  string,
  { text: string; promptId?: string; submittedAt: number }
>();
let provisionalPluginTurnSeq = 0;

const prevTodosBySession = new Map<string, string>();
const prevModesBySession = new Map<string, string>();
const prevGoalsBySession = new Map<string, unknown>();
const prevWatchedInteractionCounts = new Map<string, readonly [number, number]>();
let prevActiveInteraction = { sid: '', approvals: 0, questions: 0 };
let subscriberBaselinesSeeded = false;

const pluginStreamKey = (sessionId: string, agentId: string): string => `${sessionId}\0${agentId}`;

export function forgetPluginStreamSession(sessionId: string): void {
  const prefix = `${sessionId}\0`;
  for (const key of Array.from(pluginStreamStates.keys())) {
    if (key.startsWith(prefix)) pluginStreamStates.delete(key);
  }
}

export function recordSubmittedPluginPrompt(sessionId: string, text: string, promptId?: string): void {
  lastSubmittedPromptBySession.set(sessionId, {
    text,
    ...(promptId !== undefined ? { promptId } : {}),
    submittedAt: Date.now(),
  });
}

export function buildSessionModes(sessionId: string) {
  const agentState = agentStatesStore().stateOf(sessionId, 'main');
  const modes = modeStore();
  return {
    planMode: modes.planModeBySession[sessionId] ?? modes.planArmedBySession[sessionId] ?? agentState?.planMode ?? false,
    permissionMode:
      permissionsStore().forSession(sessionId) ?? agentState?.permissionMode ?? permissionsStore().resolvedDefault ?? 'manual',
    thinking: (modes.thinkingBySession[sessionId] ?? agentState?.thinking ?? 'off') as string | boolean,
    swarmMode: modes.swarmModeBySession[sessionId] ?? agentState?.swarmMode ?? false,
    towerMode: modes.towerModeBySession[sessionId] ?? agentState?.towerMode ?? false,
  };
}

function buildSessionWorktree(s: {
  id: string;
  cwd: string;
  workspaceId?: string;
  worktree?: { path?: string; branch?: string };
}) {
  const { mergedWorkspaces } = useWorkspaceViews();
  const workspaceRoot = (
    s.workspaceId
      ? (mergedWorkspaces.value.find((w) => w.id === s.workspaceId) ??
        workspacesStore().workspaces.find((w) => w.id === s.workspaceId))
      : undefined
  )?.root;
  const trimSlash = (d: string) => d.replace(/[\\/]+$/, '');
  if (s.worktree?.path) {
    const wtCwd = s.worktree.path || s.cwd;
    const branch = s.worktree.branch || filesStore().gitStatusForRoot(s.id, wtCwd)?.branch || undefined;
    return {
      cwd: wtCwd,
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      isWorktree: true,
      ...(branch ? { branch } : {}),
    };
  }
  if (workspaceRoot !== undefined && s.cwd && trimSlash(s.cwd) !== trimSlash(workspaceRoot)) {
    const branch = filesStore().gitStatusForRoot(s.id, s.cwd)?.branch || undefined;
    return { cwd: s.cwd, workspaceRoot, isWorktree: false, ...(branch ? { branch } : {}) };
  }
  return null;
}

export const buildSessionTodos = (sessionId: string) =>
  agentStatesStore()
    .todosOf(sessionId, 'main')
    .map((it) => ({ title: it.title, status: it.status }));

export function buildSessionPendingInteractions(sessionId: string, source?: AppSessionInteractions) {
  const approvals = source?.approvals ?? approvalsStore().approvalsBySession[sessionId] ?? [];
  const questions = source?.questions ?? approvalsStore().questionsBySession[sessionId] ?? [];
  const out: Array<{
    interactionId: string;
    agentId: string;
    kind: string;
    toolName?: string;
    title?: string;
    createdAt?: number;
  }> = [];
  for (const a of approvals) {
    if (approvalsStore().isApprovalAnswered(sessionId, a.approvalId)) continue;
    const ts = (a as { createdAt?: unknown }).createdAt;
    out.push({
      interactionId: a.approvalId,
      agentId: a.agentId ?? 'main',
      kind: 'approval',
      ...(a.toolName ? { toolName: a.toolName } : {}),
      ...(a.action ? { title: a.action } : {}),
      ...(typeof ts === 'number' && Number.isFinite(ts) ? { createdAt: ts } : {}),
    });
  }
  for (const q of questions) {
    const first = q.questions[0];
    const title = first?.header?.trim() || first?.question?.trim() || undefined;
    const ts = (q as { createdAt?: unknown }).createdAt;
    out.push({
      interactionId: q.questionId,
      agentId: q.agentId ?? 'main',
      kind: 'question',
      toolName: 'AskUserQuestion',
      ...(title ? { title } : {}),
      ...(typeof ts === 'number' && Number.isFinite(ts) ? { createdAt: ts } : {}),
    });
  }
  return out;
}

export function formatPluginSessionRecord(
  s: {
    id: string;
    title: string;
    workspaceId?: string;
    cwd: string;
    mainTurnActive?: boolean;
    busy: boolean;
    pendingInteraction?: string;
    worktree?: { path?: string; branch?: string };
  },
  model: { id: string; displayName: string; maxContextSize: number; capabilities: readonly string[] },
  tokens: { used: number; max: number },
  pendingInteractions: ReturnType<typeof buildSessionPendingInteractions>,
): Record<string, unknown> {
  const fk = pendingInteractions[0]?.kind;
  const pendingInteraction =
    s.pendingInteraction && s.pendingInteraction !== 'none'
      ? s.pendingInteraction
      : fk === 'approval' || fk === 'question'
        ? fk
        : 'none';
  return {
    id: s.id,
    title: s.title,
    workspaceId: s.workspaceId ?? '',
    cwd: s.cwd,
    activity: s.mainTurnActive ? 'turn' : s.busy ? 'background' : 'idle',
    pendingInteraction,
    pendingInteractions,
    modes: buildSessionModes(s.id),
    worktree: buildSessionWorktree(s),
    todos: buildSessionTodos(s.id),
    model,
    goal: goalStore().goalBySession[s.id] ?? null,
    tokens,
  };
}

export function buildSessionInfo(sessionId: string): Record<string, unknown> | null {
  const session = sessionsStore().sessions.find((s) => s.id === sessionId);
  if (!session) return null;
  const agentState = agentStatesStore().stateOf(session.id, 'main');
  const agentUsage = agentStatesStore().usageOf(session.id, 'main');
  const modelId = agentState?.model || session.model || '';
  const catalogModel = modelsStore().models.find((m) => m.id === modelId);
  return formatPluginSessionRecord(
    session,
    {
      id: modelId,
      displayName: catalogModel?.displayName ?? modelId,
      maxContextSize: catalogModel?.maxContextSize ?? session.usage?.contextLimit ?? 0,
      capabilities: catalogModel?.capabilities ?? [],
    },
    {
      used: agentUsage?.contextTokens ?? session.usage?.contextTokens ?? 0,
      max: agentUsage?.contextLimit ?? catalogModel?.maxContextSize ?? session.usage?.contextLimit ?? 0,
    },
    buildSessionPendingInteractions(session.id),
  );
}

export function resolveCurrentPluginWorkspaceAndSession(): { workspaceId?: string; sessionId?: string } {
  const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();
  const workspaceId =
    visibleWorkspace.value?.id ?? activeWorkspaceId.value ?? workspacesStore().storedActiveWorkspaceId ?? undefined;
  const sessionId = sessionsStore().activeSessionId || undefined;
  return { ...(workspaceId ? { workspaceId } : {}), ...(sessionId ? { sessionId } : {}) };
}

export function resolveCurrentWorkspaceIdOrThrow(): string {
  const wsId = resolveCurrentPluginWorkspaceAndSession().workspaceId ?? '';
  if (!wsId) throw new Error('No active workspace');
  return wsId;
}

const collectTodosSessionIds = (): Set<string> =>
  new Set([
    ...sessionsStore().sessions.map((s) => s.id),
    ...Object.keys(agentStatesStore().bySession),
    ...hostState.globalWatchedSessionRefs.keys(),
  ]);

const collectModesSessionIds = (): Set<string> =>
  new Set([
    ...sessionsStore().sessions.map((s) => s.id),
    ...Object.keys(agentStatesStore().bySession),
    ...Object.keys(modeStore().planModeBySession),
    ...Object.keys(modeStore().planArmedBySession),
    ...Object.keys(modeStore().swarmModeBySession),
    ...Object.keys(modeStore().towerModeBySession),
    ...Object.keys(modeStore().thinkingBySession),
    ...Object.keys(permissionsStore().explicit),
    ...Object.keys(permissionsStore().modes),
    ...hostState.globalWatchedSessionRefs.keys(),
  ]);

function clearSubscriberBaselines(): void {
  prevTodosBySession.clear();
  prevModesBySession.clear();
  prevGoalsBySession.clear();
  prevWatchedInteractionCounts.clear();
  prevActiveInteraction = { sid: '', approvals: 0, questions: 0 };
  subscriberBaselinesSeeded = false;
}

function seedSubscriberBaselines(): void {
  clearSubscriberBaselines();
  for (const sid of collectTodosSessionIds()) {
    if (sid) prevTodosBySession.set(sid, JSON.stringify(buildSessionTodos(sid)));
  }
  for (const sid of collectModesSessionIds()) {
    if (sid) prevModesBySession.set(sid, JSON.stringify(buildSessionModes(sid)));
  }
  for (const [sid, goal] of Object.entries(goalStore().goalBySession)) {
    prevGoalsBySession.set(sid, goal);
  }
  const activeSid = sessionsStore().activeSessionId ?? '';
  prevActiveInteraction = {
    sid: activeSid,
    approvals: activeSid ? (approvalsStore().approvalsBySession[activeSid]?.length ?? 0) : 0,
    questions: activeSid ? (approvalsStore().questionsBySession[activeSid]?.length ?? 0) : 0,
  };
  const sidebarIds = new Set(sessionsStore().sessions.map((s) => s.id));
  for (const sid of hostState.globalWatchedSessionRefs.keys()) {
    if (sid === activeSid || sidebarIds.has(sid)) continue;
    prevWatchedInteractionCounts.set(sid, [
      approvalsStore().approvalsBySession[sid]?.length ?? 0,
      approvalsStore().questionsBySession[sid]?.length ?? 0,
    ]);
  }
  subscriberBaselinesSeeded = true;
}

export function recomputeSessionSubscriberCount(): void {
  let count = 0;
  for (const inst of Object.values(hostState.instances)) {
    if (!inst) continue;
    for (const b of [inst.primaryPort, ...inst.auxiliaryPorts]) {
      if (b && (b.sessionSubscribed || b.watchedSessionIds.size > 0)) count += 1;
    }
  }
  const prev = hostState.sessionSubscriberCount.value;
  if (prev === 0 && count > 0 && hostState.hostStarted) seedSubscriberBaselines();
  else if (count === 0 && prev > 0) clearSubscriberBaselines();
  hostState.sessionSubscriberCount.value = count;
}

export function syncInstanceSessionWatchState(instance: PluginSandboxInstance): void {
  const ports = [instance.primaryPort, ...instance.auxiliaryPorts].filter((b): b is PortBinding => b !== null);
  instance.sessionSubscribed = ports.some((b) => b.sessionSubscribed);
  instance.watchedSessionIds.clear();
  for (const b of ports) for (const sid of b.watchedSessionIds) instance.watchedSessionIds.add(sid);
  recomputeSessionSubscriberCount();
}

export function setPortGlobalSessionSubscribed(
  instance: PluginSandboxInstance,
  binding: PortBinding,
  subscribed: boolean,
): void {
  binding.sessionSubscribed = subscribed;
  syncInstanceSessionWatchState(instance);
}

export function retainWatchedSession(
  instance: PluginSandboxInstance,
  binding: PortBinding,
  sessionId: string,
): void {
  if (binding.watchedSessionIds.has(sessionId)) return;
  binding.watchedSessionIds.add(sessionId);
  instance.watchedSessionIds.add(sessionId);
  const prev = hostState.globalWatchedSessionRefs.get(sessionId) ?? 0;
  hostState.globalWatchedSessionRefs.set(sessionId, prev + 1);
  hostState.globalWatchedSessionVersion.value += 1;
  recomputeSessionSubscriberCount();
  if (prev === 0) getEventConn()?.subscribeConversation(sessionId, 'main');
}

export function releaseWatchedSession(
  instance: PluginSandboxInstance,
  binding: PortBinding,
  sessionId: string,
): void {
  if (!binding.watchedSessionIds.delete(sessionId)) return;
  syncInstanceSessionWatchState(instance);
  const next = (hostState.globalWatchedSessionRefs.get(sessionId) ?? 1) - 1;
  if (next <= 0) {
    hostState.globalWatchedSessionRefs.delete(sessionId);
    prevWatchedInteractionCounts.delete(sessionId);
    hostState.globalWatchedSessionVersion.value += 1;
    forgetPluginStreamSession(sessionId);
    if (useMainConversation().mainConversationOf(sessionId) === undefined) {
      getEventConn()?.unsubscribeConversation(sessionId, ['main']);
    }
  } else {
    hostState.globalWatchedSessionRefs.set(sessionId, next);
  }
}

export function releaseAllWatchedSessions(instance: PluginSandboxInstance): void {
  for (const b of [instance.primaryPort, ...instance.auxiliaryPorts]) {
    if (!b) continue;
    b.sessionSubscribed = false;
    for (const sid of Array.from(b.watchedSessionIds)) releaseWatchedSession(instance, b, sid);
  }
  syncInstanceSessionWatchState(instance);
}

const cloneLiveTurn = (
  t: ConversationTurnHeader & { readonly items?: readonly ConversationItem[] },
): ConversationTurn => ({
  ...t,
  steps: [...t.steps],
  items: t.items !== undefined ? t.items.map((it) => ({ ...it })) : [],
});

function trackPluginLiveConversationTurn(
  sessionId: string,
  agentId: string,
  frame: ConversationFrame,
): void {
  if (agentId !== 'main') return;
  if (frame.type === 'turns') {
    const last = frame.turns[frame.turns.length - 1];
    if (last?.status === 'running') pluginLiveTurnsBySession.set(sessionId, cloneLiveTurn(last));
    else pluginLiveTurnsBySession.delete(sessionId);
  } else if (frame.type === 'turn.started') {
    pluginLiveTurnsBySession.set(sessionId, cloneLiveTurn(frame.turn));
    const m = pluginActiveTurnMetaBySession.get(sessionId);
    if (m?.turnId.startsWith('turn_pending_')) {
      pluginActiveTurnMetaBySession.set(sessionId, { ...m, turnId: frame.turn.turn_id });
    }
  } else if (frame.type === 'turn.ended') {
    pluginLiveTurnsBySession.delete(sessionId);
  } else if (frame.type === 'item.started' || frame.type === 'item.ended') {
    const live = pluginLiveTurnsBySession.get(sessionId);
    if (!live || live.turn_id !== frame.turn_id) return;
    const next = [...live.items];
    const idx = next.findIndex((it) => it.item_id === frame.item.item_id);
    if (idx >= 0) next[idx] = { ...frame.item };
    else next.push({ ...frame.item });
    pluginLiveTurnsBySession.set(sessionId, { ...live, items: next });
  } else if (frame.type === 'item.delta' && frame.field === 'text' && frame.delta) {
    const live = pluginLiveTurnsBySession.get(sessionId);
    const idx = live?.turn_id === frame.turn_id ? live.items.findIndex((it) => it.item_id === frame.item_id) : -1;
    const target = idx >= 0 ? live?.items[idx] : undefined;
    if (live && target && (target.type === 'assistant_message' || target.type === 'reasoning')) {
      const next = [...live.items];
      next[idx] = { ...target, text: `${target.text ?? ''}${frame.delta}` };
      pluginLiveTurnsBySession.set(sessionId, { ...live, items: next });
    }
  }
}

export function readLiveOrProvisionalTurns(
  targetId: string,
  serverTurns: ConversationTurn[],
  limit?: number,
): ConversationTurn[] {
  const liveTurn =
    pluginLiveTurnsBySession.get(targetId) ??
    useMainConversation().mainTurnsOf(targetId).findLast((t) => t.status === 'running');
  const activeMeta = pluginActiveTurnMetaBySession.get(targetId);
  const alreadyHasRunning = serverTurns.some(
    (t) =>
      t.status === 'running' ||
      (liveTurn !== undefined && t.turn_id === liveTurn.turn_id) ||
      (activeMeta?.turnId !== undefined && t.turn_id === activeMeta.turnId) ||
      (activeMeta?.promptId !== undefined &&
        t.items.some((it) => it.type === 'user_message' && Array.isArray(it.prompt_ids) && it.prompt_ids.includes(activeMeta.promptId!))),
  );
  if (!alreadyHasRunning && (liveTurn !== undefined || activeMeta !== undefined)) {
    const mkUser = (m: NonNullable<typeof activeMeta>): ConversationItem[] =>
      m.userText !== undefined
        ? [
            {
              type: 'user_message',
              item_id: `user_${m.turnId}`,
              prompt_ids: m.promptId ? [m.promptId] : [],
              placement: 'opener',
              origin: { kind: 'user' },
              text: m.userText,
              attachments: [],
              skills: [],
              status: 'ended',
              created_at: m.startedAt,
            },
          ]
        : [];
    const maxOrd = serverTurns.reduce((acc, t) => Math.max(acc, typeof t.ordinal === 'number' ? t.ordinal : 0), 0);
    serverTurns.push(
      liveTurn !== undefined
        ? { ...liveTurn, items: liveTurn.items.length > 0 || !activeMeta ? [...liveTurn.items] : mkUser(activeMeta) }
        : {
            turn_id: activeMeta!.turnId,
            ordinal: maxOrd + 1,
            kind: 'agent',
            status: 'running',
            started_at: activeMeta!.startedAt,
            steps: [],
            items: mkUser(activeMeta!),
          },
    );
    if (limit !== undefined && limit > 0 && serverTurns.length > limit) return serverTurns.slice(-limit);
  }
  return serverTurns;
}

function resolveTurnStartPayload(sessionId: string): { turnId: string; userText?: string } {
  const liveTurn =
    pluginLiveTurnsBySession.get(sessionId) ??
    useMainConversation().mainTurnsOf(sessionId).findLast((t) => t.status === 'running');
  let turnUserText: string | undefined;
  let turnPromptId: string | undefined;
  let optText: string | undefined;
  let optPromptId: string | undefined;
  for (const item of liveTurn?.items ?? []) {
    if (item.type === 'user_message') {
      if (typeof item.text === 'string' && item.text.trim()) turnUserText = item.text;
      if (Array.isArray(item.prompt_ids) && typeof item.prompt_ids[0] === 'string') turnPromptId = item.prompt_ids[0];
      if (turnUserText !== undefined) break;
    }
  }
  const optList = promptStore().optimisticMessagesBySession[sessionId] ?? [];
  for (let i = optList.length - 1; i >= 0; i -= 1) {
    const msg = optList[i];
    if (!msg) continue;
    const parts = (msg.content ?? [])
      .filter((p): p is { type: 'text'; text: string } => Boolean(p && p.type === 'text' && typeof p.text === 'string' && p.text.trim()))
      .map((p) => p.text);
    const pid = typeof msg.metadata?.['kimiWeb.promptId'] === 'string' ? (msg.metadata['kimiWeb.promptId'] as string) : undefined;
    if (parts.length > 0 || pid !== undefined) {
      optText = parts.length > 0 ? parts.join('\n') : undefined;
      optPromptId = pid;
      break;
    }
  }
  const submitted = lastSubmittedPromptBySession.get(sessionId);
  lastSubmittedPromptBySession.delete(sessionId);
  const rowPrompt = sessionsStore().sessions.find((s) => s.id === sessionId)?.lastPrompt;
  const userText =
    turnUserText ?? optText ?? submitted?.text ?? (typeof rowPrompt === 'string' && rowPrompt.trim() ? rowPrompt : undefined);
  const promptId = turnPromptId ?? optPromptId ?? submitted?.promptId;
  const turnId = liveTurn?.turn_id ?? `turn_pending_${++provisionalPluginTurnSeq}`;
  pluginActiveTurnMetaBySession.set(sessionId, {
    turnId,
    ...(userText !== undefined ? { userText } : {}),
    ...(promptId !== undefined ? { promptId } : {}),
    startedAt: liveTurn?.started_at || new Date().toISOString(),
  });
  return { turnId, ...(userText !== undefined ? { userText } : {}) };
}

function hasPluginSessionListener(sessionId: string): boolean {
  for (const instance of Object.values(hostState.instances)) {
    if (
      instance &&
      (instance.sessionSubscribed || instance.watchedSessionIds.has(sessionId)) &&
      hasScopePermission(instance.effectivePermissions, 'session:read')
    ) {
      return true;
    }
  }
  return false;
}

function resetPluginStreamState(sessionId: string, agentId: string, turnId: string | null): PluginStreamState {
  const state: PluginStreamState = { turnId, order: [], items: new Map() };
  pluginStreamStates.set(pluginStreamKey(sessionId, agentId), state);
  return state;
}

function pluginStreamStateFor(sessionId: string, agentId: string, turnId: string): PluginStreamState {
  const existing = pluginStreamStates.get(pluginStreamKey(sessionId, agentId));
  if (existing && (existing.turnId === turnId || existing.turnId === null)) {
    existing.turnId = turnId;
    return existing;
  }
  return resetPluginStreamState(sessionId, agentId, turnId);
}

const pluginStreamItemKind = (item: ConversationItem): PluginStreamItemKind | null =>
  item.type === 'assistant_message' ? 'message' : item.type === 'reasoning' ? 'thinking' : item.type === 'tool_call' ? 'tool' : null;

function emitPluginTextDelta(
  sessionId: string,
  agentId: string,
  state: PluginStreamState,
  kind: 'message' | 'thinking',
  delta: string,
): void {
  if (!delta) return;
  const parts: string[] = [];
  for (const itemId of state.order) {
    const entry = state.items.get(itemId);
    if (entry && entry.kind === kind && entry.text.length > 0) parts.push(entry.text);
  }
  const fullText = parts.join('\n\n');
  emitPluginSessionEvent({
    type: kind === 'message' ? 'message.delta' : 'thinking.delta',
    sessionId,
    agentId,
    delta,
    fullText,
    data: { delta, fullText },
  });
}

function emitPluginToolCall(
  sessionId: string,
  agentId: string,
  toolCallId: string,
  entry: PluginStreamItemState,
  status: string,
): void {
  if (entry.status === status) return;
  entry.status = status;
  const toolName = entry.toolName ?? '';
  emitPluginSessionEvent({
    type: 'tool.call',
    sessionId,
    agentId,
    toolCallId,
    toolName,
    status,
    data: { toolCallId, toolName, status },
  });
}

function applyPluginStreamItem(
  sessionId: string,
  agentId: string,
  state: PluginStreamState,
  item: ConversationItem,
  phase: 'seed' | 'started' | 'ended',
): void {
  const kind = pluginStreamItemKind(item);
  if (kind === null) return;
  let entry = state.items.get(item.item_id);
  if (!entry) {
    entry = { kind, text: '' };
    state.items.set(item.item_id, entry);
    state.order.push(item.item_id);
  }
  if (item.type === 'tool_call') {
    entry.toolName = item.name;
    const status = phase === 'ended' ? (item.outcome ?? (item.error !== undefined ? 'failed' : 'completed')) : (item.stage ?? 'started');
    if (phase === 'seed') {
      entry.status = status;
      return;
    }
    emitPluginToolCall(sessionId, agentId, item.item_id, entry, status);
    return;
  }
  if (item.type !== 'assistant_message' && item.type !== 'reasoning') return;
  const text = item.text ?? '';
  if (phase === 'seed') {
    if (text.length > entry.text.length) entry.text = text;
    return;
  }
  if (text.length > entry.text.length && text.startsWith(entry.text)) {
    const delta = text.slice(entry.text.length);
    entry.text = text;
    emitPluginTextDelta(sessionId, agentId, state, kind === 'message' ? 'message' : 'thinking', delta);
  } else if (text.length > 0 && !text.startsWith(entry.text)) {
    entry.text = text;
  }
}

export function handlePluginConversationFrame(
  sessionId: string,
  agentId: string,
  frame: ConversationFrame,
): void {
  if (typeof frame === 'object' && frame !== null) {
    const streamId = pluginStreamKey(sessionId, agentId);
    const seen = seenConversationFrames.get(frame);
    if (seen?.has(streamId)) return;
    if (seen) seen.add(streamId);
    else seenConversationFrames.set(frame, new Set([streamId]));
  }
  if ((frame.type === 'item.started' || frame.type === 'item.ended') && frame.item.type === 'tool_call') {
    activatePluginsForToolCall(frame.item.name);
  } else if (frame.type === 'turns') {
    const last = frame.turns[frame.turns.length - 1];
    if (last?.status === 'running') {
      for (const it of last.items) if (it.type === 'tool_call') activatePluginsForToolCall(it.name);
    }
  }
  trackPluginLiveConversationTurn(sessionId, agentId, frame);
  if (!hasPluginSessionListener(sessionId)) {
    forgetPluginStreamSession(sessionId);
    return;
  }
  switch (frame.type) {
    case 'turns': {
      const last = frame.turns[frame.turns.length - 1];
      if (!last || last.status !== 'running') {
        pluginStreamStates.delete(pluginStreamKey(sessionId, agentId));
        return;
      }
      const existing = pluginStreamStates.get(pluginStreamKey(sessionId, agentId));
      const state = existing && existing.turnId === last.turn_id ? existing : resetPluginStreamState(sessionId, agentId, last.turn_id);
      for (const item of last.items) applyPluginStreamItem(sessionId, agentId, state, item, 'seed');
      return;
    }
    case 'turn.started':
      resetPluginStreamState(sessionId, agentId, frame.turn.turn_id);
      return;
    case 'turn.ended':
      pluginStreamStates.delete(pluginStreamKey(sessionId, agentId));
      return;
    case 'item.started':
    case 'item.ended': {
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      applyPluginStreamItem(sessionId, agentId, state, frame.item, frame.type === 'item.started' ? 'started' : 'ended');
      return;
    }
    case 'item.updated': {
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      const entry = state.items.get(frame.item_id);
      if (entry?.kind === 'tool' && typeof frame.set.stage === 'string') {
        emitPluginToolCall(sessionId, agentId, frame.item_id, entry, frame.set.stage);
      }
      return;
    }
    case 'item.delta': {
      if (frame.field !== 'text' || !frame.delta) return;
      const state = pluginStreamStateFor(sessionId, agentId, frame.turn_id);
      const entry = state.items.get(frame.item_id);
      if (!entry || entry.kind === 'tool') return;
      entry.text += frame.delta;
      emitPluginTextDelta(sessionId, agentId, state, entry.kind, frame.delta);
      return;
    }
    case 'turn.updated':
    case 'item.removed':
    case 'turns.removed':
    case 'turns.failed':
    case 'model_context.snapshot':
    case 'notice':
      return;
  }
}

export function emitPluginSessionEvent(ev: {
  type: string;
  sessionId: string;
  agentId?: string;
  turnId?: string;
  userText?: string;
  turn?: unknown;
  todos?: unknown;
  modes?: unknown;
  data?: unknown;
  delta?: string;
  fullText?: string;
  toolCallId?: string;
  toolName?: string;
  status?: string;
}): void {
  if (ev.type === 'turn.start') activateSessionHookAndToolPlugins();
  else if (ev.type === 'session.activated') activatePluginsForSessionOpen();
  else if (ev.type === 'tool.call') activatePluginsForToolCall(ev.toolName);
  for (const instance of Object.values(hostState.instances)) {
    if (!instance || !hasScopePermission(instance.effectivePermissions, 'session:read')) continue;
    let frame: { type: 'event'; channel: string; eventId: string; payload: unknown } | undefined;
    for (const b of [instance.primaryPort, ...instance.auxiliaryPorts]) {
      if (b && (b.sessionSubscribed || b.watchedSessionIds.has(ev.sessionId))) {
        frame ??= { type: 'event', channel: 'session.event', eventId: nextPluginEventId(), payload: unwrapReactiveForClone(ev) };
        b.port.postMessage(frame);
      }
    }
  }
}

export function attachPluginSessionWatchers(onDevModeTurnEnded: () => void): Array<() => void> {
  const stops: Array<() => void> = [onPluginConversationFrame(handlePluginConversationFrame)];

  stops.push(
    watch(
      () => sessionsStore().activeSessionId,
      (sessionId) => {
        if (sessionId) {
          activatePluginsForSessionOpen();
          emitPluginSessionEvent({ type: 'session.activated', sessionId });
        }
      },
      { immediate: true },
    ),
  );

  stops.push(
    watch(
      () => {
        if (!hasPendingToolCallActivationPlugins()) return '';
        const names = new Set<string>();
        for (const list of Object.values(approvalsStore().approvalsBySession)) {
          for (const a of list ?? []) if (a.toolName) names.add(a.toolName);
        }
        return [...names].toSorted().join('\0');
      },
      (digest) => {
        if (digest) for (const name of digest.split('\0')) if (name) activatePluginsForToolCall(name);
      },
      { immediate: true },
    ),
  );

  let previousBusyBySession = new Map<string, boolean>();
  let previousWatchedRunning = new Map<string, boolean>();
  const activeEmittedTurnSessions = new Set<string>();

  const emitTurnStartedIfNeeded = (sid: string): void => {
    if (activeEmittedTurnSessions.has(sid)) return;
    activeEmittedTurnSessions.add(sid);
    const meta = resolveTurnStartPayload(sid);
    const payload = { turnId: meta.turnId, ...(meta.userText !== undefined ? { userText: meta.userText } : {}) };
    emitPluginSessionEvent({ type: 'turn.start', sessionId: sid, ...payload, data: payload });
  };

  const emitTurnEndedIfNeeded = (sid: string): void => {
    activeEmittedTurnSessions.delete(sid);
    pluginActiveTurnMetaBySession.delete(sid);
    pluginLiveTurnsBySession.delete(sid);
    emitPluginSessionEvent({ type: 'turn.end', sessionId: sid });
  };

  stops.push(
    watch(
      () => {
        const sidebar = sessionsStore().sessions.map((s) => [s.id, s.busy, s.pendingInteraction ?? 'none'] as const);
        const sidebarIds = new Set(sidebar.map(([id]) => id));
        const watched: Array<readonly [string, boolean]> = [];
        for (const sid of hostState.globalWatchedSessionRefs.keys()) {
          if (!sidebarIds.has(sid)) watched.push([sid, agentStatesStore().running(sid, 'main')] as const);
        }
        return { version: hostState.globalWatchedSessionVersion.value, sidebar, watched };
      },
      ({ sidebar, watched }) => {
        const nextBusy = new Map<string, boolean>();
        for (const [id, busy, pending] of sidebar) {
          const wasBusy = previousBusyBySession.get(id);
          nextBusy.set(id, busy);
          if ((wasBusy === false || wasBusy === undefined) && busy) emitTurnStartedIfNeeded(id);
          else if (wasBusy === true && !busy) {
            emitTurnEndedIfNeeded(id);
            if (modeStore().pluginDevModeBySession[id]) onDevModeTurnEnded();
          }
          if (pending !== 'none') {
            emitPluginSessionEvent({ type: 'interaction.pending', sessionId: id, data: { kind: pending } });
          }
        }
        previousBusyBySession = nextBusy;

        const nextWatched = new Map<string, boolean>();
        for (const [sid, running] of watched) {
          const wasRunning = previousWatchedRunning.get(sid);
          nextWatched.set(sid, running);
          if ((wasRunning === false || wasRunning === undefined) && running) emitTurnStartedIfNeeded(sid);
          else if (wasRunning === true && !running) emitTurnEndedIfNeeded(sid);
        }
        previousWatchedRunning = nextWatched;
      },
    ),
  );

  stops.push(
    watch(
      () => {
        if (hostState.sessionSubscriberCount.value <= 0) return null;
        const todosSnap: Array<readonly [string, ReturnType<typeof buildSessionTodos>, string]> = [];
        for (const sid of collectTodosSessionIds()) {
          if (sid) {
            const v = buildSessionTodos(sid);
            todosSnap.push([sid, v, JSON.stringify(v)] as const);
          }
        }
        const modesSnap: Array<readonly [string, ReturnType<typeof buildSessionModes>, string]> = [];
        for (const sid of collectModesSessionIds()) {
          if (sid) {
            const v = buildSessionModes(sid);
            modesSnap.push([sid, v, JSON.stringify(v)] as const);
          }
        }
        const goalsSnap = Object.entries(goalStore().goalBySession);
        const activeSid = sessionsStore().activeSessionId ?? '';
        const activeCounts: readonly [string, number, number] = [
          activeSid,
          activeSid ? (approvalsStore().approvalsBySession[activeSid]?.length ?? 0) : 0,
          activeSid ? (approvalsStore().questionsBySession[activeSid]?.length ?? 0) : 0,
        ];
        const sidebarIds = new Set(sessionsStore().sessions.map((s) => s.id));
        const watchedCounts: Array<readonly [string, number, number]> = [];
        for (const sid of hostState.globalWatchedSessionRefs.keys()) {
          if (sid === activeSid || sidebarIds.has(sid)) continue;
          watchedCounts.push([
            sid,
            approvalsStore().approvalsBySession[sid]?.length ?? 0,
            approvalsStore().questionsBySession[sid]?.length ?? 0,
          ] as const);
        }
        return { watchedVersion: hostState.globalWatchedSessionVersion.value, todosSnap, modesSnap, goalsSnap, activeCounts, watchedCounts };
      },
      (snap) => {
        if (snap === null) {
          clearSubscriberBaselines();
          return;
        }
        if (!subscriberBaselinesSeeded) {
          seedSubscriberBaselines();
          return;
        }

        const seenTodos = new Set<string>();
        for (const [sid, todos, digest] of snap.todosSnap) {
          seenTodos.add(sid);
          const prev = prevTodosBySession.get(sid);
          prevTodosBySession.set(sid, digest);
          if ((prev === undefined && todos.length > 0) || (prev !== undefined && prev !== digest)) {
            emitPluginSessionEvent({ type: 'todos.updated', sessionId: sid, todos, data: { todos } });
          }
        }
        for (const sid of Array.from(prevTodosBySession.keys())) if (!seenTodos.has(sid)) prevTodosBySession.delete(sid);

        const seenModes = new Set<string>();
        for (const [sid, modes, digest] of snap.modesSnap) {
          seenModes.add(sid);
          const prev = prevModesBySession.get(sid);
          prevModesBySession.set(sid, digest);
          if (prev !== undefined && prev !== digest) {
            emitPluginSessionEvent({ type: 'modes.updated', sessionId: sid, modes, data: { modes } });
          }
        }
        for (const sid of Array.from(prevModesBySession.keys())) if (!seenModes.has(sid)) prevModesBySession.delete(sid);

        const seenGoals = new Set<string>();
        for (const [sid, goal] of snap.goalsSnap) {
          seenGoals.add(sid);
          if (goal !== prevGoalsBySession.get(sid)) {
            prevGoalsBySession.set(sid, goal);
            emitPluginSessionEvent({ type: 'goal.updated', sessionId: sid, data: goal });
          }
        }
        for (const sid of Array.from(prevGoalsBySession.keys())) if (!seenGoals.has(sid)) prevGoalsBySession.delete(sid);

        const [activeSid, activeApprovals, activeQuestions] = snap.activeCounts;
        if (activeSid) {
          const prevA = prevActiveInteraction.sid === activeSid ? prevActiveInteraction.approvals : 0;
          const prevQ = prevActiveInteraction.sid === activeSid ? prevActiveInteraction.questions : 0;
          if (activeApprovals > prevA || activeQuestions > prevQ) {
            emitPluginSessionEvent({
              type: 'interaction.pending',
              sessionId: activeSid,
              data: { approvals: activeApprovals, questions: activeQuestions },
            });
          }
        }
        prevActiveInteraction = { sid: activeSid, approvals: activeApprovals, questions: activeQuestions };

        const seenWatched = new Set<string>();
        for (const [sid, approvals, questions] of snap.watchedCounts) {
          seenWatched.add(sid);
          const [prevA, prevQ] = prevWatchedInteractionCounts.get(sid) ?? [0, 0];
          prevWatchedInteractionCounts.set(sid, [approvals, questions]);
          if (approvals > prevA || questions > prevQ) {
            emitPluginSessionEvent({
              type: 'interaction.pending',
              sessionId: sid,
              data: { approvals, questions },
            });
          }
        }
        for (const sid of Array.from(prevWatchedInteractionCounts.keys())) if (!seenWatched.has(sid)) prevWatchedInteractionCounts.delete(sid);
      },
      { immediate: true },
    ),
  );

  return stops;
}

export function resetPluginStreamTracking(hardReset: boolean): void {
  hostState.globalWatchedSessionRefs.clear();
  hostState.globalWatchedSessionVersion.value = hardReset ? 0 : hostState.globalWatchedSessionVersion.value + 1;
  hostState.sessionSubscriberCount.value = 0;
  clearSubscriberBaselines();
  pluginStreamStates.clear();
  seenConversationFrames = new WeakMap<object, Set<string>>();
  pluginLiveTurnsBySession.clear();
  pluginActiveTurnMetaBySession.clear();
  lastSubmittedPromptBySession.clear();
}
