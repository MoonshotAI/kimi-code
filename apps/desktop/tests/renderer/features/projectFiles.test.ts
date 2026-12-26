// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { warningsStore } from '../../../src/renderer/client/stores';
import { projectPaneState, resetProjectPanes, useConfirmDialog } from '../../../src/renderer/client/composables';
import {
  atlasProjectFixture,
  createFakeKimiWebApi,
  PROJECT_FIXTURE_ID,
  projectFileFixture,
} from '../../../src/renderer/client/testing';
import { createKimiWebApi, DaemonApiError, type AppProjectFile, type AppProjectOutcomeEntry, type KimiWebApi } from '../../../src/renderer/core/api';
import { reloadDetailsViews, useDetailsView } from '../../../src/renderer/features/projects/detailsView';
import { aboutResult, filesInOutcome, formatDay, formatSize, itemOfEntry, itemOfFile, metaOf, previewKind, type FileItem } from '../../../src/renderer/features/projects/fileItems';
import { previewLines } from '../../../src/renderer/features/projects/filePreviews';
import { shortenMiddle } from '../../../src/renderer/features/projects/middleName';
import FileThumb from '../../../src/renderer/features/projects/FileThumb.vue';
import ProjectDetailsPane from '../../../src/renderer/features/projects/ProjectDetailsPane.vue';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

Blob.prototype.text ??= function text(this: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result as string));
    reader.readAsText(this);
  });
};

const SESSION = 'session_atlas';
const cleanups: Array<() => void> = [];
let scripted: Partial<KimiWebApi> = {};
let api: KimiWebApi;
let blobs = 0;

