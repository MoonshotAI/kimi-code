// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { DaemonApiError, FileTooLargeError, type FsEntry } from '../../src/renderer/core/api';
import type { ChatTurn, ToolCall } from '../../src/renderer/core/client';
import { OpenMarkdownImageKey, ResolveImageKey } from '../../src/renderer/core/contracts';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { InsertPathMentionKey, OpenInServiceKey, OpenWithDefaultAppKey, RevealInFolderKey } from '../../src/renderer/client/contracts';
import { useWorkspaceFiles } from '../../src/renderer/client/composables';
import { captureQuoteSource } from '../../src/renderer/client/lib';
import { panelApiKey } from '../../src/renderer/client/panel';
import { filesStore, sessionsStore, warningsStore } from '../../src/renderer/client/stores';
import { appSession, checkOperationFailures, createFakeKimiWebApi, showOnlyWorkspace } from '../../src/renderer/client/testing';
import { cleanup, getByRole, pointerDown, press, render, screen, settle, textOf, typeInto, within } from './features/helpers/dom';

const page = vi.hoisted(() => ({ status: null as unknown, turns: null as unknown }));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
  useConversationStatus: () => ({ status: page.status }),
  useMainTranscript: () => ({ turns: page.turns }),
}));

vi.mock('../../src/renderer/features/lib/shikiHighlighter', () => ({
  highlightBlocks: ({
    blocks,
    onChunk,
    onDone,
  }: {
    blocks: readonly { key: string; lines: readonly string[] }[];
    onChunk: (key: string, startLine: number, tokens: readonly (readonly { content: string }[])[]) => void;
    onDone?: () => void;
  }) => {
    for (const block of blocks) onChunk(block.key, 0, block.lines.map((content) => [{ content }]));
    onDone?.();
    return { cancel: () => {} };
  },
}));

import PlanPanel from '../../src/renderer/features/chat/dock/PlanPanel.vue';
import FilesPanel from '../../src/renderer/features/FilesPanel.vue';

interface SavedFile {
  content: string;
  mime?: string;
  languageId?: string;
  encoding?: 'utf-8' | 'base64';
  isBinary?: boolean;
}

const PROJECT = '/work/app';

function entry(path: string, kind: FsEntry['kind'] = 'file', extra: Partial<FsEntry> = {}): FsEntry {
  return { path, name: path.split('/').at(-1)!, kind, modifiedAt: '2026-11-18T00:00:00.000Z', ...extra };
}

function gone(): DaemonApiError {
  return new DaemonApiError({ code: 40409, msg: 'path not found', requestId: 'r1' });
}

function project() {
  const folders = new Map<string, FsEntry[] | Error>([
    ['.', [entry('src', 'directory'), entry('docs', 'directory'), entry('empty', 'directory'), entry('README.md'), entry('data.csv')]],
    ['src', [entry('src/main.ts'), entry('src/util.ts')]],
    ['docs', [entry('docs/guide.md')]],
    ['empty', []],
  ]);
  const files = new Map<string, SavedFile | Error>([
    ['README.md', { content: '# Read me', mime: 'text/markdown' }],
    ['data.csv', { content: 'name,age', mime: 'text/csv' }],
    ['src/main.ts', { content: 'const main = 1;', mime: 'text/plain', languageId: 'typescript' }],
    ['src/util.ts', { content: 'const util = 2;', mime: 'text/plain', languageId: 'typescript' }],
  ]);
  const outside = new Map<string, SavedFile | Error>();
  const blobs = new Map<string, InstanceType<typeof Blob> | Error>();
  const list = async (path: string) => {
    const items = folders.get(path);
    if (items === undefined || items instanceof Error) throw items ?? gone();
    return { items, truncated: false };
  };
  const read = (source: Map<string, SavedFile | Error>, path: string) => {
    const file = source.get(path);
    if (file === undefined || file instanceof Error) throw file ?? gone();
    return {
      path,
      encoding: 'utf-8' as const,
      mime: 'text/plain',
      isBinary: false,
      size: file.content.length,
      truncated: false,
      etag: 'e1',
      ...file,
    };
  };
  const api = createFakeKimiWebApi({
    listDirectory: vi.fn(async (_session: string, input: { path?: string }) => list(input.path ?? '.')),
    listWorkspaceDirectory: vi.fn(async (_workspace: string, input: { path?: string }) => list(input.path ?? '.')),
    readFile: vi.fn(async (_session: string, input: { path: string }) => read(files, input.path)),
    readHostFileContent: vi.fn(async (path: string) => read(outside, path)) as never,
    downloadSessionFile: vi.fn(async (_session: string, path: string) => {
      const blob = blobs.get(path);
      if (blob === undefined || blob instanceof Error) throw blob ?? gone();
      return blob as never;
    }),
    suggestFilesAtRoots: vi.fn(async () => ({ items: [], truncated: false })) as never,
    getFileDownloadUrl: (session: string, path: string) => `https://kimi.local/${session}/download/${path}`,
    getFsHome: async () => ({ home: '/home/dev', recentRoots: [] }),
    openFile: vi.fn(async () => ({ opened: true as const })),
    revealFile: vi.fn(async () => ({ revealed: true as const })),
  });
  return { api, folders, files, outside, blobs };
}

let work: ReturnType<typeof project>;
let turns: ReturnType<typeof ref<ChatTurn[]>>;
let expectFailure: ReturnType<typeof checkOperationFailures>;
let copied: ReturnType<typeof vi.fn<(text: string) => Promise<boolean>>>;
let mentioned: ReturnType<typeof vi.fn>;
let revealed: ReturnType<typeof vi.fn<(path: string) => Promise<boolean>>>;
let openedImage: ReturnType<typeof vi.fn>;
let imageRequests: string[];

const row = (path: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-file-path]')].find(item => item.dataset.filePath === path);
  if (found === undefined) throw new Error(`${path} is not listed`);
  return found;
};
const listed = () => [...document.querySelectorAll<HTMLElement>('[data-file-path]')].map(item => item.dataset.filePath);
const treeShows = (...paths: string[]) => vi.waitFor(() => expect(listed()).toEqual(paths));
const button = (name: string) => screen.getByRole('button', { name });
const menu = () => screen.getByRole('menu');
const choices = () => within(menu()).getAllByRole('menuitem').map(item => textOf(item)).filter(name => name !== '');
const sourceLines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')]
  .map(line => line.textContent.slice(line.dataset.line!.length));
