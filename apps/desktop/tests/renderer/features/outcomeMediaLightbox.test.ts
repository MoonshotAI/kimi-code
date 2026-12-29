// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { resetProjectPanes } from '../../../src/renderer/client/composables';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import {
  atlasProjectFixture,
  createFakeKimiWebApi,
  PROJECT_FIXTURE_ID,
} from '../../../src/renderer/client/testing';
import type { AppProjectOutcomeEntry, KimiWebApi } from '../../../src/renderer/core/api';
import ProjectDetailsPane from '../../../src/renderer/features/projects/ProjectDetailsPane.vue';
import { mediaKind } from '../../../src/renderer/features/projects/fileItems';
import { reloadDetailsViews } from '../../../src/renderer/features/projects/detailsView';

const cleanups: Array<() => void> = [];
let scripted: Partial<KimiWebApi> = {};
let api: KimiWebApi;
let blobs = 0;
let pauseSpy: ReturnType<typeof vi.spyOn>;

const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

function entry(
  name: string,
  kind: 'file' | 'folder',
  addedAt: string,
  mimeType?: string,
): AppProjectOutcomeEntry {
  return {
    id: `outcome:${name}`,
    name,
    kind,
    path: `/home/projects/atlas/outcome/${name}`,
    addedAt,
    size: 1024,
    ...(mimeType === undefined ? {} : { mimeType }),
  };
}

const MIXED_OUTCOME: AppProjectOutcomeEntry[] = [
  entry('doc-intro.md', 'file', at(60), 'text/markdown'),
  entry('first.png', 'file', at(50), 'image/png'),
  entry('notes.md', 'file', at(40), 'text/markdown'),
  entry('clip.mp4', 'file', at(30), 'video/mp4'),
  entry('bundle', 'folder', at(20)),
  entry('second.webp', 'file', at(10), 'image/webp'),
];

