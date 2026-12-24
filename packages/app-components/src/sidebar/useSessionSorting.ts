import { computed, type ComputedRef, type Ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { Session, WorkspaceGroup } from '@moonshot-ai/app-core/client/types';
import {
  sessionViewsStore,
  sessionsStore,
  sidebarOrderStore,
  sortProjects,
  workspacesStore,
  type ProjectOrder,
  type SortableProject,
} from '@moonshot-ai/app-client/stores';

type Pending = Readonly<Record<string, { approvals: number; questions: number }>>;

function latest(times: readonly (string | undefined)[]): string | undefined {
  return times.reduce<string | undefined>((a, b) => (a === undefined || (b !== undefined && b > a) ? b : a), undefined);
}

function earliest(times: readonly (string | undefined)[]): string | undefined {
  return times.reduce<string | undefined>((a, b) => (a === undefined || (b !== undefined && b < a) ? b : a), undefined);
}

export function useSessionSorting(pendingBySession: Readonly<Ref<Pending>>): {
  sortSessions: (sessions: Session[]) => Session[];
  sortGroups: (groups: WorkspaceGroup[]) => WorkspaceGroup[];
  groupOrder: ComputedRef<ProjectOrder>;
} {
  const { locale } = useI18n();
  const order = sidebarOrderStore();
  const views = sessionViewsStore();
  const createdAt = computed(() => new Map(sessionsStore().sessions.map((session) => [session.id, session.createdAt])));
  const groupOrder = computed<ProjectOrder>(() => order.workspaceOrder ?? workspacesStore().workspaceSortMode);

  function waits(session: Session): boolean {
    const pending = pendingBySession.value[session.id];
    return (pending !== undefined && pending.approvals + pending.questions > 0)
      || (session.pendingInteraction !== undefined && session.pendingInteraction !== 'none');
  }

  function news(sessions: readonly Session[]): Pick<SortableProject, 'waiting' | 'finished'> {
    return {
      waiting: sessions.filter(waits).length,
      finished: sessions.filter((session) => views.unreadBySession[session.id] === true).length,
    };
  }

  function sortBy<T>(list: T[], by: ProjectOrder, describe: (item: T) => SortableProject, manual: readonly string[]): T[] {
    const items = new Map(list.map((item) => {
      const described = describe(item);
      return [described, item] as const;
    }));
    return sortProjects([...items.keys()], by, manual, locale.value).map((described) => items.get(described)!);
  }

  return {
    groupOrder,
    sortSessions(sessions) {
      if (order.sessionOrder === 'recent') return sessions;
      return sortBy(sessions, order.sessionOrder, (session) => ({
        id: session.id,
        name: session.title,
        createdAt: createdAt.value.get(session.id),
        updatedAt: session.updatedAt,
        ...news([session]),
      }), order.sessionIds);
    },
    sortGroups(groups) {
      if (order.workspaceOrder === undefined) return groups;
      return sortBy(groups, order.workspaceOrder, ({ workspace, sessions }) => ({
        id: workspace.id,
        name: workspace.name,
        createdAt: earliest(sessions.map((session) => createdAt.value.get(session.id))),
        updatedAt: latest(sessions.map((session) => session.updatedAt)),
        ...news(sessions),
      }), []);
    },
  };
}