const body = () => document.querySelector<HTMLElement>('[data-panel-content]');
const mode = () => screen.getAllByRole('tab').filter(item => item.getAttribute('aria-selected') === 'true').map(item => textOf(item));
const reads = () => vi.mocked(work.api.readFile).mock.calls.map(([, input]) => input.path);
const warnings = () => warningsStore().warnings.map(warning => warning.title);

async function click(target: HTMLElement): Promise<void> {
  target.click();
  await settle(8);
}

async function choose(name: string): Promise<void> {
  await click(within(menu()).getByRole('menuitem', { name }));
}

function escapeReachesThePage(): boolean {
  let reached = false;
  const listen = () => { reached = true; };
  document.addEventListener('keydown', listen);
  press(document.body, 'Escape');
  document.removeEventListener('keydown', listen);
  return reached;
}

function placeButtonsAt(edges: { top: number; bottom: number; left: number; right: number }): void {
  vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(edges as DOMRect);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(180);
}

async function rowMenu(path: string): Promise<void> {
  await click(getByRole(row(path), 'button', { name: 'More actions' }));
}

async function mount(provide: Array<[unknown, unknown]> = []): Promise<void> {
  render(FilesPanel, {}, {
    provide: [
      [RevealInFolderKey, revealed],
      [InsertPathMentionKey, mentioned],
      [ResolveImageKey, async (src: string) => {
        imageRequests.push(src);
        return `https://kimi.local/image?of=${src}`;
      }],
      [OpenMarkdownImageKey, openedImage],
      ...provide,
    ] as never,
  });
  await settle(8);
}

async function open(path: string, options: { line?: number; content?: string; provide?: Array<[unknown, unknown]> } = {}): Promise<void> {
  filesStore().setFilePreviewTarget('s1', { path, line: options.line, content: options.content });
  await mount(options.provide);
}