beforeEach(() => {
  scripted = {};
  api = createFakeKimiWebApi(scripted, { projects: true });
  scripted.getProject = async () => ({
    ...atlasProjectFixture().detail,
    outcome: MIXED_OUTCOME,
    outputs: [],
  });
  scripted.downloadProjectFile = async () => new Blob(['bytes'], { type: 'application/octet-stream' });
  initClientApi(api);
  localStorage.clear();
  reloadDetailsViews();
  blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:outcome-${(blobs += 1)}`);
  URL.revokeObjectURL = vi.fn();
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  resetProjectPanes();
  projectActions().resetProjects();
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.querySelectorAll('[data-testid="outcome-media-lightbox"]').forEach((el) => el.remove());
});

async function open(props: Record<string, unknown> = {}): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const app: App = createApp({
    render: () => h(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID, sessionId: 'session_atlas', ...props }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await vi.waitFor(() => expect(host.querySelector('.files.is-made .file-tile, .files.is-made .file-row')).not.toBeNull());
  return host;
}

function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

function rowNamed(scope: ParentNode, name: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>('.file-row, .file-tile')].find(
    (el) => el.getAttribute('data-hint')?.split('\n')[0] === name,
  );
  if (!found) throw new Error(`No file item "${name}"`);
  return found;
}

function clickItem(scope: ParentNode, name: string): void {
  rowNamed(scope, name).querySelector<HTMLButtonElement>('.dt-main')!.click();
}

const lightbox = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="outcome-media-lightbox"]');
const caption = (): string => lightbox()?.querySelector('.outcome-lightbox-name')?.textContent ?? '';
const counter = (): string | null => lightbox()?.querySelector('.outcome-lightbox-counter')?.textContent?.trim() ?? null;
const prevButton = (): HTMLButtonElement | null => lightbox()?.querySelector<HTMLButtonElement>('.outcome-lightbox-nav.is-prev') ?? null;
const nextButton = (): HTMLButtonElement | null => lightbox()?.querySelector<HTMLButtonElement>('.outcome-lightbox-nav.is-next') ?? null;

async function key(keyName: string): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }));
  await nextTick();
}

async function waitCaption(name: string): Promise<void> {
  await vi.waitFor(() => {
    expect(caption()).toBe(name);
    expect(lightbox()?.querySelector('.outcome-lightbox-media, .outcome-lightbox-error')).toBeTruthy();
  });
}

it('opens an outcome picture in a lightbox on click instead of emitting a tab preview, and skips non-media in display order', async () => {
  const opened: unknown[] = [];
  const host = await open({ onPreviewFile: (target: unknown) => opened.push(target) });
  const made = host.querySelector<HTMLElement>('.files.is-made')!;

  vi.mocked(URL.createObjectURL).mockClear();
  vi.mocked(URL.revokeObjectURL).mockClear();
  clickItem(made, 'first.png');
  await waitCaption('first.png');
  expect(opened).toEqual([]);
  expect(lightbox()?.getAttribute('role')).toBe('dialog');
  expect(counter()).toBe('1 / 2');
  expect(prevButton()?.disabled).toBe(true);
  expect(nextButton()?.disabled).toBe(false);

  nextButton()!.click();
  await waitCaption('clip.mp4');
  expect(lightbox()?.querySelector('video')?.getAttribute('src')).toMatch(/^blob:/);
  expect(counter()).toBe('2 / 2');
  expect(nextButton()?.disabled).toBe(true);

  nextButton()!.click();
  await nextTick();
  expect(caption()).toBe('clip.mp4');

  await key('ArrowLeft');
  await waitCaption('first.png');
  expect(pauseSpy).toHaveBeenCalled();
  await key('ArrowLeft');
  await nextTick();
  expect(caption()).toBe('first.png');

  await key('Escape');
  await vi.waitFor(() => expect(lightbox()).toBeNull());
  const createdUrls = new Set(vi.mocked(URL.createObjectURL).mock.results.map((r) => r.value));
  for (const url of createdUrls) expect(URL.revokeObjectURL).toHaveBeenCalledWith(url);
  expect(opened).toEqual([]);
});

it('navigates all outcome media in the full Outcome list order, wrapping none and stopping video playback', async () => {
  const opened: unknown[] = [];
  const host = await open({ onPreviewFile: (target: unknown) => opened.push(target) });
  const made = host.querySelector<HTMLElement>('.files.is-made')!;
  button(made, 'Show all 6').click();
  await vi.waitFor(() => expect(host.querySelector('.files-body .file-row, .files-body .file-tile')).not.toBeNull());

  clickItem(host, 'second.webp');
  await waitCaption('second.webp');
  expect(counter()).toBe('3 / 3');
  expect(nextButton()?.disabled).toBe(true);

  await key('ArrowLeft');
  await waitCaption('clip.mp4');
  pauseSpy.mockClear();
  await key('ArrowLeft');
  await waitCaption('first.png');
  expect(pauseSpy).toHaveBeenCalledTimes(1);
  expect(counter()).toBe('1 / 3');

  button(document.body, 'Close (Esc)').click();
  await vi.waitFor(() => expect(lightbox()).toBeNull());
  expect(opened).toEqual([]);
});

it('keeps ordinary documents in Outcome and images outside Outcome on the regular file preview path', async () => {
  const opened: unknown[] = [];
  const host = await open({ onPreviewFile: (target: unknown) => opened.push(target) });
  const made = host.querySelector<HTMLElement>('.files.is-made')!;
  clickItem(made, 'notes.md');
  expect(lightbox()).toBeNull();
  expect(opened).toHaveLength(1);

  button(host, `Show all ${atlasProjectFixture().detail.files.length}`).click();
  await vi.waitFor(() => expect(host.querySelector('.file-row, .file-tile')).not.toBeNull());
  clickItem(host, 'app-icon.png');
  expect(lightbox()).toBeNull();
  expect(opened).toHaveLength(2);
});

it('opens outcome folder media in the lightbox with sibling order and relative paths, leaving documents alone', async () => {
  const single = entry('folder.png', 'file', at(5), 'image/png');
  scripted.getProject = async () => ({
    ...atlasProjectFixture().detail,
    outcome: [entry('site', 'folder', at(30)), single],
    outputs: [],
  });
  scripted.listProjectFileEntries = async () => [
    { name: 'a.png', path: 'a.png', isDirectory: false, mimeType: 'image/png', size: 10, updatedAt: at(1) },
    { name: 'readme.md', path: 'readme.md', isDirectory: false, mimeType: 'text/markdown', size: 10, updatedAt: at(2) },
    { name: 'b.mp4', path: 'b.mp4', isDirectory: false, mimeType: 'video/mp4', size: 10, updatedAt: at(3) },
  ];
  const download = vi.spyOn(projectActions(), 'downloadFile').mockResolvedValue(new Blob(['x']));

  const opened: unknown[] = [];
  const host = await open({ onPreviewFile: (target: unknown) => opened.push(target) });
  await vi.waitFor(() => expect(rowNamed(host.querySelector('.files.is-made')!, 'site')).toBeTruthy());
  clickItem(host.querySelector('.files.is-made')!, 'site');
  await vi.waitFor(() => rowNamed(host, 'a.png'));

  clickItem(host, 'a.png');
  await waitCaption('a.png');
  expect(counter()).toBe('1 / 2');
  expect(download).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, single.id.replace(single.name, 'site'), expect.objectContaining({ path: 'a.png' }));

  await key('ArrowRight');
  await waitCaption('b.mp4');
  expect(counter()).toBe('2 / 2');
  await key('Escape');
  await vi.waitFor(() => expect(lightbox()).toBeNull());

  clickItem(host, 'readme.md');
  expect(lightbox()).toBeNull();
  expect(opened).toContainEqual({ fileId: 'outcome:site', path: 'readme.md' });
});

it('hides navigation for a single outcome video and pauses and closes it on Esc', async () => {
  scripted.getProject = async () => ({
    ...atlasProjectFixture().detail,
    outcome: [entry('demo.mp4', 'file', at(5), 'video/mp4'), entry('readme.md', 'file', at(6), 'text/markdown')],
    outputs: [],
  });
  const host = await open();
  clickItem(host.querySelector('.files.is-made')!, 'demo.mp4');
  await vi.waitFor(() => expect(lightbox()?.querySelector('video')).toBeTruthy());
  expect(prevButton()).toBeNull();
  expect(nextButton()).toBeNull();
  expect(counter()).toBeNull();

  await key('ArrowRight');
  await key('ArrowLeft');
  expect(caption()).toBe('demo.mp4');

  await key('Escape');
  await vi.waitFor(() => expect(lightbox()).toBeNull());
  expect(pauseSpy).toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalled();
});

it('shows an inline error when media content cannot be read and still closes cleanly', async () => {
  vi.spyOn(projectActions(), 'downloadFile').mockRejectedValue(new Error('gone'));
  const host = await open();
  clickItem(host.querySelector('.files.is-made')!, 'first.png');
  await vi.waitFor(() => expect(lightbox()?.querySelector('.outcome-lightbox-error')).toBeTruthy());
  expect(lightbox()?.querySelector('.outcome-lightbox-error')?.textContent).toBe('Unable to read this file');
  await key('Escape');
  await vi.waitFor(() => expect(lightbox()).toBeNull());
});

it('classifies supported image and video files for the outcome lightbox', () => {
  expect(mediaKind({ kind: 'file', name: 'shot.PNG', mimeType: undefined })).toBe('image');
  expect(mediaKind({ kind: 'file', name: 'clip', mimeType: 'video/mp4' })).toBe('video');
  expect(mediaKind({ kind: 'file', name: 'clip.mov' })).toBe('video');
  expect(mediaKind({ kind: 'file', name: 'notes.md', mimeType: 'text/markdown' })).toBeUndefined();
  expect(mediaKind({ kind: 'folder', name: 'pics.png' })).toBeUndefined();
  expect(mediaKind({ kind: 'file', name: 'gone.png', missing: true })).toBeUndefined();
});
