import { computed, ref, type Ref } from 'vue';
import type { PanelCloseAction } from '@moonshot-ai/app-client/panel';
import { registerBrowserOverlayMenu } from './browserOverlayMenu';

export interface PanelTabContextItem {
  kind?: 'item' | 'separator';
  id: string;
  icon?: string;
  label?: string;
  disabled?: boolean;
  danger?: boolean;
}

export interface PanelTabPluginContextOptions {
  pluginId: string;
  hasPendingPermissions?: boolean;
  canReload?: boolean;
  canOpenDebugWindow?: boolean;
  canDisable?: boolean;
}

interface PanelContextMenuHandle {
  show: (x: number, y: number, trigger: HTMLElement | undefined, keyboard: boolean) => Promise<void>;
  close: () => void;
}

export function panelTabContextItems(
  t: (key: string) => string,
  options: {
    index: number;
    count: number;
    pinned?: boolean;
    move?: 'right' | 'bottom';
    plugin?: PanelTabPluginContextOptions;
  },
): PanelTabContextItem[] {
  const pinned = options.pinned === true;
  const items: PanelTabContextItem[] = [
    { id: pinned ? 'unpin' : 'pin', icon: pinned ? 'unpin' : 'pin', label: t(pinned ? 'panel.unpinTab' : 'panel.pinTab') },
    { id: 'close', icon: 'close', label: t('panel.closeTab'), disabled: pinned },
    { id: 'close-others', icon: 'tab-close-others', label: t('panel.closeOthers'), disabled: options.count <= 1 },
    { id: 'close-to-right', icon: 'tab-close-right', label: t('panel.closeToRight'), disabled: options.index < 0 || options.index === options.count - 1 },
    { id: 'close-all', icon: 'tabs-close-all', label: t('panel.closeAll') },
  ];
  if (options.move === 'right') items.push({ id: 'move', icon: 'arrow-right', label: t('terminal.moveToRightPanel') });
  if (options.move === 'bottom') items.push({ id: 'move', icon: 'arrow-down', label: t('terminal.moveToBottomPanel') });
  if (options.plugin) {
    items.push({ kind: 'separator', id: 'plugin-sep' });
    if (options.plugin.hasPendingPermissions) {
      items.push({
        id: 'plugin:approve',
        icon: 'shield-question',
        label: t('settings.plugins.confirmPermissionsAction'),
      });
    }
    items.push({
      id: 'plugin:settings',
      icon: 'settings',
      label: t('settings.plugins.pluginSettingsAndPermissions'),
    });
    if (options.plugin.canReload !== false) {
      items.push({
        id: 'plugin:reload',
        icon: 'refresh',
        label: t('settings.plugins.reloadPluginAction'),
      });
    }
    if (options.plugin.canOpenDebugWindow !== false) {
      items.push({
        id: 'plugin:debug',
        icon: 'terminal',
        label: t('settings.plugins.openDebugWindow'),
      });
    }
    items.push({
      id: 'plugin:disable',
      icon: 'power',
      label: t('settings.plugins.disablePluginAction'),
      disabled: options.plugin.canDisable === false,
    });
    items.push({
      id: 'plugin:manage-all',
      icon: 'plugin',
      label: t('settings.plugins.manageAllPlugins'),
    });
  }
  return items;
}

const closeActions: Record<string, PanelCloseAction> = {
  'close': 'close',
  'close-others': 'others',
  'close-to-right': 'right',
  'close-all': 'all',
};

export function panelTabCloseAction(action: string): PanelCloseAction | undefined {
  return closeActions[action];
}

export function usePanelTabContextMenu(options: {
  id: string;
  items: (tabId: string | null) => PanelTabContextItem[];
  select: (action: string, tabId: string) => void;
  trigger: (tabId: string) => HTMLElement | undefined;
}): {
  menuRef: Ref<PanelContextMenuHandle | null>;
  items: Ref<PanelTabContextItem[]>;
  select: (action: string) => void;
  show: (tabId: string, x: number, y: number, keyboard?: boolean) => void;
  close: () => void;
} {
  const menuRef = ref<PanelContextMenuHandle | null>(null);
  const tabId = ref<string | null>(null);
  const items = computed(() => options.items(tabId.value));
  function select(action: string): void {
    if (tabId.value !== null) options.select(action, tabId.value);
  }
  const overlay = registerBrowserOverlayMenu({
    id: options.id, placement: 'bottom-start', offset: 0,
    items: () => items.value.map(item => (
      item.kind === 'separator'
        ? { kind: 'separator' as const }
        : {
            kind: 'item' as const,
            id: item.id,
            label: item.label ?? '',
            ...(item.icon !== undefined ? { icon: item.icon } : {}),
            ...(item.disabled === true ? { disabled: true } : {}),
            ...(item.danger === true ? { danger: true } : {}),
          }
    )),
    onSelect: select,
  });
  function show(id: string, x: number, y: number, keyboard = false): void {
    tabId.value = id;
    const trigger = options.trigger(id);
    if (overlay.available) {
      overlay.showAt({ x: Math.max(0, x), y: Math.max(0, y), width: 0, height: 0 }, {
        initialFocus: keyboard ? 'first-item' : 'none', focusReturn: trigger,
      });
      return;
    }
    void menuRef.value?.show(x, y, trigger, keyboard);
  }
  function close(): void {
    menuRef.value?.close();
    overlay.close();
  }
  return { menuRef, items, select, show, close };
}