async function openSaved(path: string, file: SavedFile, provide?: Array<[unknown, unknown]>): Promise<void> {
  work.files.set(path, file);
  await open(path, { provide });
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  Element.prototype.scrollIntoView = () => {};
  URL.createObjectURL = vi.fn((blob: { type: string }) => `blob:kimi/${blob.type}`) as never;
  URL.revokeObjectURL = vi.fn();
  copied = vi.fn(async (_text: string) => true);
  vi.stubGlobal('kimiDesktop', { writeClipboardText: copied });
  mentioned = vi.fn();
  revealed = vi.fn(async (_path: string) => true);
  openedImage = vi.fn();
  imageRequests = [];
  work = project();
  initClientApi(work.api);
  showOnlyWorkspace('w1', { root: PROJECT, name: 'app' });
  sessionsStore().sessions = [appSession({ id: 's1', cwd: PROJECT, workspaceId: 'w1' }), appSession({ id: 's2', cwd: PROJECT, workspaceId: 'w1' })];
  sessionsStore().activeSessionId = 's1';
  turns = ref<ChatTurn[]>([]);
  page.status = ref({ cwd: PROJECT });
  page.turns = turns;
  expectFailure = checkOperationFailures(warningsStore());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const id of ['s1', 's2', 'workspace:w1']) filesStore().setFilePreviewTarget(id, null);
  for (const id of Object.keys(filesStore().fileTreeBySession)) filesStore().clearSessionFileTree(id);
  filesStore().fileTreeRootByWorkspace = {};
  sessionsStore().sessions = [];
  sessionsStore().activeSessionId = undefined;
  showOnlyWorkspace(null);
  warningsStore().warnings = [];
  resetClientApi();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('file tree', () => {
  it('opens folders with a click or Space and files with a click or Enter', async () => {
    await mount();
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');

    await click(row('src'));
    await treeShows('src', 'src/main.ts', 'src/util.ts', 'docs', 'empty', 'README.md', 'data.csv');
    await click(row('src'));
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');

    expect(press(row('empty'), ' ').defaultPrevented).toBe(true);
    await settle(8);
    expect(screen.queryByText('(Empty)')).not.toBeNull();
    press(row('src'), 'Enter');
    await settle(8);
    expect(vi.mocked(work.api.listDirectory).mock.calls.map(([session, input]) => [session, input.path])).toEqual([['s1', '.'], ['s1', 'src'], ['s1', 'empty']]);

    expect(press(row('src/util.ts'), 'ArrowDown').defaultPrevented).toBe(false);
    await settle(8);
    expect(reads()).toEqual([]);
    press(row('src/util.ts'), 'Enter');
    await settle(8);
    expect(reads()).toEqual(['src/util.ts']);
    expect(sourceLines()).toEqual(['const util = 2;']);
    await click(row('src/main.ts'));
    expect(sourceLines()).toEqual(['const main = 1;']);
    expect(listed().filter(path => row(path!).classList.contains('is-selected'))).toEqual(['src/main.ts']);
  });

  it('shows that a folder is still being read until its files are there', async () => {
    await mount();
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');
    const answer = deferred<Awaited<ReturnType<typeof work.api.listDirectory>>>();
    vi.mocked(work.api.listDirectory).mockReturnValueOnce(answer.promise);
    const busy = () => ['src', 'docs'].map(path => row(path).querySelector('.tree-spinner') !== null);
    await click(row('src'));
    expect(busy()).toEqual([true, false]);
    answer.resolve({ items: work.folders.get('src') as never, truncated: false });
    await treeShows('src', 'src/main.ts', 'src/util.ts', 'docs', 'empty', 'README.md', 'data.csv');
    expect(busy()).toEqual([false, false]);
  });

  it('stays hidden once it was hidden', async () => {
    await mount();
    await click(button('Hide file tree'));
    cleanup();
    await mount();
    expect(listed()).toEqual([]);

    await click(button('Show file tree'));
    cleanup();
    await mount();
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');
  });

  it('keeps the menu for a while after the last of two copies', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mount();
    await rowMenu('README.md');
    await choose('Copy path');
    await vi.advanceTimersByTimeAsync(1000);
    await choose('Copied');
    await vi.advanceTimersByTimeAsync(1000);
    expect(choices()).toContain('Copied');
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(copied).toHaveBeenCalledTimes(2);
  });

  it('retries only the folder that could not be listed', async () => {
    work.folders.set('docs', new Error('permission denied'));
    await mount();
    await click(row('src'));
    await click(row('docs'));
    expect(screen.queryByText('Failed to load files')).not.toBeNull();
    await treeShows('src', 'src/main.ts', 'src/util.ts', 'docs', 'empty', 'README.md', 'data.csv');

    work.folders.set('docs', [entry('docs/guide.md')]);
    vi.mocked(work.api.listDirectory).mockClear();
    await click(button('Retry'));
    expect(vi.mocked(work.api.listDirectory).mock.calls.map(([, input]) => input.path)).toEqual(['docs']);
    expect(listed()).toContain('docs/guide.md');
    await vi.waitFor(() => expect(screen.queryByText('Failed to load files')).toBeNull());
  });

  it('recovers with Retry when the project itself could not be listed', async () => {
    const root = work.folders.get('.')!;
    work.folders.set('.', new Error('disk is asleep'));
    await mount();
    expect(listed()).toEqual([]);
    expect(screen.queryByText('Failed to load files')).not.toBeNull();

    work.folders.set('.', root);
    await click(button('Retry'));
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');
    expect(screen.queryByText('Failed to load files')).toBeNull();
  });

  it('shows files created outside Kimi after Refresh and keeps open folders open', async () => {
    await mount();
    await click(row('src'));
    work.folders.set('src', [entry('src/main.ts'), entry('src/new.ts')]);
    work.folders.set('.', [entry('src', 'directory'), entry('CHANGELOG.md')]);
    expect(listed()).not.toContain('src/new.ts');
    vi.mocked(work.api.listDirectory).mockClear();

    await click(button('Refresh'));
    expect(vi.mocked(work.api.listDirectory).mock.calls.map(([, input]) => input.path)).toEqual(['.', 'src']);
    await treeShows('src', 'src/main.ts', 'src/new.ts', 'CHANGELOG.md');
    expect((button('Refresh') as HTMLButtonElement).disabled).toBe(false);
  });

  it('browses and opens files of the chosen project before the first message', async () => {
    sessionsStore().activeSessionId = undefined;
    work.outside.set('/work/app/src/main.ts', { content: 'const main = 1;', mime: 'text/plain', languageId: 'typescript' });
    await mount();
    await click(row('src'));
    await click(row('src/main.ts'));

    expect(vi.mocked(work.api.listWorkspaceDirectory).mock.calls.map(([workspace, input]) => [workspace, input.path])).toEqual([['w1', '.'], ['w1', 'src']]);
    expect(vi.mocked(work.api.readHostFileContent).mock.calls.map(([path]) => path)).toEqual(['/work/app/src/main.ts']);
    expect(sourceLines()).toEqual(['const main = 1;']);
    expect(work.api.listDirectory).not.toHaveBeenCalled();
  });

  it('opens a file of an extra project folder before the first message', async () => {
    sessionsStore().activeSessionId = undefined;
    showOnlyWorkspace('w1', { root: PROJECT, name: 'app', additionalDirs: ['/work/lib'] });
    work.folders.set('/work/lib', [entry('index.ts')]);
    work.outside.set('/work/lib/index.ts', { content: 'export {};', mime: 'text/plain' });
    await mount();
    await click(button('Switch file tree root'));
    await click(within(menu()).getByRole('menuitemradio', { name: 'lib' }));
    await treeShows('index.ts');
    work.folders.set('/work/lib', [entry('index.ts'), entry('new.ts')]);
    await click(button('Refresh'));
    await treeShows('index.ts', 'new.ts');
    await click(row('index.ts'));

    expect(vi.mocked(work.api.readHostFileContent).mock.calls.at(-1)?.[0]).toBe('/work/lib/index.ts');
    expect(sourceLines()).toEqual(['export {};']);
  });

  it('copies, reveals and mentions the file whose menu was opened', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mount();
    await click(row('src'));

    await rowMenu('src/util.ts');
    expect(choices()).toEqual(['Add to chat', 'Copy path', 'Reveal in folder']);
    expect(reads()).toEqual([]);
    await choose('Copy path');
    expect(copied.mock.calls).toEqual([['/work/app/src/util.ts']]);
    expect(choices()).toEqual(['Add to chat', 'Copied', 'Reveal in folder']);
    await vi.advanceTimersByTimeAsync(1400);
    expect(screen.queryByRole('menu')).toBeNull();

    await rowMenu('src/main.ts');
    expect(choices()).toEqual(['Add to chat', 'Copy path', 'Reveal in folder']);
    await choose('Reveal in folder');
    expect(revealed.mock.calls).toEqual([['/work/app/src/main.ts']]);
    expect(screen.queryByRole('menu')).toBeNull();

    revealed.mockImplementation(useWorkspaceFiles().revealWorkspaceFile);
    await rowMenu('src/main.ts');
    await choose('Reveal in folder');
    expect(work.api.revealFile).toHaveBeenCalledExactlyOnceWith('s1', { path: '/work/app/src/main.ts' });

    await rowMenu('src');
    await choose('Add to chat');
    await rowMenu('README.md');
    await choose('Add to chat');
    expect(mentioned.mock.calls).toEqual([['src', 'folder'], ['README.md', 'file']]);
    expect(warnings()).toEqual([]);
  });

  it('closes the file menu without acting on a second click, Escape or a click elsewhere', async () => {
    await mount();
    await rowMenu('README.md');
    await rowMenu('README.md');
    expect(screen.queryByRole('menu')).toBeNull();

    await rowMenu('README.md');
    press(document, 'Escape');
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();

    await rowMenu('README.md');
    pointerDown(document.body);
    await settle();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(copied).not.toHaveBeenCalled();
    expect(revealed).not.toHaveBeenCalled();
    expect(mentioned).not.toHaveBeenCalled();
  });

  it('says so when a path cannot be copied or its folder cannot be shown', async () => {
    copied.mockResolvedValue(false);
    revealed.mockResolvedValue(false);
    await mount();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await rowMenu('README.md');
    await choose('Copy path');
    expect(warnings()).toEqual(['Failed to copy']);
    expect(screen.queryByRole('menu')).toBeNull();

    await rowMenu('README.md');
    await vi.advanceTimersByTimeAsync(2000);
    await choose('Reveal in folder');
    expect(warnings()).toContain('Could not open the containing folder');
  });

  it('browses, refreshes and opens files of an extra project folder', async () => {
    showOnlyWorkspace('w1', { root: PROJECT, name: 'app', additionalDirs: ['/work/lib'] });
    work.folders.set('/work/lib', [entry('pkg', 'directory'), entry('index.ts')]);
    work.folders.set('/work/lib/pkg', [entry('pkg/a.ts')]);
    work.files.set('/work/lib/pkg/a.ts', { content: 'export const a = 1;', mime: 'text/plain' });
    await mount();
    await click(button('Switch file tree root'));
    await click(within(menu()).getByRole('menuitemradio', { name: 'lib' }));
    await treeShows('pkg', 'index.ts');
    await click(row('pkg'));
    await treeShows('pkg', 'pkg/a.ts', 'index.ts');

    work.folders.set('/work/lib/pkg', [entry('pkg/a.ts'), entry('pkg/b.ts')]);
    work.folders.set('/work/lib', [entry('pkg', 'directory')]);
    await click(button('Refresh'));
    await treeShows('pkg', 'pkg/a.ts', 'pkg/b.ts');

    await click(row('pkg/a.ts'));
    expect(reads()).toEqual(['/work/lib/pkg/a.ts']);
    expect(sourceLines()).toEqual(['export const a = 1;']);
    await click(button('Copy path'));
    expect(copied.mock.calls).toEqual([['/work/lib/pkg/a.ts']]);

    await click(button('Switch file tree root'));
    await click(within(menu()).getByRole('menuitemradio', { name: 'app' }));
    await treeShows('src', 'docs', 'empty', 'README.md', 'data.csv');
    expect(sourceLines()).toEqual([]);
  });
});

