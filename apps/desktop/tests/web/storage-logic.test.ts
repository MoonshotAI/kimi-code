import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loadCollapsedWorkspaces,
  loadPinnedSessionDisplayMode,
  loadPinnedSessions,
  loadSessionsSectionCollapsed,
  loadUnread,
  loadWorkspaceOrder,
  loadWorkspaceRecencyFloor,
  loadWorkspaceSort,
  saveCollapsedWorkspaces,
  savePinnedSessionDisplayMode,
  savePinnedSessions,
  saveSessionsSectionCollapsed,
  saveUnread,
  saveWorkspaceOrder,
  saveWorkspaceRecencyFloor,
  saveWorkspaceSort,
  STORAGE_KEYS,
  NEW_SESSION_SCOPE,
  attachmentDraftStorageKey,
  composerSessionScope,
  draftAttachmentsStorageKey,
  draftStorageKey,
  safeGetJson,
  safeGetString,
  safeRemove,
  safeSetJson,
  safeSetString,
} from '../../src/renderer/core/lib';

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys()).at(index) ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
}

function installStorage(storage: Storage): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
  });
}

let backing: Storage;

beforeEach(() => {
  backing = createMemoryStorage();
  installStorage(backing);
});

afterEach(() => {
  installStorage(createMemoryStorage());
});

describe('safeGetString / safeSetString', () => {
  it('round-trips a value', () => {
    safeSetString('k', 'hello');
    expect(safeGetString('k')).toBe('hello');
  });

  it('returns null for a missing key', () => {
    expect(safeGetString('missing')).toBeNull();
  });

  it('overwrites an existing value', () => {
    safeSetString('k', 'a');
    safeSetString('k', 'b');
    expect(safeGetString('k')).toBe('b');
  });
});

describe('safeRemove', () => {
  it('removes an existing key', () => {
    safeSetString('k', 'v');
    safeRemove('k');
    expect(safeGetString('k')).toBeNull();
  });

  it('is a no-op for a missing key', () => {
    expect(() => safeRemove('missing')).not.toThrow();
  });
});

describe('safeGetJson / safeSetJson', () => {
  it('round-trips a JSON value', () => {
    safeSetJson('k', { a: 1, b: [2, 3] });
    expect(safeGetJson('k')).toEqual({ a: 1, b: [2, 3] });
  });

  it('returns null for a missing key', () => {
    expect(safeGetJson('missing')).toBeNull();
  });

  it('returns null when the stored value is not valid JSON', () => {
    safeSetString('k', '{not json');
    expect(safeGetJson('k')).toBeNull();
  });
});

describe('error swallowing', () => {
  it('safeGetString returns null when storage throws', () => {
    const throwing = createMemoryStorage();
    throwing.getItem = () => {
      throw new Error('denied');
    };
    installStorage(throwing);
    expect(safeGetString('k')).toBeNull();
  });

  it('safeSetString does not throw when storage throws', () => {
    const throwing = createMemoryStorage();
    throwing.setItem = () => {
      throw new Error('quota');
    };
    installStorage(throwing);
    expect(() => safeSetString('k', 'v')).not.toThrow();
  });
});

describe('draftStorageKey', () => {
  it('normalizes both public and raw no-session values to the live composer scope', () => {
    expect(composerSessionScope('abc')).toBe('abc');
    expect(composerSessionScope('')).toBe(NEW_SESSION_SCOPE);
    expect(composerSessionScope(undefined)).toBe(NEW_SESSION_SCOPE);
  });

  it('uses the session id when present', () => {
    expect(draftStorageKey('abc')).toBe('kimi-web.draft.abc');
  });

  it('falls back to __new__ when sid is empty/undefined', () => {
    expect(draftStorageKey(undefined)).toBe('kimi-web.draft.__new__');
    expect(draftStorageKey('')).toBe('kimi-web.draft.__new__');
  });

  it('scopes every no-session draft key family to the shared NEW_SESSION_SCOPE token', () => {
    expect(draftStorageKey(undefined)).toBe(`kimi-web.draft.${NEW_SESSION_SCOPE}`);
    expect(attachmentDraftStorageKey(undefined)).toBe(`kimi-web.attachment-draft.${NEW_SESSION_SCOPE}`);
    expect(draftAttachmentsStorageKey(undefined)).toBe(`kimi-web.draft-atts.${NEW_SESSION_SCOPE}`);
  });
});

