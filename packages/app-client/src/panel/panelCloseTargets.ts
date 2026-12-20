export type PanelCloseAction = 'close' | 'others' | 'right' | 'all';

export function panelCloseTargets<T extends { id: string; pinned?: boolean }>(tabs: readonly T[], action: PanelCloseAction, id?: string): T[] {
  if (action === 'all') return tabs.filter(tab => tab.pinned !== true);
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return [];
  if (action === 'close') return tabs.slice(index, index + 1);
  if (action === 'right') return tabs.slice(index + 1).filter(tab => tab.pinned !== true);
  return tabs.filter(tab => tab.id !== id && tab.pinned !== true);
}