describe('file search', () => {
  const found = (...items: Array<[path: string, kind: FsEntry['kind']]>) => ({
    items: items.map(([path, kind]) => ({ path, name: path.split('/').at(-1)!, kind, matchPositions: [], score: 1 })),
    truncated: false,
  });

  const search = () => screen.getByRole('textbox', { name: 'Search files' }) as HTMLInputElement;
  const resultNames = () => [...document.querySelectorAll<HTMLElement>('[data-file-path]')].map(item => textOf(item));

  async function look(text: string): Promise<void> {
    typeInto(search(), text);
    await settle();
    await vi.advanceTimersByTimeAsync(300);
    await settle(8);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  it('lists matching files with their folder and opens the chosen one', async () => {
    vi.mocked(work.api.suggestFilesAtRoots).mockResolvedValue(found(['src', 'directory'], ['src/util.ts', 'file'], ['README.md', 'file']) as never);
    await mount();
    await look('  u ');
    expect(vi.mocked(work.api.suggestFilesAtRoots).mock.calls.map(([roots, input]) => [roots, input.query])).toEqual([[['/work/app'], 'u']]);
    expect(resultNames()).toEqual(['util.ts src', 'README.md']);

    await click(row('src/util.ts'));
    expect(reads()).toEqual(['src/util.ts']);
    await vi.advanceTimersByTimeAsync(300);
    await settle(8);
    expect(search().value).toBe('');
    expect(listed()).toContain('docs');
  });

  it('asks once for a fast typist and shows only the results of the last search', async () => {
    const slow = deferred<ReturnType<typeof found>>();
    vi.mocked(work.api.suggestFilesAtRoots)
      .mockReturnValueOnce(slow.promise as never)
      .mockResolvedValueOnce(found(['src/util.ts', 'file']) as never);
    await mount();
    typeInto(search(), 'm');
    await settle();
    await vi.advanceTimersByTimeAsync(200);
    await look('ma');
    expect(vi.mocked(work.api.suggestFilesAtRoots).mock.calls.map(([, input]) => input.query)).toEqual(['ma']);
    expect(screen.queryByText('No matching files')).toBeNull();

    await look('util');
    expect(resultNames()).toEqual(['util.ts src']);
    slow.resolve(found(['src/main.ts', 'file']));
    await settle(8);
    expect(resultNames()).toEqual(['util.ts src']);
  });

  it('says nothing matched and brings the tree back when the search is cleared', async () => {
    await mount();
    await look('zzz');
    expect(screen.queryByText('No matching files')).not.toBeNull();
    expect(listed()).toEqual([]);
    await look('');
    expect(listed()).toEqual(['src', 'docs', 'empty', 'README.md', 'data.csv']);
    expect(work.api.suggestFilesAtRoots).toHaveBeenCalledTimes(1);
  });
});

describe('file contents', () => {
  const base64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

  it.each<[name: string, path: string, file: SavedFile, lines: string[]]>([
    ['formats compact JSON', 'package.json', { content: '{"name":"app","tags":["a"]}', mime: 'application/json' }, ['{', '  "name": "app",', '  "tags": [', '    "a"', '  ]', '}']],
    ['keeps JSON it cannot parse exactly as written', 'broken.json', { content: '{"name": app}\n// todo', mime: 'application/json' }, ['{"name": app}', '// todo']],
    ['decodes text sent as base64, accents and Chinese included', 'notes.txt', { content: base64('café\n你好'), encoding: 'base64', mime: 'text/plain' }, ['café', '你好']],
    ['shows damaged base64 as it is', 'odd.txt', { content: '***', encoding: 'base64', mime: 'text/plain' }, ['***']],
    ['shows code known only by its language', 'Makefile', { content: 'all:\n\techo hi', mime: 'application/octet-stream', languageId: 'makefile' }, ['all:', '\techo hi']],
  ])('%s', async (_name, path, file, lines) => {
    await openSaved(path, file);
    expect(sourceLines()).toEqual(lines);
  });

  it('reads quoted commas and doubled quotes in a CSV file as one cell', async () => {
    await openSaved('data.csv', { content: 'name,quote\n"Lee, Ann","says ""hi"""\n,', mime: 'text/csv' });
    const cells = [...document.querySelectorAll('tr')].map(line => [...line.querySelectorAll('td')].map(cell => cell.textContent));
    expect(cells).toEqual([['name', 'quote'], ['Lee, Ann', 'says "hi"'], ['', '']]);
  });

  it.each<[name: string, path: string, file: SavedFile]>([
    ['a program', 'app.wasm', { content: 'AGFzbQ==', encoding: 'base64', mime: 'application/wasm', isBinary: true }],
    ['a file of unknown type', 'blob', { content: '??', mime: '' }],
    ['an empty picture', 'photo.heic', { content: '', encoding: 'base64', mime: 'image/heic', isBinary: true }],
  ])('says %s cannot be previewed instead of showing its bytes', async (_name, path, file) => {
    await openSaved(path, file);
    expect(textOf(body())).toBe("This file format can't be previewed yet");
    expect(sourceLines()).toEqual([]);
  });

  it('draws an SVG and returns to Fit when another kind of file is opened', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>50% & more</title></svg>';
    work.files.set('logo.svg', { content: svg, mime: 'image/svg+xml' });
    work.files.set('mark.svg', { content: base64(svg), encoding: 'base64', mime: 'image/svg+xml' });
    work.folders.set('.', [entry('logo.svg'), entry('mark.svg'), entry('README.md')]);
    await mount();
    await click(row('logo.svg'));
    const image = () => document.querySelector<HTMLImageElement>('img[alt$=".svg"]')!;
    expect(decodeURIComponent(image().src)).toBe(`data:image/svg+xml;charset=utf-8,${svg}`);
    expect(mode()).toEqual(['Fit']);
    await click(screen.getByRole('tab', { name: 'Actual' }));
    expect(mode()).toEqual(['Actual']);

    await click(row('mark.svg'));
    expect(image().src).toBe(`data:image/svg+xml;base64,${base64(svg)}`);
    await click(row('README.md'));
    await click(row('logo.svg'));
    expect(mode()).toEqual(['Fit']);
  });

  it('shows a PDF from the downloaded file', async () => {
    work.blobs.set('manual.pdf', new Blob(['%PDF-1.7'], { type: 'application/pdf' }));
    await open('manual.pdf');
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('blob:kimi/application/pdf#toolbar=0&navpanes=0');
    expect(reads()).toEqual([]);
  });

  it('shows a PDF whose name does not end in .pdf', async () => {
    await openSaved('manual', { content: 'JVBERi0=', encoding: 'base64', mime: 'application/pdf', isBinary: true });
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe('data:application/pdf;base64,JVBERi0=#toolbar=0&navpanes=0');
  });

  it('shows a web page without running it and its source on request', async () => {
    const html = '<h1>Hello</h1>\n<script>alert(1)</script>';
    work.files.set('index.html', { content: html, mime: 'text/html' });
    work.files.set('about.htm', { content: '<p>About</p>', mime: 'text/plain' });
    work.folders.set('.', [entry('index.html'), entry('about.htm'), entry('src', 'directory')]);
    await mount();
    await click(row('index.html'));
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain(html);
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'");
    expect(screen.queryByRole('button', { name: 'Enable word wrap' })).toBeNull();

    await click(screen.getByRole('tab', { name: 'Source' }));
    expect(document.querySelector('iframe')).toBeNull();
    expect(sourceLines()).toEqual(['<h1>Hello</h1>', '<script>alert(1)</script>']);
    await click(button('Enable word wrap'));
    expect(button('Disable word wrap').getAttribute('aria-pressed')).toBe('true');

    await click(row('src'));
    await click(row('src/main.ts'));
    expect(button('Enable word wrap').getAttribute('aria-pressed')).toBe('false');
    await click(row('about.htm'));
    expect(mode()).toEqual(['Preview']);
    expect(document.querySelector('iframe')!.getAttribute('srcdoc')).toContain('<p>About</p>');
  });

  it('switches a Markdown file between the rendered page and its source', async () => {
    await openSaved('docs/guide.md', { content: '# Guide\n\nSecond', mime: 'text/markdown' });
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Guide' })).not.toBeNull());
    await click(screen.getByRole('tab', { name: 'Source' }));
    expect(screen.queryByRole('heading', { name: 'Guide' })).toBeNull();
    expect(sourceLines()).toEqual(['# Guide', '', 'Second']);
    await click(screen.getByRole('tab', { name: 'Preview' }));
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: 'Guide' })).not.toBeNull());
  });

  it('renders the next Markdown file again after its source was read and another kind of file was opened', async () => {
    await openSaved('docs/guide.md', { content: '# Guide', mime: 'text/markdown' });
    await click(screen.getByRole('tab', { name: 'Source' }));
    await click(row('data.csv'));
    await click(row('README.md'));
    expect(mode()).toEqual(['Preview']);
    expect(sourceLines()).toEqual([]);
  });

  it.each([
    { file: 'JSON that was reformatted for reading', content: '{"a":1}', source: 'package.json' },
    { file: 'JSON shown as it is written', content: '{\n  "a": 1\n}', source: 'package.json:L2' },
  ])('quotes from $file as $source', async ({ content, source }) => {
    await openSaved('package.json', { content, mime: 'application/json' });
    document.getSelection()!.selectAllChildren(document.querySelector('[data-line="2"] .hl-text')!);
    expect(captureQuoteSource(document.getSelection(), 'package.json')).toBe(source);
    document.getSelection()!.removeAllRanges();
  });

  it('finds the local pictures of a Markdown file from its own folder', async () => {
    await openSaved('docs/guide.md', {
      content: ['![near](img/a.png)', '![up](../logo.png)', '![web](https://example.com/w.png)', '![root](/srv/r.png)'].join('\n\n'),
      mime: 'text/markdown',
    });
    await vi.waitFor(() => expect(new Set(imageRequests)).toEqual(new Set(['docs/img/a.png', 'logo.png', '/srv/r.png'])));
  });

  it('marks the requested line of a source file', async () => {
    work.files.set('src/main.ts', { content: 'one\ntwo\nthree', mime: 'text/plain' });
    await open('src/main.ts', { line: 2 });
    const marked = [...document.querySelectorAll<HTMLElement>('[data-line].target')].map(line => line.dataset.line);
    expect(marked).toEqual(['2']);
  });

  it('brings the requested line to the middle of the page', async () => {
    const shownAt = (item: Element): number => {
      const line = Number((item as HTMLElement).dataset.line ?? 0);
      return line === 0 ? 100 : 100 + (line - 1) * 20 - body()!.scrollTop;
    };
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { top: shownAt(this), height: 20 } as DOMRect;
    });
    work.files.set('src/main.ts', { content: Array.from({ length: 90 }, (_, index) => `line ${index + 1}`).join('\n'), mime: 'text/plain' });
    await open('src/main.ts', { line: 60 });
    expect(shownAt(document.querySelector('[data-line="60"]')!)).toBe(240);
  });
});

