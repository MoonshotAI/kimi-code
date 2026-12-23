import {
  applyUiPreferenceOp,
  isPlainPreferenceObject,
  sameUiPreferenceValue,
  UI_PREFERENCE_DEFINITIONS,
  uiPreferenceDefinition,
  type UiPreferenceKey,
  type UiPreferenceOperation,
} from '@moonshot-ai/kimi-code-product/ui-preferences';

import { safeGetString, safeRemove, safeSetJson, safeSetString } from './safeStorage';

export type UiPreferencesMode = 'local' | 'server';

export type UiPreferencesEventOutcome = 'applied' | 'ignored' | 'behind';

export interface UiPreferencesSnapshot {
  readonly revision: number;
  readonly values: Readonly<Record<string, unknown>>;
}

export interface UiPreferencesWriteResult {
  readonly revision: number;
  readonly changed: Readonly<Record<string, unknown>>;
}

type ChangeListener = (keys: readonly string[]) => void;

const CACHE_PREFIX = 'kimi-web.ui-preferences:';
const IMPORTED_PREFIX = 'kimi-web.ui-preferences-imported:';
const OUTBOX_PREFIX = 'kimi-web.ui-preferences-outbox:';
const MAX_DIFF_OPS = 50;

export const MAX_UI_PREFERENCE_OPS_PER_BATCH = 200;

export const UI_PREFERENCES_IMPORT_VERSION = 2;

