
import type { Translator } from '../core/contracts';
import { hasDesktopBridge } from '../core/lib';
import { panelLauncherOrder, panelRegistry, type PanelLauncherType } from '../client/panel';
import { resolvedBindingKeys } from '../composables/useShortcuts';
import { isDebugModeEnabled } from '../client/lib/trace';
import type { AppActionId } from '../../shared/action-ids';

const RIGHT_PANEL_ACTIONS: ReadonlySet<AppActionId> = new Set([
  'toggleRightPanel',
  'toggleFilesPanel',
  'openDiffTab',
  'toggleSideChat',
  'newTerminalTab',
]);

export function isRightPanelAction(id: AppActionId): boolean {
  return RIGHT_PANEL_ACTIONS.has(id);
}

export function panelLauncherShortcutKeys(type: PanelLauncherType): string[] {
  switch (type) {
    case 'diff':
      return resolvedBindingKeys('openDiffTab');
    case 'browser':
      return ['mod', 't'];
    case 'term':
      return resolvedBindingKeys('toggleTerminal');
    case 'btw':
      return resolvedBindingKeys('toggleSideChat');
    case 'files':
      return resolvedBindingKeys('toggleFilesPanel');
    case 'inspector':
      return [];
  }
}

export interface PanelLauncherItem {
  type: PanelLauncherType;
  icon: string;
  iconUrl?: string;
  label: string;
  keys: string[];
  disabled: boolean;
}

export function sessionInfoAvailableItems(
  available: readonly PanelLauncherItem[],
  browserOnly: boolean,
): PanelLauncherItem[] {
  return available.filter((item) =>
    browserOnly ? item.type === 'browser' : item.type !== 'diff' && item.type !== 'inspector',
  );
}

export function panelLauncherItems(
  canOpen: Record<Exclude<PanelLauncherType, 'inspector'>, boolean>,
  t: Translator,
): PanelLauncherItem[] {
  const desktop = hasDesktopBridge();
  const debug = isDebugModeEnabled();
  return panelLauncherOrder
    .filter((type) => desktop || (type !== 'browser' && type !== 'term'))
    .filter((type) => debug || type !== 'inspector')
    .map((type) => ({
      type,
      icon: panelRegistry[type].icon,
      label: t(panelRegistry[type].i18nKey),
      keys: desktop ? panelLauncherShortcutKeys(type) : [],
      disabled: type !== 'inspector' && !canOpen[type],
    }));
}
