import { h, ref } from 'vue';
import { vi } from 'vitest';
import Sidebar from '../../src/renderer/components/Sidebar.vue';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client/api';
import { setKimiClientDeps } from '../../src/renderer/client/client/deps';
import { startKimiClient } from '../../src/renderer/client/client/startKimiClient';
import { useWorkspaceBoot } from '../../src/renderer/client/composables/useWorkspaceBoot';
import { useFlatSessions } from '../../src/renderer/client/composables/useFlatSessions';
import {
  pinnedOrderStore,
  sessionListStore,
  sessionsStore,
  warningsStore,
  workspacesStore,
} from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing/fakeKimiWebApi';
import { appSession, appWorkspace } from '../../src/renderer/client/testing/worktreeFixtures';
import type { AppSession, AppWorkspace, KimiWebApi } from '../../src/renderer/core/api';
import { STORAGE_KEYS } from '../../src/renderer/core/lib';
import { setSidebarTabs } from '../../src/renderer/core/composables';
import { AppToasts, ConfirmDialogHost } from '../../src/renderer/features';
import { cleanup, msg, nextMillisecond, queryAllByLabel, render, screen, settle, within } from './features/helpers/dom';

interface SidebarHandle {
  toggleSearch: () => void;
  isSearchOpen: () => boolean;
  setStatusTab: (tab: string) => void;
  selectSibling: (step: 1 | -1) => void;
}

export interface SidebarScene {
  workspaces?: AppWorkspace[];
  sessions?: AppSession[];
  archived?: AppSession[];
  totals?: Record<string, number>;
  tabs?: boolean;
  active?: string;
  pinnedSessions?: string[];
  pinnedProjects?: string[];
  pinnedOrder?: string[];
  sort?: 'manual' | 'recent';
  projectOrder?: string[];
  api?: Partial<KimiWebApi>;
}

let sequence = 0;

export function project(name: string, overrides: Partial<AppWorkspace> = {}): AppWorkspace {
  return appWorkspace(`ws-${name}`, { name, root: `/code/${name}`, ...overrides });
}

export function chat(title: string, workspace: AppWorkspace, overrides: Partial<AppSession> = {}): AppSession {
  sequence += 1;
  const at = new Date(Date.UTC(2026, 0, 2) - sequence * 60_000).toISOString();
  return appSession({
    id: `chat-${sequence}`,
    title,
    createdAt: at,
    updatedAt: at,
    lastPrompt: `prompt of ${title}`,
    cwd: workspace.root,
    workspaceId: workspace.id,
    ...overrides,
  });
}

export async function openSidebar(scene: SidebarScene = {}) {
  const workspaces = scene.workspaces ?? [];
  const sessions = scene.sessions ?? [];
  const archived = scene.archived ?? [];
  const listSessions = vi.fn<KimiWebApi['listSessions']>(async (input) => {
    const items = input?.archived === true ? archived : sessions;
    return { items, hasMore: false, nextPageToken: null, total: items.length };
  });
  const scripted: Partial<KimiWebApi> = {
    listWorkspaces: async () => workspaces,
    listSessions,
    listSessionGroups: async () => ({
      groups: workspaces.map((workspace) => {
        const own = sessions.filter((session) => session.workspaceId === workspace.id);
        return { workspaceId: workspace.id, sessions: own, total: scene.totals?.[workspace.id] ?? own.length };
      }),
      hasMore: false,
      nextPageToken: null,
      total: workspaces.length,
    }),
    ...scene.api,
  };
  initClientApi(createFakeKimiWebApi(scripted));
  setKimiClientDeps({ t: msg });
  startKimiClient();
  if (scene.tabs === true) localStorage.setItem(STORAGE_KEYS.sidebarMultiTab, '1');
  setSidebarTabs(scene.tabs === true);
  sessionsStore().activeSessionId = undefined;
  sessionsStore().setSessions([]);
  sessionListStore().doneSessions = [];
  sessionListStore().doneSessionsSeeded = false;
  sessionListStore().flatSessionsSeeded = false;
  workspacesStore().storedActiveWorkspaceId = null;
  workspacesStore().reorderWorkspaces(scene.projectOrder ?? []);
  workspacesStore().setWorkspaceSortMode(scene.sort ?? 'recent');
  workspacesStore().setPinnedWorkspaceIds(scene.pinnedProjects ?? []);
  sessionsStore().setPinnedSessionIds(scene.pinnedSessions ?? []);
  pinnedOrderStore().commitOrder(scene.pinnedOrder ?? []);
  warningsStore().setWarnings([]);

  const emitted: Array<[string, ...unknown[]]> = [];
  const on = (name: string) => (...args: unknown[]) => {
    emitted.push([name, ...args]);
  };
  const sidebar = ref<SidebarHandle | null>(null);
  const wide = ref(true);
  const view = render({
    setup: () => () => [
      wide.value && h(Sidebar, {
        ref: sidebar,
        onSelect: on('select'),
        onCreate: on('create'),
        onCreateInWorkspace: on('createInWorkspace'),
        onAddWorkspace: on('addWorkspace'),
        onEditWorkspace: on('editWorkspace'),
        onAddWorkspacePaths: on('addWorkspacePaths'),
        onGenerateTitle: async (id: string, report: (title: string | null) => void) => {
          report(await sessionListStore().regenerateSessionTitle(id));
        },
        onDeleteWorkspace: on('deleteWorkspace'),
        onOpenSettings: on('openSettings'),
        onCollapse: on('collapse'),
        onNavigate: on('navigate'),
      }),
      h(ConfirmDialogHost),
      h(AppToasts),
    ],
  });
  await useWorkspaceBoot().load();
  void useFlatSessions().ensureFlatSessions();
  void sessionListStore().ensureDoneSessions();
  await settle();
  sessionsStore().activeSessionId = scene.active;
  await settle();
  async function reopen(): Promise<void> {
    wide.value = false;
    await settle();
    wide.value = true;
    await settle();
  }
  return { emitted, sidebar: () => sidebar.value!, listSessions, view, reopen };
}

