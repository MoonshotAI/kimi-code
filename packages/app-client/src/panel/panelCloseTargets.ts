import { isFixedPanelTab } from './panelRegistry';

export type PanelCloseAction = 'close' | 'others' | 'right' | 'all';

export function panelCloseTargets<T extends { id: string }>(allTabs: readonly T[], action: PanelCloseAction, id?: string): T[] {
  const tabs = allTabs.filter(tab => !isFixedPanelTab(tab.id));
  if (action === 'all') return tabs;
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return isFixedPanelTab(id) && action !== 'close' ? tabs : [];
  if (action === 'close') return tabs.slice(index, index + 1);
  if (action === 'right') return tabs.slice(index + 1);
  return tabs.filter(tab => tab.id !== id);
}
