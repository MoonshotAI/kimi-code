// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { resetProjectPanes } from '../../../src/renderer/client/composables';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { MentionProjectFileKey, type ProjectFileMentionTarget } from '../../../src/renderer/client/contracts';
import { warningsStore } from '../../../src/renderer/client/stores';
import {
  atlasProjectFixture,
  createFakeKimiWebApi,
  PROJECT_FIXTURE_ID,
} from '../../../src/renderer/client/testing';
import type { AppProjectOutcomeEntry, KimiWebApi } from '../../../src/renderer/core/api';
import ProjectDetailsPane from '../../../src/renderer/features/projects/ProjectDetailsPane.vue';
import { reloadDetailsViews } from '../../../src/renderer/features/projects/detailsView';

const cleanups: Array<() => void> = [];
let scripted: Partial<KimiWebApi> = {};

const at = (minutes: number): string => new Date(Date.UTC(2026, 11, 20, 10) + minutes * 60_000).toISOString();

const OUTCOME: AppProjectOutcomeEntry[] = [
  { id: 'outcome:summary.md', name: 'summary.md', kind: 'file', path: '/outcome/summary.md', size: 1024, mimeType: 'text/markdown', addedAt: at(60) },
  { id: 'outcome:shot.png', name: 'shot.png', kind: 'file', path: '/outcome/shot.png', size: 2048, mimeType: 'image/png', addedAt: at(50) },
  { id: 'outcome:demo.mp4', name: 'demo.mp4', kind: 'file', path: '/outcome/demo.mp4', size: 4096, mimeType: 'video/mp4', addedAt: at(40) },
  { id: 'outcome:assets', name: 'assets', kind: 'folder', path: '/outcome/assets', addedAt: at(30) },
];

beforeEach(() => {
  scripted = {};
  const api = createFakeKimiWebApi(scripted, { projects: true });
  scripted.getProject = async () => ({
    ...atlasProjectFixture().detail,
    outcome: OUTCOME,
    outputs: [],
  });
  scripted.listProjectFileEntries = async () => [
    { name: 'inside.png', path: 'inside.png', isDirectory: false, mimeType: 'image/png', size: 10, updatedAt: at(1) },
    { name: 'inside.md', path: 'inside.md', isDirectory: false, mimeType: 'text/markdown', size: 10, updatedAt: at(2) },
  ];
  scripted.downloadProjectFile = async (_projectId, fileId) =>
    new Blob(['x'], { type: fileId.endsWith('.mp4') ? 'video/mp4' : 'image/png' });
  setActivePinia(createPinia());
  initClientApi(api);
  localStorage.clear();
  reloadDetailsViews();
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
  document.querySelectorAll('.more-menu').forEach((el) => el.remove());
});

async function mountDetails(props: Record<string, unknown> = {}, mention?: (target: ProjectFileMentionTarget) => Promise<boolean>) {
  const mentionMock = vi.fn(mention ?? (async () => true));
  const host = document.createElement('div');
  document.body.append(host);
  const app: App = createApp({
    render: () => h(ProjectDetailsPane, { projectId: PROJECT_FIXTURE_ID, sessionId: 'session_atlas', ...props }),
  });
  app.use(createPinia());
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(MentionProjectFileKey, mentionMock);
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await vi.waitFor(() => expect(host.querySelector('.files.is-made .file-tile, .files.is-made .file-row')).not.toBeNull());
  return { host, mentionMock };
}

function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

function rowOf(scope: ParentNode, name: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>('.file-row, .file-tile')].find(
    (el) => el.getAttribute('data-hint')?.split('\n')[0] === name,
  );
  if (!found) throw new Error(`No file item "${name}"`);
  return found;
}

async function choose(scope: ParentNode, trigger: string, label: string): Promise<void> {
  button(scope, trigger).click();
  await vi.waitFor(() => button(document.querySelector('.more-menu')!, label).click());
  await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
}

async function openMenuLabels(row: HTMLElement): Promise<string[]> {
  const trigger = button(row, 'More');
  trigger.click();
  await vi.waitFor(() => expect(document.querySelector('.more-menu')).not.toBeNull());
  const labels = [...document.querySelectorAll('.more-menu button')].map((b) => b.textContent?.trim() ?? '');
  trigger.click();
  await vi.waitFor(() => expect(document.querySelector('.more-menu')).toBeNull());
  return labels;
}

