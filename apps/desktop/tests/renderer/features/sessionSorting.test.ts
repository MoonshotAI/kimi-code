// @vitest-environment jsdom
import { createApp, h, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, WorkspaceGroup } from '../../../src/renderer/core/client/types';
import { sessionViewsStore, sessionsStore, sidebarOrderStore, workspacesStore } from '../../../src/renderer/client/stores';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { startSessionRowDrag, useRowReorder } from '../../../src/renderer/features/composables/useSessionDrag';
import { useSessionSorting } from '../../../src/renderer/features/sidebar/useSessionSorting';

const day = (n: number): string => `2026-12-0${n}T00:00:00.000Z`;
const session = (id: string, title: string, updated: number, over: Partial<Session> = {}): Session =>
  ({ id, title, time: '', busy: false, updatedAt: day(updated), ...over });
const SESSIONS = [session('a', 'Beta', 5), session('b', 'alpha', 4, { pendingInteraction: 'question' }), session('c', 'Gamma', 3)];
const pending = ref<Record<string, { approvals: number; questions: number }>>({});
let sorting: ReturnType<typeof useSessionSorting>;
let unmount: () => void;

beforeEach(() => {
  localStorage.clear();
  sidebarOrderStore().reloadOrder();
  sessionsStore().sessions = [['a', 1], ['b', 2], ['c', 3]].map(([id, n]) => ({ id, createdAt: day(n as number) })) as never;
  const app = createApp({ setup() { sorting = useSessionSorting(pending); return () => h('div'); } });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(document.createElement('div'));
  unmount = () => app.unmount();
});
afterEach(() => {
  unmount();
  pending.value = {};
  sessionViewsStore().clearUnread('c');
  sessionsStore().sessions = [];
});

const ids = (): string => sorting.sortSessions(SESSIONS).map((item) => item.id).join('');

describe('sorting sessions', () => {
  it('keeps today’s order until another one is chosen', () => {
    expect(sorting.sortSessions(SESSIONS)).toBe(SESSIONS);
    expect(sorting.groupOrder.value).toBe(workspacesStore().workspaceSortMode);
  });

  it('sorts by need, name and creation, and by hand', () => {
    const order = sidebarOrderStore();
    order.setOrder('sessions', 'name');
    expect(ids()).toBe('bac');
    order.setOrder('sessions', 'created');
    expect(ids()).toBe('cba');
    sessionViewsStore().markUnread('c');
    order.setOrder('sessions', 'waiting');
    expect(ids()).toBe('bca');
    pending.value = { a: { approvals: 1, questions: 0 } };
    expect(ids()).toBe('abc');
    order.move('sessions', ['a', 'b', 'c'], 'c', 'a', 'before');
    expect(order.sessionOrder).toBe('manual');
    expect(ids()).toBe('cab');
  });

  it('sorts folders by what is in them, and leaves the plain orders to the folder list', () => {
    const group = (id: string, name: string, sessions: Session[]): WorkspaceGroup => ({ workspace: { id, name }, sessions }) as never;
    const groups = [group('x', 'Zoo', [SESSIONS[0]!]), group('y', 'Atlas', [SESSIONS[2]!]), group('z', 'Mail', [SESSIONS[1]!])];
    const sorted = (): string => sorting.sortGroups(groups).map((item) => item.workspace.id).join('');
    expect(sorting.sortGroups(groups)).toBe(groups);
    sidebarOrderStore().setWorkspaceOrder('name');
    expect([sorted(), sorting.groupOrder.value]).toEqual(['yzx', 'name']);
    sidebarOrderStore().setWorkspaceOrder('waiting');
    expect(sorted()).toBe('zxy');
    sidebarOrderStore().setWorkspaceOrder('created');
    expect(sorted()).toBe('yzx');
  });
});

it('reorders a list by dragging, with rows of the same list only', () => {
  const list = document.createElement('div');
  list.innerHTML = '<p data-session-id="a"><i></i></p><p data-session-id="b"></p><p data-session-id="pinned"></p>';
  const onMove = vi.fn();
  const { over, onDragOver, onDrop } = useRowReorder({ list: 'sessions', getOrder: () => ['a', 'b'], onMove });
  list.addEventListener('dragover', onDragOver as never);
  list.addEventListener('drop', onDrop as never);
  const send = (type: string, target: Element, clientY: number): Event => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientY, dataTransfer: { dropEffect: '' } });
    target.dispatchEvent(event);
    return event;
  };
  expect(send('dragover', list.querySelector('i')!, 1).defaultPrevented).toBe(false);
  startSessionRowDrag('b', { dataTransfer: { setData: () => {} } } as unknown as DragEvent);
  expect(send('dragover', list.querySelector('[data-session-id=pinned]')!, 1).defaultPrevented).toBe(false);
  send('dragover', list.querySelector('i')!, 1);
  expect(over.value).toEqual({ id: 'a', position: 'after' });
  send('drop', list.querySelector('i')!, -1);
  expect(onMove.mock.calls).toEqual([['b', 'a', 'before']]);
  expect(over.value).toBeNull();
  send('drop', list.querySelector('i')!, -1);
  expect(onMove).toHaveBeenCalledTimes(1);
});
