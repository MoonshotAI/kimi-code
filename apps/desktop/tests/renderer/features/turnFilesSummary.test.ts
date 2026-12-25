// @vitest-environment jsdom
import { computed, createApp, h, nextTick, type App } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { ProjectChatContextKey } from '../../../src/renderer/features/chat/projectChatContext';
import TurnFilesSummary from '../../../src/renderer/features/chat/TurnFilesSummary.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

it('renders the filename before its directory without a trailing slash', () => {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(TurnFilesSummary, {
      changes: [
        {
          path: '.tmp/activity-summary-ui-test-v2/a-very-long-directory-name-for-checking-ellipsis/index.html',
          added: 918,
          removed: 609,
        },
        { path: 'README.md', added: 1, removed: 0 },
      ],
      turnId: 'turn-1',
    }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.mount(host);

  const files = host.querySelectorAll('.tf-file');
  expect(files).toHaveLength(2);
  expect(files[0]?.children[0]?.classList.contains('tf-base')).toBe(true);
  expect(files[0]?.children[1]?.classList.contains('tf-dir')).toBe(true);
  expect(files[0]?.querySelector('.tf-base')?.textContent).toBe('index.html');
  expect(files[0]?.querySelector('.tf-dir')?.textContent).toBe(
    '.tmp/activity-summary-ui-test-v2/a-very-long-directory-name-for-checking-ellipsis',
  );
  expect(files[0]?.getAttribute('aria-label')).toBe(
    '.tmp/activity-summary-ui-test-v2/a-very-long-directory-name-for-checking-ellipsis/index.html',
  );
  expect(files[1]?.querySelector('.tf-base')?.textContent).toBe('README.md');
  expect(files[1]?.querySelector('.tf-dir')).toBeNull();
  expect(files[1]?.getAttribute('aria-label')).toBe('README.md');
});

function mountSummary(props: Record<string, unknown>): HTMLDivElement {
  app?.unmount();
  host?.remove();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(TurnFilesSummary, { turnId: 'turn-1', ...props }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  return host;
}

function layout(root: HTMLElement): { rows: number; more: boolean } {
  return { rows: root.querySelectorAll('.tf-row').length, more: root.querySelector('.tf-more') !== null };
}

it('reserves the completed card layout while the expected changes load', () => {
  const change = (n: number) => ({ path: `src/file_${n}.ts`, added: n, removed: 0 });
  for (const count of [1, 3, 5]) {
    const loading = mountSummary({ changes: [], expected: count });
    expect(loading.querySelector('.turn-files')?.getAttribute('aria-busy')).toBe('true');
    expect(loading.querySelector('.tf-title')?.textContent).toBe('');
    const skeleton = layout(loading);
    const done = layout(mountSummary({ changes: Array.from({ length: count }, (_, n) => change(n)) }));
    expect(skeleton).toEqual(done);
    expect(done.rows).toBe(Math.min(count, 3));
  }
});

function mountInProject(side: 'chat' | 'thread', props: Record<string, unknown>) {
  const openTurnDiff = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(TurnFilesSummary, { turnId: 'turn-1', ...props }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(panelApiKey, { openTurnDiff } as never);
  app.provide(ProjectChatContextKey, { scope: computed(() => ({})), side: computed(() => side) } as never);
  app.mount(host);
  return { root: host, openTurnDiff };
}

it('shows what the coordinator changed as one line that opens the change', async () => {
  const memory = { path: '/h/projects/atlas/memory/MEMORY.md', added: 1, removed: 0 };
  const one = mountInProject('chat', { changes: [memory] });
  expect(one.root.textContent).toBe('Changed MEMORY.md');
  expect(one.root.querySelector('.turn-files')).toBeNull();
  one.root.querySelector<HTMLElement>('.act-name')!.click();
  expect(one.openTurnDiff.mock.calls[0]?.[0]).toMatchObject({ turnId: 'turn-1', change: memory });
  app?.unmount();
  host?.remove();

  const notes = { ...memory, path: '/h/projects/atlas/memory/notes.md' };
  const two = mountInProject('chat', { changes: [memory, notes] });
  expect(two.root.textContent).toBe('Changed 2 files');
  two.root.querySelector<HTMLElement>('.act-toggle')!.click();
  await nextTick();
  const names = [...two.root.querySelectorAll<HTMLElement>('.act-items .act-name')];
  expect(names.map((name) => name.textContent)).toEqual(['MEMORY.md', 'notes.md']);
  names[1]!.click();
  expect(two.openTurnDiff.mock.calls[0]?.[0]).toMatchObject({ change: notes });
});

it('keeps the card in a thread', () => {
  const { root } = mountInProject('thread', { changes: [{ path: '/w/src/a.ts', added: 1, removed: 0 }], cwd: '/w' });
  expect(root.querySelector('.turn-files .tf-title')?.textContent).toBe('1 file changed');
  expect(root.querySelector('.tf-dir')?.textContent).toBe('src');
});

it('lists every changed file once the card is expanded and folds back to the first three', async () => {
  const paths = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];
  const root = mountSummary({ changes: paths.map((path) => ({ path, added: 1, removed: 0 })) });
  const listed = () => [...root.querySelectorAll('.tf-file')].map((row) => row.getAttribute('data-file-path'));
  const toggle = root.querySelector<HTMLButtonElement>('.tf-more')!;
  expect(listed()).toEqual(paths.slice(0, 3));

  toggle.click();
  await nextTick();
  expect(listed()).toEqual(paths);

  toggle.click();
  await nextTick();
  expect(listed()).toEqual(paths.slice(0, 3));
});