describe('STORAGE_KEYS', () => {
  it('keeps the legacy key strings unchanged', () => {
    expect(STORAGE_KEYS.theme).toBe('kimi-web.theme');
    expect(STORAGE_KEYS.activeWorkspace).toBe('kimi-active-workspace');
    expect(STORAGE_KEYS.notifyEnabled).toBe('kimi-web.notify-enabled');
    expect(STORAGE_KEYS.notifySound).toBe('kimi-web.notify-sound');
    expect(STORAGE_KEYS.locale).toBe('kimi-locale');
  });
});

describe('loadUnread / saveUnread', () => {
  it('returns an empty map when the key is missing', () => {
    expect(loadUnread()).toEqual({});
  });

  it('keeps only true entries', () => {
    safeSetString(STORAGE_KEYS.unread, JSON.stringify({ B: true, C: false, D: 'yes' }));
    expect(loadUnread()).toEqual({ B: true });
  });

  it('drops false entries, clearing the unread dot', () => {
    saveUnread({ B: true, C: true });
    saveUnread({ B: false });
    expect(loadUnread()).toEqual({ C: true });
  });

  it('merges with the latest stored value so a clear from another tab is not overwritten', () => {
    saveUnread({ B: true });
    expect(loadUnread()).toEqual({ B: true });

    safeSetString(STORAGE_KEYS.unread, JSON.stringify({ C: true }));

    saveUnread({ D: true });

    expect(loadUnread()).toEqual({ C: true, D: true });
  });
});

describe('loadCollapsedWorkspaces / saveCollapsedWorkspaces', () => {
  it('returns an empty array when the key is missing', () => {
    expect(loadCollapsedWorkspaces()).toEqual([]);
  });

  it('round-trips the collapsed ids', () => {
    saveCollapsedWorkspaces(['ws-1', 'ws-2']);
    expect(loadCollapsedWorkspaces()).toEqual(['ws-1', 'ws-2']);
  });

  it('accepts any iterable of ids', () => {
    saveCollapsedWorkspaces(new Set(['ws-1', 'ws-3']));
    expect(loadCollapsedWorkspaces()).toEqual(['ws-1', 'ws-3']);
  });

  it('drops non-string entries and returns [] for malformed values', () => {
    safeSetString(STORAGE_KEYS.collapsedWorkspaces, JSON.stringify(['ws-1', 2, null, 'ws-2']));
    expect(loadCollapsedWorkspaces()).toEqual(['ws-1', 'ws-2']);

    safeSetString(STORAGE_KEYS.collapsedWorkspaces, JSON.stringify({ ws: true }));
    expect(loadCollapsedWorkspaces()).toEqual([]);
  });
});

describe('loadWorkspaceOrder / saveWorkspaceOrder', () => {
  it('returns an empty array when the key is missing', () => {
    expect(loadWorkspaceOrder()).toEqual([]);
  });

  it('round-trips the ordered ids', () => {
    saveWorkspaceOrder(['ws-2', 'ws-1']);
    expect(loadWorkspaceOrder()).toEqual(['ws-2', 'ws-1']);
  });

  it('accepts any iterable of ids', () => {
    saveWorkspaceOrder(new Set(['ws-3', 'ws-1']));
    expect(loadWorkspaceOrder()).toEqual(['ws-3', 'ws-1']);
  });

  it('drops non-string entries and returns [] for malformed values', () => {
    safeSetString(STORAGE_KEYS.workspaceOrder, JSON.stringify(['ws-1', 2, null]));
    expect(loadWorkspaceOrder()).toEqual(['ws-1']);

    safeSetString(STORAGE_KEYS.workspaceOrder, JSON.stringify({ ws: true }));
    expect(loadWorkspaceOrder()).toEqual([]);
  });
});

