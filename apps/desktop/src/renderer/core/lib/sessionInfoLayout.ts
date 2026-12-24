export interface SessionInfoLayoutValue {
  order: string[];
  hidden: string[];
}

const CARD_ITEM_PREFIX = 'card:';

export function sessionInfoCardItemKey(cardKey: string): string {
  return `${CARD_ITEM_PREFIX}${cardKey}`;
}

export function sessionInfoCardKeyFromItem(itemKey: string): string | undefined {
  return itemKey.startsWith(CARD_ITEM_PREFIX) && itemKey.length > CARD_ITEM_PREFIX.length
    ? itemKey.slice(CARD_ITEM_PREFIX.length)
    : undefined;
}

export function defaultSessionInfoOrder(cardKeys: readonly string[]): string[] {
  return [
    'folders',
    'context',
    ...cardKeys.map(sessionInfoCardItemKey),
    'opened-tabs',
    'available-tabs',
  ];
}

function uniqueStrings(value: unknown, allow: (item: string) => boolean = () => true): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && allow(item)) seen.add(item);
  }
  return [...seen];
}

export function normalizeSessionInfoLayout(raw: unknown): SessionInfoLayoutValue {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { order: [], hidden: [] };
  }
  const record = raw as Record<string, unknown>;
  return {
    order: uniqueStrings(record.order),
    hidden: uniqueStrings(record.hidden, (key) => key !== 'context'),
  };
}

export function mergeSessionInfoOrder(
  storedOrder: readonly string[],
  defaultOrder: readonly string[],
): string[] {
  const defaults = uniqueStrings(defaultOrder);
  const defaultSet = new Set(defaults);
  const merged = uniqueStrings(storedOrder).filter((key) => defaultSet.has(key));
  for (let index = 0; index < defaults.length; index += 1) {
    const key = defaults[index];
    if (key === undefined || merged.includes(key)) continue;
    const previous = index > 0 ? defaults[index - 1] : undefined;
    const anchorIndex = previous === undefined ? -1 : merged.indexOf(previous);
    merged.splice(anchorIndex + 1, 0, key);
  }
  return merged;
}

export function moveSessionInfoItem(
  order: readonly string[],
  key: string,
  direction: 'up' | 'down',
): string[] {
  const next = [...order];
  const index = next.indexOf(key);
  if (index < 0) return next;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= next.length) return next;
  const other = next[target];
  if (other === undefined) return next;
  next[target] = key;
  next[index] = other;
  return next;
}

export function canMoveSessionInfoItem(
  order: readonly string[],
  key: string,
  direction: 'up' | 'down',
): boolean {
  const index = order.indexOf(key);
  if (index < 0) return false;
  return direction === 'up' ? index > 0 : index < order.length - 1;
}

export function setSessionInfoItemHidden(
  hidden: readonly string[],
  key: string,
  hiddenNext: boolean,
): string[] {
  if (key === 'context') return hidden.filter((item) => item !== 'context');
  const without = hidden.filter((item) => item !== key);
  return hiddenNext ? [...without, key] : without;
}