describe('large, missing and unreadable files', () => {
  const tooLarge = (bytes: number) => new DaemonApiError({ code: 41302, msg: `file too large: huge.log (${bytes} bytes > 10485760)`, requestId: 'r1' });

  it.each<[bytes: number, shown: string]>([
    [26_214_400, '25.0 MB'],
    [1536, '1.5 KB'],
    [1023, '1023 B'],
  ])('shows the start of a file that is too large and says %i bytes as %s', async (bytes, shown) => {
    work.files.set('huge.log', tooLarge(bytes));
    work.blobs.set('huge.log', new Blob(['first line\nsecond'], { type: 'text/plain' }));
    await open('huge.log');
    await vi.waitFor(() => expect(sourceLines()).toEqual(['first line', 'second']));
    expect(screen.queryByText(`Large file: showing only the first 10.0 MB of ${shown}. Download it to view the full content`)).not.toBeNull();
  });

  it.each<[name: string, path: string, prepare: () => void, message: string]>([
    ['a deleted file', 'src/old.ts', () => {}, "Can't find /work/app/src/old.ts in the current project. It may belong to another directory"],
    ['a deleted picture', 'img/old.png', () => {}, "Can't find /work/app/img/old.png in the current project. It may belong to another directory"],
    ['a picture that fails to download', 'img/a.png', () => work.blobs.set('img/a.png', new Error('socket closed')), 'Unable to read this file'],
    ['a file the service cannot read', 'src/main.ts', () => work.files.set('src/main.ts', new Error('EIO')), 'Unable to read this file'],
    ['a large file deleted meanwhile', 'huge.log', () => work.files.set('huge.log', tooLarge(99_999_999)), "Can't find /work/app/huge.log in the current project. It may belong to another directory"],
    ['a large file whose start cannot be read', 'huge.log', () => {
      work.files.set('huge.log', tooLarge(99_999_999));
      work.blobs.set('huge.log', new Error('socket closed'));
    }, 'File is too large to preview'],
    ['a web address', 'https://example.com/a.ts', () => {}, 'URLs and remote paths cannot be previewed'],
    ['a path in another user’s home', '~root/a.ts', () => {}, 'Only files inside the current project can be previewed'],
    ['an empty path', '  ', () => {}, 'File path is empty'],
    ['a deleted file outside the project', '/etc/old.conf', () => {}, 'File no longer exists or was moved'],
    ['a large file outside the project', '/var/big.log', () => work.outside.set('/var/big.log', new FileTooLargeError({ size: 99_999_999, limit: 10_485_760 })), 'File is too large to preview'],
    ['a protected file outside the project', '/etc/shadow', () => work.outside.set('/etc/shadow', new Error('permission denied')), 'permission denied'],
  ])('explains why %s has no preview and closes back to the tree', async (_name, path, prepare, message) => {
    prepare();
    await open(path);
    await vi.waitFor(() => expect(screen.queryByText(message)).not.toBeNull());
    expect(sourceLines()).toEqual([]);
    await click(within(body()!).getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Select a file to preview')).not.toBeNull();
    expect(screen.queryByText(message)).toBeNull();
  });

  it('opens files outside the project by their full path', async () => {
    work.outside.set('/work/shared/lib.ts', { content: 'shared', mime: 'text/plain' });
    work.outside.set('/home/dev/notes.txt', { content: 'home', mime: 'text/plain' });
    await open('/work/shared/./lib.ts');
    expect(sourceLines()).toEqual(['shared']);
    expect(reads()).toEqual([]);
    cleanup();

    await open('~/notes.txt');
    expect(sourceLines()).toEqual(['home']);
  });

  it('opens a full path inside the project as a project file', async () => {
    await open('/work/app/src/../src/util.ts');
    expect(reads()).toEqual(['src/util.ts']);
    expect(sourceLines()).toEqual(['const util = 2;']);
  });

  it('keeps the newest file when an earlier one answers late', async () => {
    const slow = deferred<Awaited<ReturnType<typeof work.api.readFile>>>();
    await mount();
    await click(row('src'));
    vi.mocked(work.api.readFile).mockReturnValueOnce(slow.promise);
    await click(row('src/main.ts'));
    expect(screen.queryByText('Loading…')).not.toBeNull();
    await click(row('src/util.ts'));
    slow.resolve({ path: 'src/main.ts', content: 'late', encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: 4, truncated: false, etag: 'e' });
    await settle(8);
    expect(sourceLines()).toEqual(['const util = 2;']);
  });

  it.each<[name: string, path: string, prepare: () => void]>([
    ['a picture', 'logo.png', () => {}],
    ['the start of a large file', 'huge.log', () => work.files.set('huge.log', tooLarge(99_999_999))],
  ])('keeps showing the next file when %s left behind fails to load', async (_name, path, prepare) => {
    prepare();
    const slow = deferred<never>();
    vi.mocked(work.api.downloadSessionFile).mockReturnValueOnce(slow.promise);
    work.folders.set('.', [entry(path), entry('data.csv')]);
    await mount();
    await click(row(path));
    await click(row('data.csv'));
    slow.reject(new Error('socket closed'));
    await settle(8);
    expect(textOf(body())).toBe('1 name age');
  });

  it('comes back to the file that was open in a conversation', async () => {
    await mount();
    await click(row('data.csv'));
    sessionsStore().activeSessionId = 's2';
    await settle(8);
    expect(screen.queryByText('Select a file to preview')).not.toBeNull();
    sessionsStore().activeSessionId = 's1';
    await settle(8);
    expect(textOf(body())).toBe('1 name age');
  });

  it('leaves the file behind when another conversation is opened', async () => {
    const slow = deferred<Awaited<ReturnType<typeof work.api.readFile>>>();
    vi.mocked(work.api.readFile).mockReturnValueOnce(slow.promise);
    await open('src/main.ts');
    sessionsStore().activeSessionId = 's2';
    await settle(8);
    slow.resolve({ path: 'src/main.ts', content: 'late', encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: 4, truncated: false, etag: 'e' });
    await settle(8);
    expect(sourceLines()).toEqual([]);
    expect(screen.queryByText('Select a file to preview')).not.toBeNull();

    sessionsStore().activeSessionId = 's1';
    await settle(8);
    expect(sourceLines()).toEqual(['const main = 1;']);
  });
});

describe('a file changed by Kimi while it is open', () => {
  let turn = 0;

  function edit(path: string, status: ToolCall['status']): ChatTurn {
    const tool = { id: `edit-${path}`, name: 'Edit', arg: JSON.stringify({ path, old_string: 'a', new_string: 'b' }), status } as ToolCall;
    return { id: `turn-${turn}`, role: 'assistant', no: 1, text: '', tools: [tool], blocks: [{ kind: 'tool', tool }] };
  }

  const refresh = () => button('Refresh') as HTMLButtonElement;

  beforeEach(async () => {
    turn += 1;
    await open('src/main.ts');
    await click(button('Hide file tree'));
  });

  it('offers a refresh once this file was edited, and not for other files', async () => {
    turns.value = [edit('src/util.ts', 'running')];
    await settle();
    turns.value = [edit('src/util.ts', 'ok')];
    await settle();
    expect(refresh().disabled).toBe(true);

    turns.value = [edit('src/main.ts', 'running')];
    await settle();
    expect(refresh().disabled).toBe(true);
    turns.value = [edit('src/main.ts', 'ok')];
    await settle();
    expect(refresh().disabled).toBe(false);

    work.files.set('src/main.ts', { content: 'const main = 3;', mime: 'text/plain' });
    await click(refresh());
    await vi.waitFor(() => expect(sourceLines()).toEqual(['const main = 3;']));
    expect(refresh().disabled).toBe(true);

    const again = edit('src/main.ts', 'ok');
    turns.value = [...turns.value!, { ...again, id: `${again.id}-again` }];
    await settle();
    work.files.set('src/main.ts', { content: 'const main = 4;', mime: 'text/plain' });
    await click(refresh());
    await vi.waitFor(() => expect(sourceLines()).toEqual(['const main = 4;']));
  });

  it('offers a refresh when this file was edited while it was still being read', async () => {
    turns.value = [edit('src/util.ts', 'running')];
    await settle();
    turns.value = [edit('src/util.ts', 'ok')];
    await settle();
    const before = deferred<never>();
    vi.mocked(work.api.readFile).mockReturnValueOnce(before.promise);
    await click(button('Show file tree'));
    await click(row('src'));
    row('src/util.ts').click();
    await click(button('Hide file tree'));
    turns.value = [{ ...edit('src/util.ts', 'running'), id: `later-${turn}` }];
    await settle();
    turns.value = [{ ...edit('src/util.ts', 'ok'), id: `later-${turn}` }];
    await settle();
    before.resolve({ path: 'src/util.ts', encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: 15, truncated: false, etag: 'e1', content: 'const util = 2;' } as never);
    await vi.waitFor(() => expect(sourceLines()).toEqual(['const util = 2;']));
    expect(refresh().disabled).toBe(false);
  });

  it('never calls a plan written in the conversation outdated', async () => {
    cleanup();
    await open('plans/refactor.md', { content: '# Refactor' });
    for (const status of ['running', 'ok'] as const) {
      turns.value = [edit('src/main.ts', status), { ...edit('plans/refactor.md', status), id: `plan-${turn}` }];
      await settle();
    }
    expect(screen.queryByRole('heading', { name: 'Refactor' })).not.toBeNull();
    expect(refresh().disabled).toBe(true);
  });

  it('keeps showing the old text while refreshing and when the refresh fails', async () => {
    turns.value = [edit('src/main.ts', 'running')];
    await settle();
    turns.value = [edit('src/main.ts', 'ok')];
    await settle();
    const answer = deferred<never>();
    vi.mocked(work.api.readFile).mockReturnValueOnce(answer.promise);
    refresh().click();
    await settle(8);
    expect(refresh().disabled).toBe(true);
    expect(sourceLines()).toEqual(['const main = 1;']);

    answer.reject(gone());
    await settle(8);
    expect(sourceLines()).toEqual(['const main = 1;']);
    expect(refresh().disabled).toBe(false);
  });
});

describe('actions for the open file', () => {
  const moreActions = () => screen.getAllByRole('button', { name: 'More actions' }).at(0)!;

  beforeEach(() => {
    localStorage.setItem('kimi-web.file-tree-open', '0');
  });

  it('copies the full path and shows the file in its folder', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await open('src/main.ts');
    await click(button('Copy path'));
    expect(copied.mock.calls).toEqual([['/work/app/src/main.ts']]);
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1400);
    await settle();
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

    copied.mockResolvedValue(false);
    await click(button('Copy path'));
    expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
    await click(button('Reveal'));
    expect(vi.mocked(work.api.revealFile).mock.calls).toEqual([['s1', { path: 'src/main.ts' }]]);
  });

  it('opens its menu under the button', async () => {
    await open('src/main.ts');
    placeButtonsAt({ top: 40, bottom: 64, left: 300, right: 324 });
    await click(moreActions());
    expect(menu().style).toMatchObject({ top: '68px', left: '144px' });
  });

  it('gives Escape back when the file is left with the menu open', async () => {
    await open('src/main.ts');
    await click(moreActions());
    cleanup();
    expect(escapeReachesThePage()).toBe(true);
  });

  it('opens the file at the requested line, copies the shown text and downloads the file', async () => {
    const downloads: string[] = [];
    const onDownload = (event: Event) => {
      const link = event.target as HTMLElement;
      if (!link.matches('a[download]')) return;
      event.preventDefault();
      downloads.push((link as HTMLAnchorElement).href);
    };
    document.addEventListener('click', onDownload);
    work.files.set('package.json', { content: '{"a":1}', mime: 'application/json' });
    await open('package.json', { line: 3 });

    await click(moreActions());
    expect(choices()).toEqual(['Open', 'Copy', 'Download']);
    await choose('Open');
    expect(vi.mocked(work.api.openFile).mock.calls).toEqual([['s1', { path: 'package.json', line: 3 }]]);
    expect(screen.queryByRole('menu')).toBeNull();

    await click(moreActions());
    await choose('Copy');
    expect(copied.mock.calls).toEqual([['{\n  "a": 1\n}']]);
    await click(moreActions());
    await choose('Download');
    document.removeEventListener('click', onDownload);
    expect(downloads).toEqual(['https://kimi.local/s1/download/package.json']);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes the menu without acting on a second click, Escape, a click elsewhere or a resize', async () => {
    await open('src/main.ts');
    const leave: Array<() => void> = [
      () => { pointerDown(moreActions()); moreActions().click(); },
      () => expect(escapeReachesThePage()).toBe(false),
      () => pointerDown(document.body),
      () => window.dispatchEvent(new Event('resize')),
      () => window.dispatchEvent(new Event('blur')),
    ];
    for (const close of leave) {
      await click(moreActions());
      press(menu(), 'a');
      pointerDown(menu());
      await settle();
      expect(choices()).toEqual(['Open', 'Copy', 'Download']);
      close();
      await settle();
      expect(screen.queryByRole('menu')).toBeNull();
      expect(escapeReachesThePage()).toBe(true);
    }
    expect(work.api.openFile).not.toHaveBeenCalled();
    expect(copied).not.toHaveBeenCalled();
  });

  it('offers no text to copy for a picture', async () => {
    work.blobs.set('logo.png', new Blob(['png'], { type: 'image/png' }));
    await open('logo.png');
    await click(moreActions());
    expect(choices()).toEqual(['Open', 'Download']);
  });

  it('reports a file that could not be opened or shown on this computer', async () => {
    const noEditor = new Error('no editor');
    const noFileManager = new Error('no file manager');
    vi.mocked(work.api.openFile).mockRejectedValue(noEditor);
    vi.mocked(work.api.revealFile).mockRejectedValue(noFileManager);
    expectFailure('openFile', noEditor);
    expectFailure('revealFile', noFileManager);
    await open('src/main.ts');
    await click(moreActions());
    await choose('Open');
    await click(button('Reveal'));
    expect(warningsStore().warnings).toHaveLength(2);
  });

  it('follows links and pictures of a Markdown file from its own folder', async () => {
    work.files.set('docs/deep/guide.md', { content: '[util](../../src/util.ts)\n\n![shot](shot.png)', mime: 'text/markdown' });
    await open('docs/deep/guide.md');
    const picture = await vi.waitFor(() => {
      const found = document.querySelector<HTMLImageElement>('img[alt="shot"]');
      expect(found?.src).toBe('https://kimi.local/image?of=docs/deep/shot.png');
      return found!;
    });
    picture.dispatchEvent(new Event('load'));
    await settle();
    await click(document.querySelector<HTMLImageElement>('img[alt="shot"]')!);
    expect(openedImage.mock.calls.map(([payload]) => (payload as { path?: string }).path)).toEqual(['docs/deep/shot.png']);

    await click(button('Link: ../../src/util.ts'));
    expect(reads()).toEqual(['docs/deep/guide.md', 'src/util.ts']);
    expect(sourceLines()).toEqual(['const util = 2;']);
  });

  it.each([['refuses', async () => false], ['throws', async () => { throw new Error('no app'); }]])('says a document could not be opened when the system %s', async (_name, openWithDefaultApp) => {
    const asked = vi.fn(openWithDefaultApp);
    await openSaved('plan.docx', { content: 'UEs=', encoding: 'base64', mime: 'application/zip', isBinary: true }, [[OpenWithDefaultAppKey, asked]]);
    await click(button('Open in default app'));
    expect(asked.mock.calls).toEqual([['/work/app/plan.docx']]);
    expect(warnings()).toEqual(['Could not open the file']);
  });
});

