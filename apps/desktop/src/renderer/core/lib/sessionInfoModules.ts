import { STORAGE_KEYS, safeGetJson, safeRemove, safeSetJson } from './storage';

export const SESSION_INFO_BUILTIN_KEYS = ['folders', 'context', 'opened-tabs', 'available-tabs'] as const;

export type SessionInfoBuiltinKey = (typeof SESSION_INFO_BUILTIN_KEYS)[number];

export interface SessionInfoModuleLayout {
  readonly order: readonly string[];
  readonly hidden: readonly string[];
}

export function sessionInfoCardModuleKey(cardKey: string): string {
  return `card:${cardKey}`;
}

export function defaultSessionInfoModuleOrder(cardKeys: readonly string[]): string[] {
  return [
    'folders',
    'context',
    ...cardKeys.map(sessionInfoCardModuleKey),
    'opened-tabs',
    'available-tabs',
  ];
}

function normalizeKeyList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string'))];
}

export function normalizeSessionInfoModuleLayout(value: unknown): SessionInfoModuleLayout {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { order: [], hidden: [] };
  }
  const record = value as Record<string, unknown>;
  return {
    order: normalizeKeyList(record.order),
    hidden: normalizeKeyList(record.hidden).filter(key => key !== 'context'),
  };
}

export function mergeSessionInfoModuleOrder(
  storedOrder: readonly string[],
  defaultOrder: readonly string[],
): string[] {
  const defaults = [...new Set(defaultOrder)];
  const defaultSet = new Set(defaults);
  const placed = new Set<string>();
  const result: string[] = [];
  for (const key of storedOrder) {
    if (defaultSet.has(key) && !placed.has(key)) {
      placed.add(key);
      result.push(key);
    }
  }
  for (const [index, key] of defaults.entries()) {
    if (placed.has(key)) continue;
    let insertAt = -1;
    for (let prevIndex = index - 1; prevIndex >= 0; prevIndex -= 1) {
      const prevKey = defaults[prevIndex];
      if (prevKey !== undefined && placed.has(prevKey)) {
        insertAt = result.indexOf(prevKey) + 1;
        break;
      }
    }
    if (insertAt < 0) {
      for (let nextIndex = index + 1; nextIndex < defaults.length; nextIndex += 1) {
        const nextKey = defaults[nextIndex];
        if (nextKey !== undefined && placed.has(nextKey)) {
          insertAt = result.indexOf(nextKey);
          break;
        }
      }
    }
    result.splice(insertAt < 0 ? result.length : insertAt, 0, key);
    placed.add(key);
  }
  return result;
}

export function moveSessionInfoModuleKey(
  order: readonly string[],
  key: string,
  direction: 'up' | 'down',
): string[] {
  const next = [...order];
  const index = next.indexOf(key);
  if (index < 0) return next;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= next.length) return next;
  const current = next[index];
  const other = next[target];
  if (current === undefined || other === undefined) return next;
  next[index] = other;
  next[target] = current;
  return next;
}

export function isSessionInfoModuleHidden(layout: SessionInfoModuleLayout, key: string): boolean {
  return key !== 'context' && layout.hidden.includes(key);
}

export function loadSessionInfoModuleLayout(): SessionInfoModuleLayout {
  return normalizeSessionInfoModuleLayout(safeGetJson<unknown>(STORAGE_KEYS.sessionInfoLayout));
}

export function saveSessionInfoModuleLayout(layout: SessionInfoModuleLayout): void {
  safeSetJson(STORAGE_KEYS.sessionInfoLayout, normalizeSessionInfoModuleLayout(layout));
}

export function clearSessionInfoModuleLayout(): void {
  safeRemove(STORAGE_KEYS.sessionInfoLayout);
}
