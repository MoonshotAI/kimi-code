
import { computed, watch, type ComputedRef, type Ref } from 'vue';
import { sessionDisplayStatus } from '../core/lib';
import { useSessionViews } from '../client/composables';
import { sessionViewsStore } from '../client/stores';

import { i18n } from '../locale';
import type { SessionCreatedSource } from '../../shared/track-events';

export interface TrayAttentionItem {
  sessionId: string;
  title: string;
  unread: boolean;
  approvals: number;
  questions: number;
}

export interface TrayRecentSessionItem {
  sessionId: string;
  title: string;
  workspaceName: string;
  updatedAt: string;
}

export interface TrayAttentionCounts {
  unread: number;
  approvals: number;
  questions: number;
  items: TrayAttentionItem[];
  recentItems: TrayRecentSessionItem[];
}

interface TrayAttentionSession {
  id: string;
  title: string;
  busy?: boolean;
  updatedAt?: string;
  archived?: boolean;
  pendingInteraction?: 'none' | 'approval' | 'question';
  lastTurnReason?: 'completed' | 'cancelled' | 'failed';
}

const MAX_RECENT_ITEMS = 5;

export function buildTrayAttention(
  sessions: ReadonlyArray<TrayAttentionSession>,
  visibleSessionIds: ReadonlySet<string>,
  unreadBySession: Record<string, boolean>,
  pendingBySession: Record<string, { approvals: number; questions: number }>,
  workspaceNames: ReadonlyMap<string, string> = new Map(),
): TrayAttentionCounts {
  const items: TrayAttentionItem[] = [];
  const attentionIds = new Set<string>();
  let unread = 0;
  let approvals = 0;
  let questions = 0;
  for (const session of sessions) {
    if (!visibleSessionIds.has(session.id)) continue;
    const pending = pendingBySession[session.id];
    const pendingInteraction = pending === undefined ? session.pendingInteraction : undefined;
    const itemApprovals =
      pending !== undefined
        ? pending.approvals
        : pendingInteraction === 'approval'
          ? 1
          : 0;
    const itemQuestions =
      pending !== undefined
        ? pending.questions
        : pendingInteraction === 'question'
          ? 1
          : 0;
    const status = sessionDisplayStatus({
      busy: session.busy ?? false,
      unread: unreadBySession[session.id] === true,
      approvalCount: itemApprovals,
      questionCount: itemQuestions,
      pendingInteraction,
      lastTurnReason: session.lastTurnReason,
    });
    const itemUnread = status === 'unread';
    if (!itemUnread && itemApprovals === 0 && itemQuestions === 0) continue;
    if (itemUnread) unread += 1;
    approvals += itemApprovals;
    questions += itemQuestions;
    attentionIds.add(session.id);
    items.push({
      sessionId: session.id,
      title: session.title,
      unread: itemUnread,
      approvals: itemApprovals,
      questions: itemQuestions,
    });
  }
  const recentItems = sessions
    .filter(
      (session) =>
        visibleSessionIds.has(session.id) && session.archived !== true && !attentionIds.has(session.id),
    )
    .toSorted((a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0))
    .slice(0, MAX_RECENT_ITEMS)
    .map((session) => ({
      sessionId: session.id,
      title: session.title,
      workspaceName: workspaceNames.get(session.id) ?? '',
      updatedAt: session.updatedAt ?? '',
    }));
  return { unread, approvals, questions, items, recentItems };
}