beforeEach(() => {
  scripted = {};
  api = createFakeKimiWebApi(scripted, { projects: true });
  initClientApi(api);
  localStorage.clear();
  reloadDetailsViews();
  URL.createObjectURL = vi.fn(() => `blob:preview-${(blobs += 1)}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  delete (window as { kimiDesktop?: unknown }).kimiDesktop;
  resetProjectPanes();
  projectActions().resetProjects();
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(props: Record<string, unknown> = {}): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID, sessionId: SESSION, ...props }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await vi.waitFor(() => expect(host.querySelector('.files')).not.toBeNull());
  return host;
}

function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

const files = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>('.files')!;
const made = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>('.files.is-made')!;
async function showAll(host: HTMLElement): Promise<HTMLElement> {
  button(host, `Show all ${atlasProjectFixture().detail.files.length}`).click();
  await nextTick();
  return host;
}
const nameOf = (el: Element): string => el.getAttribute('data-hint')?.split('\n')[0] ?? '';
const names = (host: HTMLElement): string[] =>
  [...files(host).querySelectorAll('.file-row, .file-tile')].map(nameOf);
const item = (host: HTMLElement, name: string): HTMLElement => {
  const found = [...files(host).querySelectorAll<HTMLElement>('.file-row, .file-tile')].find((el) => nameOf(el) === name);
  if (!found) throw new Error(`No item "${name}"`);
  return found;
};
const enter = (host: HTMLElement, name: string): void => item(host, name).querySelector<HTMLElement>('.dt-main')!.click();

async function choose(scope: ParentNode, trigger: string, label: string): Promise<void> {
  button(scope, trigger).click();
  await vi.waitFor(() => button(document.querySelector('.more-menu')!, label).click());
  await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
}

async function search(host: HTMLElement, text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('.files-search input')!;
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await nextTick();
}

describe('Associated Files in Details', () => {
  it('shows one row of tiles for what you added and one for what threads made, and then everything in two tabs', async () => {
    const host = await open();
    const detail = atlasProjectFixture().detail;
    expect([...host.querySelectorAll('.ds.files .ds-fold')].map((el) => el.textContent?.replaceAll(/\s+/g, ' ').trim())).toEqual([
      `Associated Files ${detail.files.length}`,
      `Outcome ${detail.outcome!.length}`,
    ]);
    expect(names(host)).toHaveLength(4);
    expect(names(host).slice(0, 3)).toEqual(['research', 'screens', 'old-exports']);
    button(host, `Show all ${detail.files.length}`).click();
    await nextTick();
    expect(names(host)).toHaveLength(detail.files.length);
    button(host, `Outcome${detail.outcome!.length + detail.outputs.length}`).click();
    await nextTick();
    const shown = names(host).map((title) => title.split('\n')[0]);
    expect(shown.slice(0, detail.outcome!.length)).toEqual(detail.outcome!.map((entry) => entry.name));
    expect(shown.toSorted()).toEqual([...detail.outcome!, ...detail.outputs].map((entry) => entry.name).toSorted());
    expect(host.textContent).toContain('Other files in outputs/');
    expect(host.querySelector('[aria-label="Add to Associated Files"]')).toBeNull();
    button(host, 'Back to Details').click();
    await nextTick();
    expect(names(host)).toHaveLength(4);
  });

  it('starts with the gallery and remembers the list for this project and this section only', async () => {
    let host = await open();
    await showAll(host);
    await vi.waitFor(() => expect(item(host, 'library-redesign.png').querySelector('img')?.src).toMatch(/^blob:/));
    button(host, 'Back to Details').click();
    await nextTick();
    button(files(host), 'List').click();
    await nextTick();
    expect(files(host).querySelectorAll('.file-row')).toHaveLength(4);
    expect(made(host).querySelector('.file-tile')).not.toBeNull();
    cleanups.pop()!();
    host = await open();
    expect(files(host).querySelector('.file-tile')).toBeNull();
    expect(made(host).querySelector('.file-row')).toBeNull();
    expect(useDetailsView(() => 'another').viewOf('files')).toBe('gallery');
  });

  it('folds each section by its header and remembers it', async () => {
    let host = await open();
    const fold = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>('.ds-fold')];
    expect(fold().map((el) => el.getAttribute('aria-expanded'))).toEqual(['true', 'true', 'true', 'true', 'true', 'true']);
    for (const index of [1, 2, 5]) fold()[index]!.click();
    await nextTick();
    expect(names(host)).toEqual([]);
    cleanups.pop()!();
    host = await open();
    expect(fold().map((el) => el.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false', 'true', 'true', 'false']);
    fold()[2]!.click();
    await nextTick();
    expect(names(host)).toHaveLength(4);
  });

  it('names the thread that added a result, opens it, and adds the file to Associated Files too', async () => {
    const detail = await api.getProject(PROJECT_FIXTURE_ID);
    const output = detail.outcome![0]!;
    const thread = atlasProjectFixture().threads[0]!;
    scripted.getProject = async () => ({
      ...detail,
      outcome: detail.outcome!.map((entry) => (entry.id === output.id ? { ...entry, threadId: thread.id } : entry)),
    });
    projectActions().setSessionThreads(SESSION, [thread]);
    const add = vi.spyOn(projectActions(), 'addFile').mockResolvedValue(projectFileFixture());
    const host = await open();
    const tile = (): HTMLElement =>
      [...made(host).querySelectorAll<HTMLElement>('.file-tile')].find((el) => nameOf(el) === output.name)!;
    expect(tile().querySelector('.dt-main')!.getAttribute('aria-label')).toContain(`Made by ${thread.title}`);
    expect(tile().querySelector('.file-tile-maker')!.textContent).toBe(thread.title);
    await choose(tile(), 'More', 'Open sub-session');
    expect(projectPaneState(SESSION)).toMatchObject({ threadId: thread.id, view: 'threads' });
    await choose(tile(), 'More', 'Add to Associated Files');
    const { path } = output;
    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, { kind: 'file', path }));
    scripted.getProject = async () => ({ ...detail, files: [...detail.files, projectFileFixture({ id: 'kept', name: output.name, path })] });
    await projectActions().loadProject(PROJECT_FIXTURE_ID, { background: true });
    await nextTick();
    expect([...made(host).querySelectorAll('.file-tile')].map(nameOf)).toContain(output.name);
  });

  it('says about a result what is known: its type and size, who added it, when, and where it comes from', () => {
    const { t } = createKimiI18n({ locale: 'en' }).global;
    const at = '2024-03-05T10:20:00';
    const lines = (entry: Partial<AppProjectOutcomeEntry>) =>
      aboutResult(
        filesInOutcome([{ id: 'outcome:x', name: 'report.md', path: '/o/report.md', kind: 'file', addedAt: at, ...entry }], [{ id: 't1', title: 'Review' }])[0]!,
        (key, named, plural) => t(key, named, plural),
      )!.split('\n');
    expect(lines({ size: 12_288, note: 'The answer', threadId: 't1', copiedFrom: 'docs/report.md', replacedAt: '2024-03-06T08:00:00' })).toEqual([
      'report.md', 'The answer', 'Markdown, 12 KB', 'Made by Review', 'Added: 2024-03-05 10:20', 'Replaced: 2024-03-06 08:00', 'Copied from docs/report.md',
    ]);
    expect(lines({ name: 'site', kind: 'folder', fileCount: 12, size: 3 * 1024 ** 2, threadId: 't1', writtenAsText: true })).toEqual([
      'site', 'Folder, 12 files, 3.0 MB', 'Made by Review', 'Added: 2024-03-05 10:20', 'Written by the sub-session',
    ]);
    expect(lines({ name: 'mine.png' })).toEqual(['mine.png', 'PNG image', 'Added: 2024-03-05 10:20']);
  });

  it('opens a file, and a file inside a folder by its path', async () => {
    const opened: unknown[] = [];
    const host = await open({ onPreviewFile: (target: unknown) => opened.push(target) });
    enter(host, 'architecture.md');
    enter(host, 'research');
    await vi.waitFor(() => item(host, 'figures'));
    enter(host, 'figures');
    await vi.waitFor(() => item(host, 'reading-speed.png'));
    enter(host, 'reading-speed.png');
    expect(opened).toEqual([{ fileId: expect.any(String) }, { fileId: 'f1', path: 'figures/reading-speed.png' }]);
  });

  it('shows the way back out of a deep folder and keeps the place when the pane is opened again', async () => {
    let host = await open();
    enter(host, 'research');
    for (const name of ['survey', 'phones', 'screenshots']) {
      await vi.waitFor(() => enter(host, name));
    }
    await vi.waitFor(() => item(host, 'small-1.png'));
    expect(host.querySelector('.files-crumbs')!.textContent).toMatch(/Associated Files.*….*phones.*screenshots/);
    cleanups.pop()!();
    host = await open();
    await vi.waitFor(() => item(host, 'small-1.png'));
    await choose(host, 'More folders', 'survey');
    await vi.waitFor(() => item(host, 'answers.csv'));
  });

  it('says when a folder is empty or cannot be read', async () => {
    scripted.listProjectFileEntries = async () => [];
    const host = await open();
    enter(host, 'research');
    await vi.waitFor(() => expect(files(host).textContent).toContain('This folder is empty.'));
    scripted.listProjectFileEntries = () => Promise.reject(new Error('gone'));
    button(host, 'Back to Details').click();
    await nextTick();
    enter(host, 'screens');
    await vi.waitFor(() => expect(files(host).textContent).toContain('Couldn’t read this folder.'));
  });

  it('finds names inside folders and says where they are', async () => {
    const host = await open();
    await showAll(host);
    button(host, 'List').click();
    await search(host, 'PHONE');
    await vi.waitFor(() => expect(names(host)).toContain('phone-library.png'));
    expect(files(host).textContent).toContain('4 results');
    expect(item(host, 'phone-two-columns.png').querySelector('mark')?.textContent).toBe('phone');
    expect(item(host, 'phone-two-columns.png').querySelector('small')?.textContent).toBe('research / figures');
    await search(host, 'invoice');
    await vi.waitFor(() => expect(files(host).textContent).toContain('Nothing matches “invoice”. Search looks at names'));
    button(host, 'Clear search').click();
    await nextTick();
    expect(names(host).length).toBeGreaterThan(20);
  });

  it('keeps the search and the open folder when the project changes meanwhile', async () => {
    const host = await open();
    enter(host, 'research');
    await vi.waitFor(() => item(host, 'figures'));
    await search(host, 'phone');
    await vi.waitFor(() => expect(names(host)).toContain('phone-library.png'));
    const list = vi.spyOn(projectActions(), 'loadFolder');
    await projectActions().updateProject(PROJECT_FIXTURE_ID, { description: 'new' });
    await projectActions().loadProject(PROJECT_FIXTURE_ID, { background: true });
    await nextTick();
    expect(host.querySelector<HTMLInputElement>('.files-search input')!.value).toBe('phone');
    expect(list).not.toHaveBeenCalled();
  });

  it('drops the answer to an older search', async () => {
    const answers: Array<() => void> = [];
    scripted.searchProjectFiles = (_id, q) =>
      new Promise((resolve) => {
        answers.push(() =>
          resolve([{ fileId: 'f1', path: `${q}.md`, name: `${q}.md`, isDirectory: false, updatedAt: '2026-12-20T00:00:00Z' }]),
        );
      });
    const host = await open();
    await showAll(host);
    await search(host, 'zebra');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await search(host, 'zebras');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!();
    await vi.waitFor(() => expect(names(host)).toEqual(['zebras.md']));
    answers[0]!();
    await nextTick();
    await nextTick();
    expect(names(host)).toEqual(['zebras.md']);
  });

  it('marks a missing folder and finds it again', async () => {
    const host = await open();
    expect(item(host, 'old-exports').textContent).toContain('Not found');
    button(item(host, 'old-exports'), 'Locate').click();
    await vi.waitFor(() => expect(document.querySelector('.ui-dialog')?.textContent).toContain('Locate “old-exports”'));
    const path = document.querySelector<HTMLInputElement>('.ui-dialog input')!;
    path.value = `${atlasProjectFixture().detail.workspacePath}/exports`;
    path.dispatchEvent(new Event('input'));
    await nextTick();
    button(document.querySelector('.ui-dialog')!, 'Locate').click();
    await vi.waitFor(() => expect(host.textContent).not.toContain('Not found'));
  });

  it('removes a reference at once, but asks before it deletes what a thread made', async () => {
    const remove = vi.spyOn(projectActions(), 'deleteFile');
    const host = await open();
    const { current, settle } = useConfirmDialog();
    await choose(item(host, 'architecture.md'), 'More', 'Remove');
    await vi.waitFor(() => expect(names(host)).not.toContain('architecture.md'));
    expect(current.value).toBeNull();
    const { outcome, outputs } = atlasProjectFixture().detail;
    const [result, output] = [outcome![0]!, outputs[0]!];
    await choose(made(host).querySelector<HTMLElement>(`[data-hint^="${result.name}"]`)!, 'More', 'Delete');
    await vi.waitFor(() => expect(current.value?.message).toContain('A file it was copied from stays'));
    settle(true);
    await vi.waitFor(() => expect(remove).toHaveBeenLastCalledWith(PROJECT_FIXTURE_ID, result.id));
    await vi.waitFor(() => expect(names(host)).not.toContain(result.name));
    button(host, `Show all ${outcome!.length - 1 + outputs.length}`).click();
    await nextTick();
    await choose(item(host, output.name), 'More', 'Delete');
    await vi.waitFor(() => expect(current.value?.title).toBe(`Delete “${output.name}”?`));
    expect(remove).toHaveBeenCalledTimes(2);
    settle(true);
    await vi.waitFor(() => expect(remove).toHaveBeenLastCalledWith(PROJECT_FIXTURE_ID, output.id));
  });
});

describe('previews', () => {
  const picture = itemOfFile(projectFileFixture({ id: 'pic', name: 'chart.png', mimeType: 'image/png' }));

  function thumb(file: FileItem): HTMLElement {
    const host = document.createElement('div');
    const app = createApp({ render: () => h(FileThumb, { projectId: PROJECT_FIXTURE_ID, item: file }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(host);
    cleanups.push(() => app.unmount());
    return host;
  }

  it('asks for pictures and texts with the token, and frees a picture that is gone', async () => {
    const asked: [url: string, authorization: string | null][] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push([new URL(url).pathname, new Headers(init.headers).get('Authorization')]);
      return new Response('# Title');
    });
    initClientApi(createKimiWebApi({
      origin: 'http://daemon.test',
      identity: { clientId: 'web', clientName: 'test', clientVersion: '0.0.0', clientUiMode: 'test' },
      tracer: {},
      credentialStore: { getToken: () => 'secret' },
    } as never));
    const image = thumb(picture);
    expect(image.querySelector('.thumb-loading')).not.toBeNull();
    const text = thumb(itemOfFile(projectFileFixture({ id: 'note', name: 'note.md' })));
    await vi.waitFor(() => expect(image.querySelector('img')).not.toBeNull());
    await vi.waitFor(() => expect(text.textContent).toContain('Title'));
    expect(asked).toEqual(['pic', 'note'].map((id) => [`/api/v1/projects/${PROJECT_FIXTURE_ID}/files/${id}/content`, 'Bearer secret']));
    const url = image.querySelector('img')!.src;
    while (cleanups.length > 0) cleanups.pop()!();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('shows the kind of file only after loading failed', async () => {
    let fail: ((error: Error) => void) | undefined;
    scripted.downloadProjectFile = () => new Promise((_resolve, reject) => { fail = reject; });
    const host = thumb(picture);
    expect(host.querySelector('.thumb-loading')).not.toBeNull();
    expect(host.textContent).toBe('');
    await vi.waitFor(() => expect(fail).toBeDefined());
    fail!(new Error('gone'));
    await vi.waitFor(() => expect(host.textContent).toContain('PNG'));
  });

  it('loads at most four at a time', async () => {
    const answers: Array<() => void> = [];
    scripted.downloadProjectFile = () => new Promise((resolve) => { answers.push(() => resolve(new Blob(['x']))); });
    const hosts = Array.from({ length: 6 }, () => thumb(picture));
    await nextTick();
    expect(answers).toHaveLength(4);
    answers[0]!();
    await vi.waitFor(() => expect(answers).toHaveLength(5));
    for (let index = 1; index < 6; index += 1) {
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(index));
      answers[index]!();
    }
    await vi.waitFor(() => expect(hosts.every((host) => host.querySelector('img') !== null)).toBe(true));
  });
});

describe('adding files', () => {
  function transfer(entries: { path: string; folder?: boolean }[], text: Record<string, string> = {}): DataTransfer {
    const list = entries.map(({ path, folder }) => {
      const file = Object.assign(new File(['x'], path.split('/').pop()!), { fixturePath: path });
      return { kind: 'file', type: '', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: folder === true }) };
    });
    return {
      types: entries.length > 0 ? ['Files'] : Object.keys(text),
      items: list,
      files: list.map((entry) => entry.getAsFile()),
      getData: (type: string) => text[type] ?? '',
    } as unknown as DataTransfer;
  }

  function drag(target: HTMLElement, type: string, dataTransfer: DataTransfer): void {
    target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));
  }

  async function drop(host: HTMLElement, data: DataTransfer): Promise<void> {
    drag(files(host), 'dragenter', data);
    await nextTick();
    expect(files(host).textContent).toContain('Drop to add to Associated Files');
    drag(files(host), 'drop', data);
    await nextTick();
    expect(files(host).textContent).not.toContain('Drop to add');
  }

  function desktop(picked: string[] = []): void {
    (window as { kimiDesktop?: unknown }).kimiDesktop = {
      getPathForFile: (file: File & { fixturePath?: string }) => file.fixturePath ?? null,
      showOpenDialog: async () => ({ canceled: picked.length === 0, filePaths: picked }),
    };
  }

  const inside = (name: string): string => `${atlasProjectFixture().detail.workspacePath}/${name}`;

  it('adds dropped files and folders by reference', async () => {
    desktop();
    const add = vi.spyOn(projectActions(), 'addFile');
    const host = await open();
    await drop(host, transfer([{ path: inside('notes.md') }, { path: inside('papers'), folder: true }]));
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(2));
    expect(add.mock.calls.map((call) => call[1])).toEqual([
      { kind: 'folder', path: inside('papers') },
      { kind: 'file', path: inside('notes.md') },
    ]);
  });

  it('takes its drop hint away when the drag ends without a drop', async () => {
    const host = await open();
    drag(files(host), 'dragenter', transfer([{ path: inside('notes.md') }]));
    await nextTick();
    expect(files(host).textContent).toContain('Drop to add');
    document.dispatchEvent(new Event('pointermove'));
    await nextTick();
    expect(files(host).textContent).not.toContain('Drop to add');
  });

  it('asks once before it adds things from outside the project folder', async () => {
    desktop();
    const add = vi.spyOn(projectActions(), 'addFile');
    const grant = vi.spyOn(projectActions(), 'grantFileAccess');
    const host = await open();
    const { current, settle } = useConfirmDialog();
    await drop(host, transfer([{ path: '/other/a.md' }, { path: '/other/b.md' }]));
    await vi.waitFor(() => expect(current.value?.title).toBe('Let this project read them?'));
    expect(add).not.toHaveBeenCalled();
    settle(false);
    await nextTick();
    expect(grant).not.toHaveBeenCalled();
    await drop(host, transfer([{ path: '/other/a.md' }]));
    await vi.waitFor(() => expect(current.value?.message).toContain('/other/a.md'));
    settle(true);
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(grant).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, '/other/a.md');
  });

  it('says that a file is too large to upload, and still adds the others', async () => {
    const push = vi.spyOn(warningsStore(), 'pushWarning');
    const upload = vi.spyOn(projectActions(), 'uploadFile').mockImplementation(async (_id, { name }) => {
      if (name !== 'video.mov') return projectFileFixture({ name });
      throw new DaemonApiError({ code: 41301, msg: 'too large', requestId: 'r', details: { limit_bytes: 100 * 1024 ** 2 } });
    });
    const host = await open();
    await drop(host, transfer([{ path: 'video.mov' }, { path: 'a.md' }]));
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(push.mock.calls.map(([warning]) => warning.title)).toEqual([
      expect.stringMatching(/“video\.mov” is larger than 100 MB\..*path/),
    ]);
  });

  it('adds a dropped link as a link', async () => {
    const add = vi.spyOn(projectActions(), 'addFile');
    const host = await open();
    await drop(host, transfer([], { 'text/uri-list': 'https://example.com/a', 'text/plain': 'https://example.com/a' }));
    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, { kind: 'link', url: 'https://example.com/a' }));
  });

  it('opens the system dialog for files, and a form for a link', async () => {
    desktop([inside('a.md')]);
    const add = vi.spyOn(projectActions(), 'addFile');
    const host = await open();
    await choose(host, 'Add to Associated Files', 'Files');
    await vi.waitFor(() => expect(add).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, { kind: 'file', path: inside('a.md') }));

    await choose(host, 'Add to Associated Files', 'Link');
    await vi.waitFor(() => expect(document.querySelector('.ui-dialog')?.textContent).toContain('Add a link'));
    const dialog = document.querySelector<HTMLElement>('.ui-dialog')!;
    const address = dialog.querySelector<HTMLInputElement>('input')!;
    address.value = 'ftp://x';
    address.dispatchEvent(new Event('input'));
    await nextTick();
    expect(dialog.textContent).toContain('A link starts with');
    expect(button(dialog, 'Add').disabled).toBe(true);
    address.value = 'https://ci.example.com';
    address.dispatchEvent(new Event('input'));
    await nextTick();
    button(dialog, 'Add').click();
    await vi.waitFor(() => expect(add).toHaveBeenLastCalledWith(PROJECT_FIXTURE_ID, { kind: 'link', url: 'https://ci.example.com' }));
    await vi.waitFor(() => expect(document.querySelector('.ui-dialog')).toBeNull());
  });
});

describe('how a file is shown', () => {
  const wide = (text: string): number =>
    Array.from(text).reduce((sum, letter) => sum + (letter.codePointAt(0)! > 0x2e80 ? 13 : 7), 0);

  it('shortens the middle of a long name and keeps its end', () => {
    expect(shortenMiddle('notes.md', 200, wide)).toBe('notes.md');
    const short = shortenMiddle('screenshot-2026-12-16-library-with-long-titles.png', 130, wide);
    expect(short).toMatch(/^screens.*…tles\.png$/);
    expect(wide(short)).toBeLessThanOrEqual(130);
    const chinese = shortenMiddle('关于已删除的资料库在回收站中保留多长时间的决定.md', 130, wide);
    expect(chinese).toMatch(/^关于.*…间的决定\.md$/);
    expect(wide(chinese)).toBeLessThanOrEqual(130);
    expect(shortenMiddle('👩‍👩‍👧‍👦👩‍👩‍👧‍👦👩‍👩‍👧‍👦', 20, wide)).toBe('…');
  });

  const file = (overrides: Partial<AppProjectFile>) => itemOfFile(projectFileFixture(overrides));

  it('picks a preview that fits the file', () => {
    const kinds = (['a.png', 'a.pdf', 'a.md', 'a.ts', 'a.zip', 'LICENSE'] as const).map((name) =>
      previewKind(file({ name, kind: 'file', size: 10 })),
    );
    expect(kinds).toEqual(['image', 'pdf', 'prose', 'code', 'none', 'code']);
    expect(previewKind(file({ kind: 'folder', name: 'x', missing: true }))).toBe('missing');
    expect(previewLines('# A\n\nb', true)).toEqual([
      { text: 'A', heading: true },
      { text: 'b', heading: false },
    ]);
  });

  it('writes sizes, counts and days', () => {
    const t = (key: string, _named: Record<string, unknown>, plural: number): string => `${key.split('.').pop()} ${plural}`;
    expect([1, 12 * 1024, 2.4 * 1024 ** 2, 48 * 1024 ** 2].map(formatSize)).toEqual(['1 KB', '12 KB', '2.4 MB', '48 MB']);
    expect(metaOf(file({ kind: 'folder', name: 'x', childCount: 12 }), t)).toBe('count 12');
    expect(metaOf(file({ kind: 'folder', name: 'x', childCount: 10000 }), t)).toBe('manyCount 10000');
    const now = new Date('2026-12-24T12:00:00');
    expect(formatDay('2026-12-24T01:00:00', 'en', 'Today', now)).toBe('Today');
    expect(formatDay('2026-12-18T01:00:00', 'en', 'Today', now)).toBe('Dec 18');
    expect(formatDay('2026-12-18T01:00:00', 'zh', '今天', now)).toBe('12月18日');
    expect(formatDay('2025-03-01T01:00:00', 'en', 'Today', now)).toBe('Mar 2025');
  });

  it('knows where a file inside a folder is on disk', () => {
    const entry = { name: 'b.md', path: 'a/b.md', isDirectory: false, updatedAt: '2026-12-20T00:00:00Z' };
    const root = (path: string) => projectFileFixture({ kind: 'folder', path });
    expect(itemOfEntry('f', root('/x/docs/'), entry).target).toBe('/x/docs/a/b.md');
    expect(itemOfEntry('f', root('C:\\docs'), entry).target).toBe('C:\\docs\\a\\b.md');
  });
});