const UNSEEN = '[hidden], [aria-hidden="true"], [inert]:not([inert="false"]), [style*="display: none"]';

function texts(wanted: (text: string) => boolean): Array<{ text: string; el: HTMLElement }> {
  const found: Array<{ text: string; el: HTMLElement }> = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() !== null) {
    const text = walker.currentNode.textContent!.trim();
    const el = walker.currentNode.parentElement!;
    if (wanted(text) && el.closest(UNSEEN) === null) found.push({ text, el });
  }
  return found;
}

export function order(names: string[]): string[] {
  return texts((text) => names.includes(text)).map(({ text }) => text);
}

export function titled(name: string): HTMLElement {
  const found = texts((text) => text === name);
  if (found.length !== 1) throw new Error(`Found ${found.length} elements with text "${name}"`);
  return found[0]!.el;
}

export function buttonNear(name: string, label: string): HTMLElement {
  for (let node: HTMLElement | null = titled(name); node !== null; node = node.parentElement) {
    const found = queryAllByLabel(node, label);
    if (found.length > 0) return found[0]!;
  }
  throw new Error(`No "${label}" button near ${name}`);
}

export async function rightClick(target: HTMLElement, at: { clientX?: number; clientY?: number } = {}): Promise<HTMLElement> {
  target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 30, ...at }));
  await settle();
  return screen.getByRole('menu');
}

export function entries(menu: HTMLElement): string[] {
  return within(menu)
    .queryAllByRole('menuitem')
    .map((item) => (item.textContent ?? '').trim());
}

export async function choose(menu: HTMLElement, name: string): Promise<void> {
  await nextMillisecond();
  const sortOrder = within(menu).queryAllByRole('menuitemradio', { name })[0];
  (sortOrder ?? within(menu).getByRole('menuitem', { name })).click();
  await settle();
}

export function eventually(check: () => void): Promise<void> {
  return vi.waitFor(check, { interval: 5, timeout: 4000 });
}

export function menuGone(): Promise<void> {
  return eventually(() => {
    if (screen.queryByRole('menu') !== null) throw new Error('the menu is still open');
  });
}

export async function animationsDone(): Promise<void> {
  for (let frame = 0; frame < 3; frame += 1) {
    await new Promise<number>((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
  await settle();
}

export function projectHeader(name: string): HTMLElement {
  return buttonNear(name, msg('sidebar.options'))
    .closest<HTMLElement>('[draggable="true"]')!;
}

export class DragPayload {
  dropEffect = 'none';
  effectAllowed = 'uninitialized';
  readonly items: unknown[];
  private readonly values = new Map<string, string>();

  constructor(items: unknown[] = []) {
    this.items = items;
  }

  get types(): string[] {
    return this.items.length > 0 ? ['Files'] : [...this.values.keys()];
  }

  setData(type: string, value: string): void {
    this.values.set(type, value);
  }

  getData(type: string): string {
    return this.values.get(type) ?? '';
  }
}

export async function drag(
  type: 'dragstart' | 'dragenter' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
  target: Element,
  dataTransfer: DragPayload,
  init: MouseEventInit = {},
): Promise<DragEvent> {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  await settle();
  return event as DragEvent;
}

export async function dragOnto(source: Element, target: Element, position: 'before' | 'after'): Promise<void> {
  const payload = new DragPayload();
  const at = { clientY: position === 'before' ? -1 : 1 };
  await drag('dragstart', source, payload);
  const over = await drag('dragover', target, payload, at);
  if (over.defaultPrevented) await drag('drop', target, payload, at);
  await drag('dragend', source, payload);
}

export async function typeKey(key: string, init: KeyboardEventInit = {}): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  await settle();
  return event;
}

export function closeSidebar(): void {
  cleanup();
  resetClientApi();
  document.body.replaceChildren();
  localStorage.clear();
}