describe('opening the file in another app', () => {
  const caret = () => button('Choose application');

  function apps(...list: Array<{ id: string; label: string; preferred?: boolean }>) {
    return {
      catalog: vi.fn(async () => list),
      icon: (id: string) => (id === 'code' ? 'data:image/png;base64,Y29kZQ==' : ''),
      open: vi.fn(async () => true),
    };
  }

  async function openWith(service: ReturnType<typeof apps>): Promise<void> {
    localStorage.setItem('kimi-web.file-tree-open', '0');
    await open('src/main.ts', { provide: [[OpenInServiceKey, service]] });
  }

  it('opens with the suggested app and remembers another choice while the file is open', async () => {
    const service = apps({ id: 'finder', label: 'Finder' }, { id: 'code', label: 'VS Code', preferred: true }, { id: 'zed', label: 'Zed' });
    await openWith(service);
    expect(service.catalog.mock.calls).toEqual([['file', '/work/app/src/main.ts']]);
    expect(button('Open in VS Code').querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,Y29kZQ==');
    await click(button('Open in VS Code'));
    expect(service.open.mock.calls).toEqual([['code', { path: '/work/app/src/main.ts' }]]);

    await click(caret());
    expect(choices()).toEqual(['Finder', 'VS Code', 'Zed', 'Copy path']);
    await choose('Zed');
    await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(button('Open in Zed').querySelector('img')).toBeNull();
    await click(button('Open in Zed'));
    expect(service.open.mock.calls.slice(1)).toEqual([['zed', { path: '/work/app/src/main.ts' }], ['zed', { path: '/work/app/src/main.ts' }]]);
    expect(screen.queryByRole('button', { name: 'Reveal' })).toBeNull();
  });

  it('closes the list of apps without opening anything', async () => {
    const service = apps({ id: 'code', label: 'VS Code' }, { id: 'zed', label: 'Zed' });
    await openWith(service);
    const leave: Array<() => void> = [
      () => { pointerDown(caret()); caret().click(); },
      () => expect(escapeReachesThePage()).toBe(false),
      () => pointerDown(document.body),
      () => window.dispatchEvent(new Event('resize')),
      () => window.dispatchEvent(new Event('blur')),
    ];
    for (const close of leave) {
      await click(caret());
      press(menu(), 'a');
      pointerDown(menu());
      await settle();
      expect(caret().getAttribute('aria-expanded')).toBe('true');
      close();
      await settle();
      expect(caret().getAttribute('aria-expanded')).toBe('false');
      await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      expect(escapeReachesThePage()).toBe(true);
    }
    expect(service.open).not.toHaveBeenCalled();
  });

  it('lists the apps under the arrow and gives Escape back when the file is left meanwhile', async () => {
    await openWith(apps({ id: 'code', label: 'VS Code' }));
    placeButtonsAt({ top: 40, bottom: 64, left: 300, right: 324 });
    await click(caret());
    expect(menu().style).toMatchObject({ top: '68px', left: '144px' });
    cleanup();
    expect(escapeReachesThePage()).toBe(true);
  });

  it('copies the path from the list, and directly when no app is installed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await openWith(apps({ id: 'code', label: 'VS Code' }));
    await click(caret());
    await choose('Copy path');
    expect(choices()).toEqual(['VS Code', 'Copied']);
    await vi.advanceTimersByTimeAsync(1200);
    await settle();
    expect(choices()).toEqual(['VS Code', 'Copy path']);
    cleanup();

    const service = apps();
    await openWith(service);
    expect(screen.queryByRole('button', { name: 'Choose application' })).toBeNull();
    await click(button('Copy path'));
    expect(copied.mock.calls).toEqual([['/work/app/src/main.ts'], ['/work/app/src/main.ts']]);
    expect(service.open).not.toHaveBeenCalled();
    cleanup();

    copied.mockResolvedValue(false);
    await openWith(apps({ id: 'code', label: 'VS Code' }));
    await click(caret());
    await choose('Copy path');
    expect(choices()).toEqual(['VS Code', 'Copy path']);
  });
});

