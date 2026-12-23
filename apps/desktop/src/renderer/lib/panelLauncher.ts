
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { hasDesktopBridge } from '@moonshot-ai/app-core/lib';
import { panelLauncherOrder, panelRegistry, type PanelLauncherType } from '@moonshot-ai/app-client/panel';
import { resolvedBindingKeys } from '../composables/useShortcuts';
import { isDebugModeEnabled } from '@moonshot-ai/app-client/trace';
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
    case 'project':
    case 'project-overview':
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

export type PanelLauncherCanOpen = Record<'diff' | 'browser' | 'term' | 'files' | 'btw', boolean> & {
  project?: boolean;
  'project-overview'?: boolean;
};

export function panelLauncherItems(
  canOpen: PanelLauncherCanOpen,
  t: Translator,
): PanelLauncherItem[] {
  const desktop = hasDesktopBridge();
  const debug = isDebugModeEnabled();
  return panelLauncherOrder
    .filter((type) => desktop || (type !== 'browser' && type !== 'term'))
    .filter((type) => debug || type !== 'inspector')
    .filter((type) => (type !== 'project' && type !== 'project-overview') || canOpen[type] === true)
    .map((type) => ({
      type,
      icon: panelRegistry[type].icon,
      label: t(panelRegistry[type].i18nKey),
      keys: desktop ? panelLauncherShortcutKeys(type) : [],
      disabled:
        type !== 'inspector' &&
        type !== 'project' &&
        type !== 'project-overview' &&
        !canOpen[type],
    }));
}
