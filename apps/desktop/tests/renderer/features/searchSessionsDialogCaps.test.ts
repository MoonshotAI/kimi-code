// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Session, WorkspaceView } from '../../../src/renderer/core/client/types';
import { createKimiI18n } from '../../../src/renderer/i18n';
import SearchSessionsDialog from '../../../src/renderer/features/dialogs/SearchSessionsDialog.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

function workspace(i: number): WorkspaceView {
  return {
    id: `wd_${i}`,
    name: `project-${i}`,
    root: `/home/x/project-${i}`,
    shortPath: `~/project-${i}`,
    sessionCount: 1,
  } as unknown as WorkspaceView;
}

function session(i: number): Session {
  return {
    id: `s_${i}`,
    title: `project session ${i}`,
    time: '1m',
    busy: false,
    pendingInteraction: 'none',
    updatedAt: '2026-01-01T00:00:00.000Z',
    workspaceName: `project-${i}`,
  } as unknown as Session;
}

async function mountDialog(workspaceCount: number, sessionCount = 0): Promise<void> {
  const workspaces = Array.from({ length: workspaceCount }, (_, i) => workspace(i));
  const sessions = Array.from({ length: sessionCount }, (_, i) => session(i));
  app = createApp({
    render: () => h(SearchSessionsDialog, { sessions, workspaces, activeId: '' }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();
}

async function search(query: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('.sd-search input');
  expect(input).not.toBeNull();
  input!.value = query;
  input!.dispatchEvent(new Event('input'));
  await nextTick();
  await nextTick();
}

function workspaceRows(): number {
  return document.querySelectorAll('.sd-row-ws').length;
}

describe('SearchSessionsDialog workspace paths', () => {
  it('matches and highlights a Windows workspace path whichever slash the query uses', async () => {
    const windows = { id: 'wd_win', name: 'app', root: 'C:/Users/me/code/app', shortPath: '~\\code\\app', sessionCount: 1 } as unknown as WorkspaceView;
    app = createApp({ render: () => h(SearchSessionsDialog, { sessions: [], workspaces: [windows], activeId: '' }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    await search('code/app');
    expect(workspaceRows()).toBe(1);
    const path = document.querySelector('.sd-ws-path');
    expect(path?.textContent).toBe('~\\code\\app');
    expect(document.querySelector('.sd-path-head')?.innerHTML).toBe('~\\<mark>code</mark>');
    expect(document.querySelector('.sd-path-tail')?.innerHTML).toBe('<mark>\\app</mark>');
  });
});

describe('SearchSessionsDialog result caps', () => {
  it('shows only the first few workspaces before a query is typed', async () => {
    await mountDialog(300);
    expect(workspaceRows()).toBe(3);
  });

  it('caps workspace matches for a broad query', async () => {
    await mountDialog(300, 5);
    await search('project');
    expect(workspaceRows()).toBe(50);
    expect(document.querySelectorAll('.sd-row:not(.sd-row-ws)').length).toBe(5);
  });

  it('keeps every workspace match when a query is specific enough', async () => {
    await mountDialog(300);
    await search('project-12');
    expect(workspaceRows()).toBe(11);
  });
});

describe('SearchSessionsDialog type filter', () => {
  function key(name: string, init: KeyboardEventInit = {}): void {
    const input = document.querySelector<HTMLInputElement>('.sd-search input');
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }));
  }

  it('lists every project under the project filter and only sessions under the session filter', async () => {
    await mountDialog(10, 4);
    expect(workspaceRows()).toBe(3);
    key('ArrowRight');
    await nextTick();
    expect(workspaceRows()).toBe(10);
    expect(document.querySelectorAll('.sd-row:not(.sd-row-ws)').length).toBe(0);
    key('ArrowRight');
    await nextTick();
    expect(workspaceRows()).toBe(0);
    expect(document.querySelectorAll('.sd-row:not(.sd-row-ws)').length).toBe(4);
  });

  it('uses Tab to switch type once a query is typed and shows the result count', async () => {
    await mountDialog(5, 5);
    await search('project-1');
    expect(document.querySelector('.sd-count')?.textContent).toBe('2 results');
    key('Tab');
    await nextTick();
    expect(document.querySelector('.sd-tab.on')?.textContent?.trim()).toBe('Projects');
    expect(document.querySelector('.sd-count')?.textContent).toBe('1 results');
  });
});

describe('SearchSessionsDialog content matches', () => {
  it('narrows the title and starts the snippet just before the match only when the title does not match', async () => {
    const lastPrompt = 'rebuild every state of the inspector panel from code';
    const sessions = [
      { ...session(1), title: 'layout review', lastPrompt },
      { ...session(2), title: 'inspector review', lastPrompt },
    ];
    app = createApp({ render: () => h(SearchSessionsDialog, { sessions, workspaces: [], activeId: '' }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();

    await search('inspector');
    const [content, title] = document.querySelectorAll('.sd-row');
    expect(content?.querySelector('.sd-title--narrow')).not.toBeNull();
    expect(content?.querySelector('.sd-meta-snippet')?.textContent).toBe('…f the inspector panel from code');
    expect(title?.querySelector('.sd-title--narrow')).toBeNull();
    expect(title?.querySelector('.sd-meta-snippet')?.textContent).toBe(lastPrompt);
  });
});