describe('the plan above the message box', () => {
  const showPlan = async (plan: { plan?: string; path?: string }) => {
    const openFile = vi.fn();
    render(PlanPanel, { plan }, { provide: [[panelApiKey, { openFile }]] as never });
    await settle(8);
    return openFile;
  };

  it('opens a file it mentions and shows where that file is', async () => {
    const openFile = await showPlan({ plan: 'Start with src/main.ts today', path: '/work/plans/refactor.md' });
    await vi.waitFor(() => screen.getByRole('button', { name: 'src/main.ts' }));
    const mention = screen.getByRole('button', { name: 'src/main.ts' });
    expect(mention.title).toBe('/work/app/src/main.ts');
    await click(mention);
    expect(openFile.mock.calls).toEqual([[{ path: '/work/app/src/main.ts', assumed: true }]]);
    expect(screen.queryByText('/work/plans/refactor.md')).toBeNull();
  });

  it('opens its own file when it has no text here', async () => {
    const openFile = await showPlan({ path: '/work/plans/refactor.md' });
    expect(screen.queryByText('No inline content — open it in the side panel:')).not.toBeNull();
    await click(screen.getByText('/work/plans/refactor.md'));
    expect(openFile.mock.calls).toEqual([[{ path: '/work/plans/refactor.md' }]]);
  });
});
