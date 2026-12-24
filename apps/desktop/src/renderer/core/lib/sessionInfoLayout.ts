import { STORAGE_KEYS, safeGetJson, safeRemove, safeSetJson } from './storage';

export const SESSION_INFO_CARD_PREFIX = 'card:';

export interface SessionInfoLayoutPreference {
  order: string[];
  hidden: string[];
}

export interface SessionInfoMenuItem {
  kind?: 'item' | 'separator';
  id: string;
  label?: string;
  icon?: string;
  disabled?: boolean;
}

export interface SessionInfoCardMenu {
  itemsFor: (cardKey: string) => SessionInfoMenuItem[];
  select: (cardKey: string, actionId: string) => void;
}

export interface SessionInfoSlot {
  key: string;
  top: number;
  height: number;
}

export interface SessionInfoMenuLabels {
  moveUp: string;
  moveDown: string;
  hide: string;
  hideContext: string;
  showAll: string;
  reset: string;
  formatShow: (name: string) => string;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && !out.includes(item)) out.push(item);
  }
  return out;
}

export function defaultSessionInfoOrder(cardItemKeys: readonly string[]): string[] {
  return ['folders', 'context', ...cardItemKeys, 'opened-tabs', 'available-tabs'];
}

export function parseSessionInfoLayout(value: unknown): SessionInfoLayoutPreference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { order: [], hidden: [] };
  const raw = value as { order?: unknown; hidden?: unknown };
  return {
    order: stringList(raw.order),
    hidden: stringList(raw.hidden).filter((key) => key !== 'context'),
  };
}

export function loadSessionInfoLayout(): SessionInfoLayoutPreference {
  return parseSessionInfoLayout(safeGetJson<unknown>(STORAGE_KEYS.sessionInfoLayout));
}

export function saveSessionInfoLayout(preference: SessionInfoLayoutPreference): void {
  safeSetJson(STORAGE_KEYS.sessionInfoLayout, {
    order: preference.order,
    hidden: preference.hidden,
  });
}

export function clearSessionInfoLayout(): void {
  safeRemove(STORAGE_KEYS.sessionInfoLayout);
}

export function mergeSessionInfoOrder(
  storedOrder: readonly string[],
  defaultOrder: readonly string[],
): string[] {
  const defaults = [...new Set(defaultOrder)];
  const defaultSet = new Set(defaults);
  const knownStored = [...new Set(storedOrder)].filter((key) => defaultSet.has(key));
  if (knownStored.length === 0) return defaults;

  const result = [...knownStored];
  const present = new Set(result);
  for (const key of defaults) {
    if (present.has(key)) continue;
    const defaultIndex = defaults.indexOf(key);
    let insertAt = 0;
    for (let i = defaultIndex - 1; i >= 0; i -= 1) {
      const anchorAt = result.indexOf(defaults[i]!);
      if (anchorAt !== -1) {
        insertAt = anchorAt + 1;
        break;
      }
    }
    result.splice(insertAt, 0, key);
    present.add(key);
  }
  return result;
}

export function applyVisibleOrder(
  ordered: readonly string[],
  visibleOrder: readonly string[],
): string[] {
  const visibleSet = new Set(visibleOrder);
  let cursor = 0;
  return ordered.map((key) => {
    if (!visibleSet.has(key)) return key;
    return visibleOrder[cursor++] ?? key;
  });
}

export function canMoveSessionInfoItem(
  visibleKeys: readonly string[],
  key: string,
  direction: 'up' | 'down',
): boolean {
  const index = visibleKeys.indexOf(key);
  if (index === -1) return false;
  return direction === 'up' ? index > 0 : index < visibleKeys.length - 1;
}

export function moveSessionInfoItem(
  ordered: readonly string[],
  visibleKeys: readonly string[],
  key: string,
  direction: 'up' | 'down',
): string[] {
  if (!canMoveSessionInfoItem(visibleKeys, key, direction)) return [...ordered];
  const nextVisible = [...visibleKeys];
  const index = nextVisible.indexOf(key);
  const target = direction === 'up' ? index - 1 : index + 1;
  const current = nextVisible[index]!;
  nextVisible[index] = nextVisible[target]!;
  nextVisible[target] = current;
  return applyVisibleOrder(ordered, nextVisible);
}

export function dropSessionInfoKey(
  visibleKeys: readonly string[],
  key: string,
  dropIndex: number,
): string[] {
  if (!visibleKeys.includes(key) || !Number.isFinite(dropIndex)) return [...visibleKeys];
  const remaining = visibleKeys.filter((item) => item !== key);
  const target = Math.max(0, Math.min(remaining.length, Math.trunc(dropIndex)));
  remaining.splice(target, 0, key);
  return remaining;
}

export function sessionInfoDropIndex(
  slots: readonly SessionInfoSlot[],
  draggedKey: string,
  clientY: number,
): number {
  let index = 0;
  for (const slot of slots) {
    if (slot.key === draggedKey) continue;
    if (clientY < slot.top + slot.height / 2) return index;
    index += 1;
  }
  return index;
}

export function sessionInfoIndicatorOrder(
  visibleOrders: readonly { key: string; order: number }[],
  draggedKey: string,
  dropIndex: number,
): number {
  const rest = visibleOrders.filter((item) => item.key !== draggedKey);
  if (rest.length === 0) return 0;
  const index = Math.max(0, Math.min(rest.length, Math.trunc(dropIndex)));
  if (index === 0) return rest[0]!.order - 5;
  if (index === rest.length) return rest[rest.length - 1]!.order + 5;
  return Math.floor((rest[index - 1]!.order + rest[index]!.order) / 2);
}

export function buildSessionInfoMenuItems(input: {
  targetKey: string;
  visibleKeys: readonly string[];
  hiddenItems: readonly { key: string; label: string }[];
  labels: SessionInfoMenuLabels;
}): SessionInfoMenuItem[] {
  const { targetKey, visibleKeys, hiddenItems, labels } = input;
  const items: SessionInfoMenuItem[] = [
    {
      kind: 'item',
      id: 'move-up',
      label: labels.moveUp,
      icon: 'arrow-up',
      disabled: !canMoveSessionInfoItem(visibleKeys, targetKey, 'up'),
    },
    {
      kind: 'item',
      id: 'move-down',
      label: labels.moveDown,
      icon: 'arrow-down',
      disabled: !canMoveSessionInfoItem(visibleKeys, targetKey, 'down'),
    },
    {
      kind: 'item',
      id: 'hide',
      label: targetKey === 'context' ? labels.hideContext : labels.hide,
      icon: 'eye-off',
    },
    { kind: 'separator', id: 'separator-restore' },
  ];
  for (const item of hiddenItems) {
    items.push({
      kind: 'item',
      id: `show:${item.key}`,
      label: labels.formatShow(item.label),
      icon: 'eye',
    });
  }
  if (hiddenItems.length > 0) {
    items.push({ kind: 'item', id: 'show-all', label: labels.showAll, icon: 'eye' });
  }
  items.push({ kind: 'item', id: 'reset', label: labels.reset, icon: 'refresh' });
  return items;
}
