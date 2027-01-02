import { inject, provide, type InjectionKey } from 'vue';
import {
  parseInternalPage,
  type InternalPage,
  type InternalPluginsView,
  type InternalSettingsTab,
  type NewSessionOptions,
} from './internalPage';

export interface InternalPageHandlers {
  signedIn: () => boolean;
  openLogin: () => void;
  openSettings: (tab: InternalSettingsTab) => void;
  openPlugins: (target: { view: InternalPluginsView } | { pluginId: string }) => void;
  openNewSession: (options: NewSessionOptions) => void;
}

export interface InternalPageNavigator {
  canOpen: (link: string) => boolean;
  open: (link: string) => boolean;
}

const InternalPageKey: InjectionKey<InternalPageNavigator> = Symbol('internal-page');

const UNAVAILABLE: InternalPageNavigator = { canOpen: () => false, open: () => false };

export function createInternalPageNavigator(handlers: InternalPageHandlers): InternalPageNavigator {
  function openable(link: string): InternalPage | null {
    const page = parseInternalPage(link);
    if (page?.kind === 'login' && handlers.signedIn()) return null;
    return page;
  }

  return {
    canOpen: (link) => openable(link) !== null,
    open(link) {
      const page = openable(link);
      if (page === null) return false;
      switch (page.kind) {
        case 'login':
          handlers.openLogin();
          break;
        case 'settings':
          handlers.openSettings(page.tab);
          break;
        case 'plugins':
          handlers.openPlugins({ view: page.view });
          break;
        case 'plugin-detail':
          handlers.openPlugins({ pluginId: page.pluginId });
          break;
        case 'new-session': {
          const { kind: _kind, ...options } = page;
          handlers.openNewSession(options);
          break;
        }
      }
      return true;
    },
  };
}

export function provideInternalPage(handlers: InternalPageHandlers): InternalPageNavigator {
  const navigator = createInternalPageNavigator(handlers);
  provide(InternalPageKey, navigator);
  return navigator;
}

export function useInternalPage(): InternalPageNavigator {
  return inject(InternalPageKey, UNAVAILABLE);
}