export function trayAttentionEqual(a: TrayAttentionCounts, b: TrayAttentionCounts): boolean {
  if (
    a.unread !== b.unread ||
    a.approvals !== b.approvals ||
    a.questions !== b.questions ||
    a.items.length !== b.items.length ||
    a.recentItems.length !== b.recentItems.length
  ) {
    return false;
  }
  const itemsMatch = a.items.every((item, index) => {
    const other = b.items[index]!;
    return (
      item.sessionId === other.sessionId &&
      item.title === other.title &&
      item.unread === other.unread &&
      item.approvals === other.approvals &&
      item.questions === other.questions
    );
  });
  return (
    itemsMatch &&
    a.recentItems.every((item, index) => {
      const other = b.recentItems[index]!;
      return (
        item.sessionId === other.sessionId &&
        item.title === other.title &&
        item.workspaceName === other.workspaceName &&
        item.updatedAt === other.updatedAt
      );
    })
  );
}

export function createTrayAttentionReporter(
  bridge: Pick<TrayAttentionBridge, 'setTrayAttention'> | undefined,
  attention: ComputedRef<TrayAttentionCounts | null>,
): () => void {
  if (bridge === undefined) {
    return () => {};
  }
  let lastPushed: TrayAttentionCounts | null = null;
  return watch(
    attention,
    (value) => {
      if (value === null) return;
      if (lastPushed !== null && trayAttentionEqual(value, lastPushed)) {
        return;
      }
      lastPushed = value;
      bridge.setTrayAttention(value);
    },
    { immediate: true },
  );
}

export function createTraySessionSelector(
  bridge: Pick<TrayAttentionBridge, 'onTraySelectSession'> | undefined,
  openSession: (sessionId: string) => void,
): () => void {
  if (bridge === undefined) {
    return () => {};
  }
  return bridge.onTraySelectSession(openSession);
}

export function runWhenInitialized(initialized: Ref<boolean>, fn: () => void): () => void {
  if (initialized.value) {
    fn();
    return () => {};
  }
  const stop = watch(initialized, (ready) => {
    if (!ready) return;
    stop();
    fn();
  });
  return stop;
}

interface TrayAttentionBridge {
  setTrayAttention: (attention: TrayAttentionCounts) => void;
  onTraySelectSession: (cb: (sessionId: string) => void) => () => void;
  setLocale: (locale: 'en' | 'zh') => void;
}

export function createTrayLocaleSync(
  bridge: Pick<TrayAttentionBridge, 'setLocale'> | undefined,
  locale: Ref<string>,
): () => void {
  if (bridge === undefined) {
    return () => {};
  }
  return watch(
    locale,
    (value) => {
      bridge.setLocale(value === 'zh' ? 'zh' : 'en');
    },
    { immediate: true },
  );
}

interface TrayAttentionSource {
  initialized: Ref<boolean>;
  selectSession: (
    sessionId: string,
    opts?: { source?: SessionCreatedSource },
  ) => Promise<void>;
}

export function useTrayAttention(client: TrayAttentionSource): void {
  const bridge = (window as { kimiDesktop?: TrayAttentionBridge }).kimiDesktop;
  if (
    typeof bridge?.setTrayAttention !== 'function' ||
    typeof bridge.onTraySelectSession !== 'function' ||
    typeof bridge.setLocale !== 'function'
  ) {
    return;
  }
  const { sessions, sessionsForView, pendingBySession } = useSessionViews();
  const visibleSessionIds = computed(
    () => new Set(sessionsForView.value.map((session) => session.id)),
  );
  const workspaceNames = computed(
    () => new Map(sessionsForView.value.map((session) => [session.id, session.workspaceName ?? ''])),
  );
  const attention = computed<TrayAttentionCounts | null>(() => {
    if (!client.initialized.value) return null;
    return buildTrayAttention(
      sessions.value,
      visibleSessionIds.value,
      sessionViewsStore().unreadBySession,
      pendingBySession.value,
      workspaceNames.value,
    );
  });
  createTrayAttentionReporter(bridge, attention);
  createTraySessionSelector(bridge, (sessionId) => {
    runWhenInitialized(client.initialized, () => {
      void client.selectSession(sessionId, { source: 'tray' }).catch(() => {});
    });
  });
  createTrayLocaleSync(bridge, i18n.global.locale);
}
