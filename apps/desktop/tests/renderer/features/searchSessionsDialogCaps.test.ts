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
    expect(workspaceRows()).toBe(4);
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
    expect(workspaceRows()).toBe(4);
    key('ArrowRight');
    await nextTick();
    expect(workspaceRows()).toBe(10);
    expect(document.querySelectorAll('.sd-row:not(.sd-row-ws)').length).toBe(0);
    key('ArrowRight');
    await nextTick();
    expect(workspaceRows()).toBe(0);
    expect(document.querySelectorAll('.sd-row:not(.sd-row-ws)').length).toBe(4);
  });

  it('labels both groups before and after a query, with counts only for results', async () => {
    const labels = () => [...document.querySelectorAll('.sd-section')].map((el) => [...el.children].map((child) => child.textContent));
    await mountDialog(5, 5);
    expect(labels()).toEqual([['Recent projects'], ['Recent sessions']]);
    key('ArrowRight');
    await nextTick();
    expect(labels()).toEqual([]);
    key('ArrowLeft');
    await search('project-1');
    expect(labels()).toEqual([['Projects', '1'], ['Sessions', '1']]);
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

describe('SearchSessionsDialog keyboard focus', () => {
  it('leaves Tab to the browser while the box is empty', async () => {
    await mountDialog(5, 5);
    const input = document.querySelector<HTMLInputElement>('.sd-search input')!;
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    await nextTick();
    expect(event.defaultPrevented).toBe(false);
    expect(document.querySelector('.sd-tab.on')?.textContent?.trim()).toBe('All');
  });
});

describe('SearchSessionsDialog session rows', () => {
  async function mountSessions(sessions: Session[]): Promise<void> {
    app = createApp({ render: () => h(SearchSessionsDialog, { sessions, workspaces: [], activeId: '' }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
  }

  it('shows the conversation snippet only once a query is typed', async () => {
    await mountSessions([{ ...session(1), lastPrompt: 'check the layout' }]);
    expect(document.querySelector('.sd-sub')?.textContent?.trim()).toBe('project-1');
    await search('project');
    expect(document.querySelector('.sd-meta-snippet')?.textContent).toBe('check the layout');
  });

  it('finds a conversation by its title, last message or project whatever the letter case', async () => {
    await mountSessions([
      { ...session(1), title: 'Harbor trip', workspaceName: 'one' },
      { ...session(2), title: 'packing list', lastPrompt: 'Tickets for the HARBOR ferry', workspaceName: 'two' },
      { ...session(3), title: 'budget', workspaceName: 'Harbor-app' },
      { ...session(4), title: 'meadow notes', workspaceName: 'four' },
    ]);
    const titles = (): string[] => [...document.querySelectorAll('.sd-title')].map((title) => title.textContent?.trim() ?? '');
    for (const query of ['harbor', 'HARBOR']) {
      await search(query);
      expect(titles()).toEqual(['Harbor trip', 'packing list', 'budget']);
    }
  });

  it('marks each session status with one dot and leaves idle sessions plain', async () => {
    const statuses = ['awaiting-approval', 'awaiting-question', 'running', 'aborted', 'unread', 'idle'] as const;
    await mountSessions(statuses.map((status, i) => ({ ...session(i), status })));
    const dots = [...document.querySelectorAll('.sd-row')].map(
      (row) => row.querySelector('.sd-dot')?.className.replace('sd-dot sd-dot--', '') ?? null,
    );
    expect(dots).toEqual(['pending', 'pending', 'running', 'failed', 'unread', null]);
  });
});

describe('SearchSessionsDialog session row metadata', () => {
  async function mountSessions(sessions: Session[]): Promise<void> {
    app = createApp({ render: () => h(SearchSessionsDialog, { sessions, workspaces: [], activeId: '' }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    await nextTick();
  }

  it('ends a row with its pull request number and time, or just the time, before and after a query', async () => {
    await mountSessions([
      { ...session(1), pullRequest: { number: 7378, state: 'open', url: 'https://example.test/pull/7378' } },
      { ...session(2), pullRequest: null },
    ]);
    const tails = () => [...document.querySelectorAll('.sd-tail')].map((tail) => tail.textContent?.replaceAll(/\s/g, ''));
    expect(tails()).toEqual(['PR#7378｜1m', '1m']);
    await search('project');
    expect(tails()).toEqual(['PR#7378｜1m', '1m']);
  });

  it('caps the project name only while a snippet needs the room', async () => {
    await mountSessions([{ ...session(1), lastPrompt: 'check the layout' }]);
    expect(document.querySelector('.sd-meta-ws--capped')).toBeNull();
    await search('project');
    expect(document.querySelector('.sd-meta-ws--capped')).not.toBeNull();
  });
});

describe('SearchSessionsDialog footer hints', () => {
  it('puts each label before its keys', async () => {
    await mountDialog(1, 1);
    const hints = [...document.querySelectorAll('.sd-hint')];
    expect(hints.map((hint) => hint.firstChild?.textContent?.trim())).toEqual(['Navigate', 'Switch type', 'Open', 'Close']);
    expect(hints.map((hint) => hint.querySelectorAll('kbd').length)).toEqual([2, 2, 1, 1]);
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
