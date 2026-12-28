import { sessionViewsStore } from '../stores/sessionViews';

export interface ProjectNews {
  waiting: number;
  unread: boolean;
}

export interface ProjectNewsSource {
  readonly threadCounts?: { readonly waitingOnYou: number };
  readonly waiting?: number;
  readonly coordinatorSessionId?: string;
}

export function projectNews(source: ProjectNewsSource): ProjectNews {
  const mainChat = source.coordinatorSessionId;
  return {
    waiting: source.waiting ?? source.threadCounts?.waitingOnYou ?? 0,
    unread: mainChat !== undefined && sessionViewsStore().unreadBySession[mainChat] === true,
  };
}