function readJson(key: string): unknown {
  const raw = safeGetString(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function readCache(key: string): Record<string, unknown> | undefined {
  const parsed = readJson(key);
  return isPlainPreferenceObject(parsed) && isPlainPreferenceObject(parsed['values']) ? parsed['values'] : undefined;
}

function isOperation(value: unknown): value is UiPreferenceOperation {
  return isPlainPreferenceObject(value) && typeof value['op'] === 'string' && typeof value['key'] === 'string';
}

function readOutbox(key: string): UiPreferenceOperation[] {
  const parsed = readJson(key);
  return Array.isArray(parsed) ? parsed.filter(isOperation) : [];
}

function applyLocally(values: Record<string, unknown>, ops: readonly UiPreferenceOperation[]): void {
  for (const op of ops) {
    const result = applyUiPreferenceOp(values[op.key], op);
    if (!result.ok) continue;
    if (result.value === undefined) delete values[op.key];
    else values[op.key] = result.value;
  }
}

function setDiffOps(key: string, previous: readonly unknown[], next: readonly unknown[]): UiPreferenceOperation[] {
  const prevEncoded = new Set(previous.map((item) => JSON.stringify(item)));
  const nextEncoded = new Set(next.map((item) => JSON.stringify(item)));
  const ops: UiPreferenceOperation[] = [];
  for (const item of previous) {
    if (!nextEncoded.has(JSON.stringify(item))) ops.push({ op: 'remove', key, value: item });
  }
  for (const item of next) {
    if (!prevEncoded.has(JSON.stringify(item))) ops.push({ op: 'add', key, value: item });
  }
  return ops;
}

function mapDiffOps(
  key: string,
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
): UiPreferenceOperation[] {
  const ops: UiPreferenceOperation[] = [];
  for (const field of Object.keys(previous)) {
    if (!Object.hasOwn(next, field)) ops.push({ op: 'unset_field', key, field });
  }
  for (const [field, value] of Object.entries(next)) {
    if (!sameUiPreferenceValue(previous[field], value)) ops.push({ op: 'set_field', key, field, value });
  }
  return ops;
}

export function uiPreferenceWriteOps(key: string, previous: unknown, next: unknown): UiPreferenceOperation[] {
  if (sameUiPreferenceValue(previous, next)) return [];
  if (next === undefined) return [{ op: 'unset', key }];
  const merge = uiPreferenceDefinition(key).merge;
  const base = previous ?? (merge === 'set' ? [] : merge === 'map' ? {} : undefined);
  const diff =
    merge === 'set' && Array.isArray(base) && Array.isArray(next)
      ? setDiffOps(key, base, next)
      : merge === 'map' && isPlainPreferenceObject(base) && isPlainPreferenceObject(next)
        ? mapDiffOps(key, base, next)
        : undefined;
  if (diff === undefined || diff.length > MAX_DIFF_OPS) return [{ op: 'set', key, value: next }];
  if (merge !== 'set') return diff;
  const applied: Record<string, unknown> = { [key]: base };
  applyLocally(applied, diff);
  return sameUiPreferenceValue(applied[key], next) ? diff : [{ op: 'set', key, value: next }];
}

interface KeyCompactIndex {
  fullSlot?: number;
  readonly items: Map<string, number>;
  readonly fields: Map<string, number>;
}

export function compactUiPreferenceOps(ops: readonly UiPreferenceOperation[]): UiPreferenceOperation[] {
  const slots: (UiPreferenceOperation | undefined)[] = [];
  const byKey = new Map<string, KeyCompactIndex>();
  const entryFor = (key: string): KeyCompactIndex => {
    let entry = byKey.get(key);
    if (entry === undefined) {
      entry = { items: new Map(), fields: new Map() };
      byKey.set(key, entry);
    }
    return entry;
  };
  for (const op of ops) {
    const entry = entryFor(op.key);
    if (op.op === 'set' || op.op === 'unset') {
      if (entry.fullSlot !== undefined) slots[entry.fullSlot] = undefined;
      for (const slot of entry.items.values()) slots[slot] = undefined;
      for (const slot of entry.fields.values()) slots[slot] = undefined;
      entry.items.clear();
      entry.fields.clear();
      entry.fullSlot = slots.length;
      slots.push(op);
      continue;
    }
    if (entry.fullSlot !== undefined) {
      const base = slots[entry.fullSlot]!;
      const folded = applyUiPreferenceOp(base.op === 'set' ? base.value : undefined, op);
      if (folded.ok) {
        slots[entry.fullSlot] =
          folded.value === undefined
            ? { op: 'unset', key: op.key }
            : { op: 'set', key: op.key, value: folded.value };
      }
      continue;
    }
    if (op.op === 'add' || op.op === 'remove') {
      const encoded = JSON.stringify(op.value);
      const existingSlot = entry.items.get(encoded);
      if (existingSlot !== undefined) {
        if (slots[existingSlot]!.op === op.op) continue;
        slots[existingSlot] = undefined;
      }
      entry.items.set(encoded, slots.length);
      slots.push(op);
      continue;
    }
    const existingFieldSlot = entry.fields.get(op.field);
    if (existingFieldSlot !== undefined) slots[existingFieldSlot] = undefined;
    entry.fields.set(op.field, slots.length);
    slots.push(op);
  }
  return slots.filter((op): op is UiPreferenceOperation => op !== undefined);
}

export class UiPreferencesState {
  private currentMode: UiPreferencesMode = 'local';
  private localOnly = false;
  private serverKey: string | undefined;
  private values: Record<string, unknown> = {};
  private revision: number | undefined;
  private queued: UiPreferenceOperation[] = [];
  private inflightOps: UiPreferenceOperation[] = [];
  private readonly inflight = new Map<string, number>();
  private readonly skippedWhilePending = new Map<string, number>();
  private readonly changeListeners = new Set<ChangeListener>();
  private readonly queueListeners = new Set<() => void>();

  get mode(): UiPreferencesMode {
    return this.currentMode;
  }

  get knownRevision(): number | undefined {
    return this.revision;
  }

  get bound(): boolean {
    return this.serverKey !== undefined;
  }

  bind(serverKey: string): void {
    this.serverKey = serverKey;
    this.localOnly = false;
    this.revision = undefined;
    this.inflight.clear();
    this.inflightOps = [];
    this.skippedWhilePending.clear();
    const cached = readCache(CACHE_PREFIX + serverKey);
    this.currentMode = cached === undefined ? 'local' : 'server';
    this.queued = cached === undefined ? [] : compactUiPreferenceOps(readOutbox(OUTBOX_PREFIX + serverKey));
    this.replace(cached ?? {}, true);
  }

  get importedVersion(): number {
    if (this.serverKey === undefined) return 0;
    const raw = safeGetString(IMPORTED_PREFIX + this.serverKey);
    if (raw === null) return 0;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
  }

  markImported(): void {
    if (this.serverKey !== undefined) safeSetString(IMPORTED_PREFIX + this.serverKey, String(UI_PREFERENCES_IMPORT_VERSION));
  }

  value(key: string): unknown {
    return this.values[key];
  }

  write(key: string, next: unknown): boolean {
    if (!this.bound || this.localOnly) return false;
    const ops = uiPreferenceWriteOps(key, this.values[key], next);
    if (ops.length === 0) return true;
    this.queued = compactUiPreferenceOps([...this.queued, ...ops]);
    this.saveOutbox();
    const values = { ...this.values };
    applyLocally(values, ops);
    this.replace(values);
    for (const listener of this.queueListeners) listener();
    return true;
  }

  hasQueued(): boolean {
    return this.queued.length > 0;
  }

  takeQueued(maxOps = MAX_UI_PREFERENCE_OPS_PER_BATCH): UiPreferenceOperation[] {
    const limit = Math.max(1, Math.trunc(maxOps));
    const ops = this.queued.slice(0, limit);
    this.queued = this.queued.slice(limit);
    this.inflightOps.push(...ops);
    for (const op of ops) this.inflight.set(op.key, (this.inflight.get(op.key) ?? 0) + 1);
    return ops;
  }

  settle(ops: readonly UiPreferenceOperation[], result: UiPreferencesWriteResult | undefined): boolean {
    this.release(ops);
    const settled = new Set(ops);
    this.inflightOps = this.inflightOps.filter((op) => !settled.has(op));
    this.saveOutbox();
    if (result === undefined) return false;
    const values = { ...this.values };
    for (const [key, value] of Object.entries(result.changed)) {
      if (this.isPending(key)) continue;
      if ((this.skippedWhilePending.get(key) ?? -1) > result.revision) continue;
      this.skippedWhilePending.delete(key);
      if (value === null) delete values[key];
      else values[key] = value;
    }
    this.replace(values);
    const stale = [...this.skippedWhilePending.keys()].filter((key) => !this.isPending(key));
    for (const key of stale) this.skippedWhilePending.delete(key);
    return stale.length > 0;
  }

  requeue(ops: readonly UiPreferenceOperation[]): void {
    this.release(ops);
    const requeued = new Set(ops);
    this.inflightOps = this.inflightOps.filter((op) => !requeued.has(op));
    this.queued = compactUiPreferenceOps([...ops, ...this.queued]);
    this.saveOutbox();
  }

  applySnapshot(snapshot: UiPreferencesSnapshot): void {
    this.currentMode = 'server';
    this.revision = snapshot.revision;
    this.skippedWhilePending.clear();
    const values = { ...snapshot.values };
    applyLocally(values, [...this.inflightOps, ...this.queued]);
    this.replace(values, true);
  }

  applyEvent(revision: number, changed: Readonly<Record<string, unknown>>): UiPreferencesEventOutcome {
    if (this.currentMode !== 'server' || this.revision === undefined || revision === this.revision) return 'ignored';
    if (revision < this.revision) return 'behind';
    this.revision = revision;
    const values = { ...this.values };
    for (const [key, value] of Object.entries(changed)) {
      if (this.isPending(key)) {
        this.skippedWhilePending.set(key, Math.max(this.skippedWhilePending.get(key) ?? -1, revision));
        continue;
      }
      if (value === null) delete values[key];
      else values[key] = value;
    }
    this.replace(values);
    return 'applied';
  }

  fallBackToLocal(): void {
    if (this.serverKey !== undefined) safeRemove(CACHE_PREFIX + this.serverKey);
    const keys = [...new Set([...Object.keys(this.values), ...Object.keys(UI_PREFERENCE_DEFINITIONS)])];
    this.currentMode = 'local';
    this.localOnly = true;
    this.revision = undefined;
    this.queued = [];
    this.inflightOps = [];
    this.saveOutbox();
    this.inflight.clear();
    this.values = {};
    this.notify(keys);
  }

  onChange(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onQueued(listener: () => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  private saveOutbox(): void {
    if (this.serverKey === undefined) return;
    const unconfirmed = [...this.inflightOps, ...this.queued];
    if (unconfirmed.length === 0) safeRemove(OUTBOX_PREFIX + this.serverKey);
    else safeSetJson(OUTBOX_PREFIX + this.serverKey, unconfirmed);
  }

  private isPending(key: string): boolean {
    return (this.inflight.get(key) ?? 0) > 0 || this.queued.some((op) => op.key === key);
  }

  private release(ops: readonly UiPreferenceOperation[]): void {
    for (const op of ops) {
      const count = (this.inflight.get(op.key) ?? 0) - 1;
      if (count > 0) this.inflight.set(op.key, count);
      else this.inflight.delete(op.key);
    }
  }

  private replace(values: Record<string, unknown>, notifyAll = false): void {
    const keys = new Set([...Object.keys(this.values), ...Object.keys(values)]);
    const changed = notifyAll
      ? [...new Set([...keys, ...Object.keys(UI_PREFERENCE_DEFINITIONS)])]
      : [...keys].filter((key) => !sameUiPreferenceValue(this.values[key], values[key]));
    this.values = values;
    if (this.currentMode === 'server' && this.serverKey !== undefined) {
      safeSetJson(CACHE_PREFIX + this.serverKey, { values });
    }
    this.notify(changed);
  }

  private notify(keys: readonly string[]): void {
    if (keys.length === 0) return;
    for (const listener of this.changeListeners) listener(keys);
  }
}

export const uiPreferences = new UiPreferencesState();

export { UI_PREFERENCE_KEYS, type UiPreferenceKey } from '@moonshot-ai/kimi-code-product/ui-preferences';

export function followUiPreferences(keys: readonly UiPreferenceKey[], reload: () => void): () => void {
  const watched = new Set<string>(keys);
  return uiPreferences.onChange((changed) => {
    if (changed.some((key) => watched.has(key))) reload();
  });
}
