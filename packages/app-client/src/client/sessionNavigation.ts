import { createSessionRoute } from './sessionRoute';
import { createSessionSelection, type SessionSelectionDeps } from './sessionSelection';
import type { ExtendedState } from './types';

export function createSessionNavigation(
  rawState: ExtendedState,
  deps: Omit<SessionSelectionDeps, 'writeSessionUrl' | 'setMainView' | 'setSessionLoading'>,
) {
  const sessionSelection = createSessionSelection({
    ...deps,
    writeSessionUrl: (sessionId, mode, source) => sessionRoute.writeSessionUrl(sessionId, mode, source),
    setMainView: (view) => {
      rawState.mainView = view;
    },
    setSessionLoading: (loading) => {
      rawState.sessionLoading = loading;
    },
  });
  const sessionRoute = createSessionRoute(rawState, {
    boundTaskSource: sessionSelection.boundTaskSource,
    openTaskSession: sessionSelection.openTaskSession,
    beginNavigation: sessionSelection.beginNavigation,
    isCurrentNavigation: sessionSelection.isCurrentNavigation,
    selectSession: sessionSelection.selectSession,
    fetchSessionIntoList: sessionSelection.fetchSessionIntoList,
    setActiveSessionId: deps.setActiveSessionId,
  });
  return { sessionSelection, sessionRoute };
}