it('offers Mention in Outcome, expanded Associated Files and folder item menus, but not on links or missing files', async () => {
  scripted.getProject = async () => ({
    ...atlasProjectFixture().detail,
    outcome: [...OUTCOME, { id: 'outcome:link', name: 'link', kind: 'link' as const, path: 'https://example.com', addedAt: at(20) }],
    outputs: [],
  });
  const { host } = await mountDetails();
  const made = host.querySelector<HTMLElement>('.files.is-made')!;
  expect(await openMenuLabels(rowOf(made, 'shot.png'))).toContain('Mention');

  button(made, 'Show all 5').click();
  await vi.waitFor(() => expect(host.querySelector('.files-body .file-row, .files-body .file-tile')).not.toBeNull());
  expect(await openMenuLabels(rowOf(host, 'assets'))).toContain('Mention');
  expect(await openMenuLabels(rowOf(host, 'link'))).not.toContain('Mention');

  button(host, 'Back to Details').click();
  await vi.waitFor(() => expect(host.querySelector('.files.is-files, .details-scroll')).not.toBeNull());
  const filesSection = host.querySelector<HTMLElement>('.ds.files.is-files') ?? host;
  expect(await openMenuLabels(rowOf(filesSection, 'research'))).toContain('Mention');
});

it('mentions documents and folders by path into the active composer without opening tabs, previews or sending', async () => {
  const opened: unknown[] = [];
  const { host, mentionMock } = await mountDetails({ onPreviewFile: (t: unknown) => opened.push(t) });
  const made = host.querySelector<HTMLElement>('.files.is-made')!;

  await choose(rowOf(made, 'summary.md'), 'More', 'Mention');
  expect(mentionMock).toHaveBeenLastCalledWith({ kind: 'file', path: '/outcome/summary.md' });

  await choose(rowOf(made, 'assets'), 'More', 'Mention');
  expect(mentionMock).toHaveBeenLastCalledWith({ kind: 'folder', path: '/outcome/assets' });
  expect(opened).toEqual([]);
  expect(document.querySelector('[data-testid="outcome-media-lightbox"]')).toBeNull();
});

it('mentions images and videos as composer media Files', async () => {
  const download = vi.spyOn(projectActions(), 'downloadFile');
  const { host, mentionMock } = await mountDetails();

  await choose(rowOf(host.querySelector('.files.is-made')!, 'shot.png'), 'More', 'Mention');
  await vi.waitFor(() => expect(mentionMock).toHaveBeenCalledTimes(1));
  const imageTarget = mentionMock.mock.calls[0]![0];
  expect(imageTarget.kind).toBe('file');
  expect(imageTarget.file?.name).toBe('shot.png');
  expect(imageTarget.file?.type).toBe('image/png');
  expect(imageTarget.path).toBeUndefined();

  await choose(rowOf(host.querySelector('.files.is-made')!, 'demo.mp4'), 'More', 'Mention');
  await vi.waitFor(() => expect(mentionMock).toHaveBeenCalledTimes(2));
  const videoTarget = mentionMock.mock.calls[1]![0];
  expect(videoTarget.file?.name).toBe('demo.mp4');
  expect(videoTarget.file?.type).toBe('video/mp4');
  expect(download).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, 'outcome:demo.mp4', undefined);
});

it('mentions folder entries with their folder fileId and relative path, and mentions associated-file images', async () => {
  const download = vi.spyOn(projectActions(), 'downloadFile');
  const { host, mentionMock } = await mountDetails();

  clickItemRow(host, 'assets');
  await vi.waitFor(() => rowOf(host, 'inside.png'));
  await choose(rowOf(host, 'inside.png'), 'More', 'Mention');
  await vi.waitFor(() => expect(mentionMock).toHaveBeenCalledTimes(1));
  expect(download).toHaveBeenCalledWith(PROJECT_FIXTURE_ID, 'outcome:assets', expect.objectContaining({ path: 'inside.png' }));

  await choose(rowOf(host, 'inside.md'), 'More', 'Mention');
  await vi.waitFor(() => expect(mentionMock).toHaveBeenCalledTimes(2));
  expect(mentionMock.mock.calls[1]![0]).toEqual({ kind: 'file', path: expect.stringMatching(/inside\.md$/) });

  button(host, 'Back to Details').click();
  await vi.waitFor(() => rowOf(host, 'research'));
  clickItemRow(host, 'research');
  await vi.waitFor(() => expect(host.querySelector('.files-crumbs')).not.toBeNull());
  const folderItem = host.querySelector<HTMLElement>('.files-body .file-row, .files-body .file-tile');
  if (folderItem) {
    await choose(folderItem, 'More', 'Mention');
    await vi.waitFor(() => expect(mentionMock).toHaveBeenCalledTimes(3));
  }
});

it('reports a warning instead of mentioning when media download fails', async () => {
  vi.spyOn(projectActions(), 'downloadFile').mockRejectedValue(new Error('disk gone'));
  const { host, mentionMock } = await mountDetails();
  const warnSpy = vi.spyOn(warningsStore(), 'pushWarning');
  await choose(rowOf(host.querySelector('.files.is-made')!, 'shot.png'), 'More', 'Mention');
  await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled());
  expect(mentionMock).not.toHaveBeenCalled();
});

function clickItemRow(host: HTMLElement, name: string): void {
  rowOf(host, name).querySelector<HTMLButtonElement>('.dt-main')!.click();
}