describe('loadPinnedSessions / savePinnedSessions', () => {
  it('returns an empty array when the key is missing', () => {
    expect(loadPinnedSessions()).toEqual([]);
  });

  it('round-trips the manually ordered session ids', () => {
    savePinnedSessions(['s-2', 's-1']);
    expect(loadPinnedSessions()).toEqual(['s-2', 's-1']);
  });

  it('accepts any iterable of ids', () => {
    savePinnedSessions(new Set(['s-3', 's-1']));
    expect(loadPinnedSessions()).toEqual(['s-3', 's-1']);
  });

  it('drops non-string entries and returns [] for malformed values', () => {
    safeSetString(STORAGE_KEYS.pinnedSessions, JSON.stringify(['s-1', 2, null]));
    expect(loadPinnedSessions()).toEqual(['s-1']);

    safeSetString(STORAGE_KEYS.pinnedSessions, JSON.stringify({ s: true }));
    expect(loadPinnedSessions()).toEqual([]);

    safeSetString(STORAGE_KEYS.pinnedSessions, '{not json');
    expect(loadPinnedSessions()).toEqual([]);
  });
});

describe('loadPinnedSessionDisplayMode / savePinnedSessionDisplayMode', () => {
  it("defaults to 'compact' when the key is missing", () => {
    expect(loadPinnedSessionDisplayMode()).toBe('compact');
  });

  it("round-trips 'workspace' and 'compact'", () => {
    savePinnedSessionDisplayMode('workspace');
    expect(loadPinnedSessionDisplayMode()).toBe('workspace');

    savePinnedSessionDisplayMode('compact');
    expect(loadPinnedSessionDisplayMode()).toBe('compact');
  });

  it("falls back to 'compact' for an unknown stored value", () => {
    safeSetString(STORAGE_KEYS.pinnedSessionDisplayMode, 'detailed');
    expect(loadPinnedSessionDisplayMode()).toBe('compact');
  });
});

describe('loadSessionsSectionCollapsed / saveSessionsSectionCollapsed', () => {
  it('defaults to false when unset or invalid', () => {
    expect(loadSessionsSectionCollapsed()).toBe(false);
    safeSetString(STORAGE_KEYS.sessionsSectionCollapsed, 'invalid');
    expect(loadSessionsSectionCollapsed()).toBe(false);
  });

  it('round-trips boolean collapsed state', () => {
    saveSessionsSectionCollapsed(true);
    expect(loadSessionsSectionCollapsed()).toBe(true);
    saveSessionsSectionCollapsed(false);
    expect(loadSessionsSectionCollapsed()).toBe(false);
  });
});

describe('loadWorkspaceSort / saveWorkspaceSort', () => {
  it("defaults to 'manual' when the key is missing", () => {
    expect(loadWorkspaceSort()).toBe('manual');
  });

  it("round-trips 'recent'", () => {
    saveWorkspaceSort('recent');
    expect(loadWorkspaceSort()).toBe('recent');
  });

  it("falls back to 'manual' for an unknown stored value", () => {
    safeSetString(STORAGE_KEYS.workspaceSort, 'alphabetical');
    expect(loadWorkspaceSort()).toBe('manual');
  });
});

describe('loadWorkspaceRecencyFloor / saveWorkspaceRecencyFloor', () => {
  it('returns an empty table when the key is missing', () => {
    expect(loadWorkspaceRecencyFloor()).toEqual({});
  });

  it('round-trips the per-workspace floor and reads legacy numeric entries as anchor-less values', () => {
    const floor = { 'ws-1': { at: 100, sessionId: 's1' }, 'ws-2': { at: 200 } };
    saveWorkspaceRecencyFloor(floor);
    expect(loadWorkspaceRecencyFloor()).toEqual(floor);

    safeSetString(STORAGE_KEYS.workspaceRecencyFloor, JSON.stringify({ 'ws-legacy': 300 }));
    expect(loadWorkspaceRecencyFloor()).toEqual({ 'ws-legacy': { at: 300 } });
  });

  it('drops malformed floor entries and returns {} for unparseable values', () => {
    safeSetString(
      STORAGE_KEYS.workspaceRecencyFloor,
      JSON.stringify({ 'ws-1': { at: 100, sessionId: 's1' }, 'ws-2': 100, bad: 'x', worse: { at: 'x' } }),
    );
    expect(loadWorkspaceRecencyFloor()).toEqual({
      'ws-1': { at: 100, sessionId: 's1' },
      'ws-2': { at: 100 },
    });

    safeSetString(STORAGE_KEYS.workspaceRecencyFloor, '{not json');
    expect(loadWorkspaceRecencyFloor()).toEqual({});
  });
});
