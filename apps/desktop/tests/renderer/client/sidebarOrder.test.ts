import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import { sortProjects, useSidebarOrderStore, type SortableProject } from '../../../src/renderer/client/stores/sidebarOrder';

const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
const LIST: SortableProject[] = [
  { id: 'a', name: 'Beta 10', createdAt: day(1), updatedAt: day(9), lastActivityAt: day(5) },
  { id: 'b', name: 'beta 2', createdAt: day(3), updatedAt: day(3), waiting: 1 },
  { id: 'c', name: 'Alpha', createdAt: day(2), updatedAt: day(8), unread: true },
  { id: 'd', name: '文献', createdAt: day(4), updatedAt: day(7) },
];
const ids = (list: readonly SortableProject[]): string => list.map((item) => item.id).join('');

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  return () => vi.unstubAllGlobals();
});
const fresh = () => useSidebarOrderStore(createPinia());

describe('sortProjects', () => {
  it('sorts by activity, need, name and creation', () => {
    expect(ids(sortProjects(LIST, 'recent'))).toBe('cdab');
    expect(ids(sortProjects(LIST, 'waiting'))).toBe('bcda');
    expect(ids(sortProjects(LIST, 'name', [], 'en'))).toBe('cbad');
    expect(ids(sortProjects(LIST, 'created'))).toBe('dbca');
    expect(ids(LIST)).toBe('abcd');
  });

  it('reads the waiting threads of a plain summary', () => {
    const list = [{ id: 'x', name: 'x' }, { id: 'y', name: 'y', threadCounts: { waitingOnYou: 2 } }];
    expect(ids(sortProjects(list, 'waiting'))).toBe('yx');
  });

  it('keeps the manual order, new ones on top and older unknown ones below', () => {
    expect(ids(sortProjects(LIST, 'manual', ['b', 'c']))).toBe('dbca');
    expect(ids(sortProjects(LIST, 'manual', ['gone', 'd', 'a', 'b', 'c']))).toBe('dabc');
    expect(ids(sortProjects(LIST, 'manual'))).toBe('cdab');
  });
});

describe('sidebar order', () => {
  it('starts with the last activity and remembers each list on its own', () => {
    const store = fresh();
    expect([store.projectOrder, store.sessionOrder, store.pageOrder, store.workspaceOrder]).toEqual(['recent', 'recent', 'recent', undefined]);
    store.setOrder('projects', 'name');
    store.setOrder('sessions', 'waiting');
    store.setPageOrder('created');
    store.setWorkspaceOrder('name');
    const next = fresh();
    expect([next.projectOrder, next.sessionOrder, next.pageOrder, next.workspaceOrder]).toEqual(['name', 'waiting', 'created', 'name']);
  });

  it('remembers that the Tower Projects are folded', () => {
    fresh().setProjectsCollapsed(true);
    expect(fresh().projectsCollapsed).toBe(true);
  });

  it('turns manual on after a drag, starting from what was shown', () => {
    const store = fresh();
    store.move('projects', ['a', 'b', 'c'], 'c', 'a', 'before');
    expect(store.projectOrder).toBe('manual');
    expect(store.projectIds).toEqual(['c', 'a', 'b']);
    expect(store.sessionOrder).toBe('recent');
    store.move('sessions', ['x', 'y'], 'x', 'y', 'after');
    expect(fresh().sessionIds).toEqual(['y', 'x']);
  });

  it('keeps the place of rows that were not shown, and ignores a drop on itself', () => {
    const store = fresh();
    store.setOrder('sessions', 'manual', ['a', 'b', 'c']);
    store.move('sessions', ['a', 'b'], 'b', 'a', 'before');
    expect(store.sessionIds).toEqual(['b', 'a', 'c']);
    store.setOrder('sessions', 'recent');
    store.move('sessions', ['a', 'b'], 'a', 'a', 'before');
    expect(store.sessionOrder).toBe('recent');
  });

  it('keeps the hint about projects away once it is dismissed', () => {
    const store = fresh();
    expect(store.projectsHintDismissed).toBe(false);
    store.dismissProjectsHint();
    expect(fresh().projectsHintDismissed).toBe(true);
  });

  it('survives unknown values', () => {
    storage.set('kimi-web.sidebar-order', JSON.stringify({ projects: 'size', page: 'manual', projectIds: ['a', 1] }));
    const store = fresh();
    expect([store.projectOrder, store.pageOrder]).toEqual(['recent', 'recent']);
    expect(store.projectIds).toEqual(['a']);
  });
});
