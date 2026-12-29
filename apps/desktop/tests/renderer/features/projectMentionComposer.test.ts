// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { insertProjectMention, type ProjectMentionHost } from '../../../src/renderer/components/projects/projectMention';
import { usePasteImageAutoMention } from '../../../src/renderer/client/composables';
import { warningsStore } from '../../../src/renderer/client/stores';
import { closeComposer, field, installComposerBrowser, openComposer } from './helpers/composerPage';
import { queryAllByRole, settle, textOf } from './helpers/dom';

beforeEach(() => installComposerBrowser());
afterEach(() => {
  usePasteImageAutoMention().setPasteImageAutoMention(false);
  warningsStore().warnings = [];
  closeComposer();
  vi.restoreAllMocks();
});

type UploadInput = { file: Blob; name?: string };

function fakeUploads() {
  return vi.fn(async (input: UploadInput) => ({ id: `up-${input.name}`, name: input.name ?? 'file', mediaType: input.file.type, size: input.file.size }));
}

it('insertProjectMention routes to the thread host when a thread is expanded and to main otherwise', () => {
  const thread: ProjectMentionHost = { insertPathMention: vi.fn(() => true), addFiles: vi.fn(() => true) };
  const main: ProjectMentionHost = { insertPathMention: vi.fn(() => true), addFiles: vi.fn(() => true) };

  expect(insertProjectMention({ kind: 'file', path: '/out/a.md' }, { useThread: false, thread, main })).toBe(true);
  expect(main.insertPathMention).toHaveBeenCalledWith('/out/a.md', 'file');
  expect(thread.insertPathMention).not.toHaveBeenCalled();

  const file = new File(['x'], 'pic.png', { type: 'image/png' });
  expect(insertProjectMention({ kind: 'file', file }, { useThread: true, thread, main })).toBe(true);
  expect(thread.addFiles).toHaveBeenCalledWith([file]);
  expect(main.addFiles).not.toHaveBeenCalled();

  expect(insertProjectMention({ kind: 'file', path: '/x' }, { useThread: true, thread: null, main })).toBe(false);
});

it('inserts document/folder mentions and image/video attachments into the real main composer draft without sending', async () => {
  const uploadFile = fakeUploads();
  const page = await openComposer({
    workspace: { hostId: undefined },
    api: { uploadFile, getFileBlob: async () => new Blob(['v']), getFileUrl: (id: string) => `/files/${id}` },
  });
  page.composer.fillDraft('Draft kept. ', 'replace');
  await settle();

  page.composer.insertPathMention('/outcome/summary.md', 'file');
  page.composer.insertPathMention('/outcome/assets', 'folder');
  await settle();

  expect(textOf(field())).toContain('Draft kept.');
  expect(textOf(field())).toContain('summary.md');
  expect(textOf(field())).toContain('assets');

  page.composer.addFiles([
    new File(['img'], 'shot.png', { type: 'image/png' }),
    new File(['vid'], 'clip.mp4', { type: 'video/mp4' }),
  ]);
  await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
  await settle();

  expect(textOf(field())).toContain('Draft kept.');
  expect(textOf(field())).toContain('summary.md');
  expect(uploadFile.mock.calls.map(([input]) => input.name)).toEqual(['shot.png', 'clip.mp4']);
  expect(page.on.submit).not.toHaveBeenCalled();
});

it('inserts mentions and media into a real thread-scoped composer draft without sending', async () => {
  const uploadFile = fakeUploads();
  const page = await openComposer({
    sessionId: 'session-main',
    workspace: { hostId: undefined },
    props: {
      variant: 'thread',
      thread: { agentId: 'thread-1', modelId: 'acme/atlas', thinking: 'high', permission: 'yolo', queued: [] },
      draftScopeKey: 'project-thread:session-main:thread-1',
    },
    api: { uploadFile, getFileBlob: async () => new Blob(['v']), getFileUrl: (id: string) => `/files/${id}` },
  });
  page.composer.fillDraft('Thread draft', 'replace');
  await settle();

  page.composer.insertPathMention('/outcome/report.pdf', 'file');
  page.composer.addFiles([new File(['m'], 'demo.mp4', { type: 'video/mp4' })]);
  await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1));
  await settle();

  expect(textOf(field())).toContain('Thread draft');
  expect(textOf(field())).toContain('report.pdf');
  expect(page.on.submit).not.toHaveBeenCalled();
  expect(queryAllByRole(document.body, 'listitem').length).toBeGreaterThan(0);
});
