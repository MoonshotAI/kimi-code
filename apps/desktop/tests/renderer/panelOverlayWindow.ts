import type {
  BrowserOverlayAction,
  BrowserOverlayClosed,
  BrowserOverlayDialogAction,
  BrowserOverlayDialogClosed,
  BrowserOverlayDialogRequest,
  BrowserOverlayMenuItem,
  BrowserOverlayMenuRequest,
} from '../../src/shared/browser-overlay';
import { settle } from './features/helpers/dom';

type MenuEntry = Extract<BrowserOverlayMenuItem, { kind: 'item' }>;

export function overlayWindow() {
  const listeners = {
    action: new Set<(payload: BrowserOverlayAction) => void>(),
    closed: new Set<(payload: BrowserOverlayClosed) => void>(),
    dialogAction: new Set<(payload: BrowserOverlayDialogAction) => void>(),
    dialogClosed: new Set<(payload: BrowserOverlayDialogClosed) => void>(),
  };
  const on = <T>(set: Set<T>) => (cb: T) => {
    set.add(cb);
    return () => { set.delete(cb); };
  };
  const shown = { menu: null as BrowserOverlayMenuRequest | null, dialog: null as BrowserOverlayDialogRequest | null };
  const items = (): MenuEntry[] => (shown.menu?.items ?? []).flatMap(item => (item.kind === 'item' ? [item] : []));

  async function choose(itemId: string, keepOpen = false): Promise<void> {
    const menuId = shown.menu!.menuId;
    if (!keepOpen) shown.menu = null;
    for (const cb of listeners.action) cb({ menuId, itemId, ...(keepOpen ? { keepOpen } : {}) });
    await settle();
  }

  return {
    bridge: {
      browserOverlaySupported: true,
      browserOverlayOpenMenu: (request: BrowserOverlayMenuRequest) => {
        const replaced = shown.menu;
        shown.menu = request;
        if (replaced !== null && replaced.menuId !== request.menuId) for (const cb of listeners.closed) cb({ menuId: replaced.menuId, reason: 'replaced' });
      },
      browserOverlayCloseMenu: (menuId: string) => {
        if (shown.menu?.menuId === menuId) shown.menu = null;
        for (const cb of listeners.closed) cb({ menuId, reason: 'programmatic' });
      },
      onBrowserOverlayAction: on(listeners.action),
      onBrowserOverlayClosed: on(listeners.closed),
      browserOverlayOpenDialog: (request: BrowserOverlayDialogRequest) => { shown.dialog = request; },
      browserOverlayCloseDialog: () => { shown.dialog = null; },
      onBrowserOverlayDialogAction: on(listeners.dialogAction),
      onBrowserOverlayDialogClosed: on(listeners.dialogClosed),
    },
    shown,
    items,
    labels: () => items().map(item => item.label),
    disabled: () => items().filter(item => item.disabled === true).map(item => item.label),
    selected: () => items().filter(item => item.selected === true).map(item => item.label),
    choose,
    async pick(label: string): Promise<void> {
      const item = items().find(candidate => candidate.label === label);
      if (item === undefined || item.disabled === true) throw new Error(`Cannot choose "${label}" from ${items().map(entry => entry.label).join(', ')}`);
      await choose(item.id, item.keepOpen === true);
    },
    async leave(reason: 'escape' | 'dismiss'): Promise<void> {
      const menuId = shown.menu!.menuId;
      shown.menu = null;
      for (const cb of listeners.closed) cb({ menuId, reason });
      await settle();
    },
    async answer(action: BrowserOverlayDialogAction['action'], value?: string): Promise<void> {
      const dialogId = shown.dialog!.dialogId;
      for (const cb of listeners.dialogAction) cb({ dialogId, action, ...(value === undefined ? {} : { value }) });
      await settle();
    },
  };
}
