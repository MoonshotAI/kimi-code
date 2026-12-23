// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TurnAttachment } from '../../../src/renderer/core/client/types';
import { serializeAttachment } from '../../../src/renderer/editor/model';
import ComposerText from '../../../src/renderer/editor/transcript/ComposerText.vue';
import { startMentionTooltip } from '../../../src/renderer/editor/transcript/mentionTooltip';
import { mountLinkCard } from '../../../src/renderer/features/composer/linkCard';
import LinkCardHost from '../../../src/renderer/features/composer/LinkCardHost.vue';
import { closeComposer, dropFiles, field, installComposerBrowser, openComposer, pasteFiles, pressKey } from './helpers/composerPage';
import { getAllByRole, getByRole, getByText, msg, nextMillisecond, queryAllByRole, render, screen, settle, textOf, typeInto } from './helpers/dom';

type Upload = Parameters<NonNullable<NonNullable<NonNullable<Parameters<typeof openComposer>[0]>['api']>['uploadFile']>>[0];
type Stored = { id: string; name: string; mediaType: string; size: number };

let stop: (() => void) | undefined;
let pointer = 100;
const openAttachment = vi.fn();

beforeEach(() => {
  installComposerBrowser();
  openAttachment.mockReset();
  stop = startMentionTooltip({
    openAttachment,
    mountLinkCard,
    copyPathLabel: () => msg('mention.copyPath'),
    mediaFullscreenLabel: () => msg('mention.viewFullscreen'),
    mediaPreviewStateLabel: () => msg('mention.mediaPreviewUnavailable'),
    mediaUploadStateLabel: (state) => msg({ uploading: 'mention.stateUploading', uploaded: 'mention.stateUploaded', failed: 'mention.stateUploadFailed' }[state]),
    attachmentErrorLabel: (error) => (error === 'upload-failed' ? msg('mention.attachmentUploadFailed') : undefined),
  });
});

afterEach(() => {
  stop?.();
  closeComposer();
  vi.useRealTimers();
});

const card = () => document.querySelector<HTMLElement>('[role="tooltip"]:not([inert])');
const pill = (name: string) => getByText(field(), name).closest<HTMLElement>('[data-attachment-id]')!;
const image = (name: string) => new File([name], name, { type: 'image/png' });

function move(target: Element): void {
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: (pointer += 7), clientY: 300 }));
}

async function hover(target: HTMLElement): Promise<void> {
  move(document.body);
  move(document.body);
  move(target);
  await vi.advanceTimersByTimeAsync(150);
}

async function openWithTwoPictures() {
  const uploads = new Map<string, { input: Upload; finish: (result: Stored) => void; fail: (error: Error) => void }>();
  const uploadFile = vi.fn((input: Upload) => new Promise<Stored>((finish, fail) => { uploads.set(input.name!, { input, finish, fail }); }));
  const page = await openComposer({ api: { uploadFile, getFileUrl: (id) => `/files/${id}` } });
  await page.type('compare ');
  await dropFiles([image('a.png'), image('b.png')]);
  for (const name of ['Image 1', 'Image 2']) {
    screen.getByRole('button', { name: msg('composer.mentionNamed', { name }) }).click();
    await settle();
  }
  vi.useFakeTimers();
  const finish = (name: string) => uploads.get(name)!.finish({ id: `id-${name}`, name, mediaType: 'image/png', size: name.length });
  return { page, uploads, finish };
}

it('follows the upload of the picture under the pointer from start to finish', async () => {
  const { uploads, finish } = await openWithTwoPictures();
  await hover(pill('Image 2'));
  expect(textOf(card())).toMatch(new RegExp(`^b\\.png · 5 B ${msg('mention.stateUploading')} `));
  const picture = card()!.querySelector('img');
  const spinning = () => card()!.querySelector('.mention-tip-media-spin') !== null;
  const ring = () => card()!.querySelector('[stroke-dasharray]')?.getAttribute('stroke-dasharray');
  uploads.get('b.png')!.input.onProgress!(0, 0);
  await vi.advanceTimersByTimeAsync(500);
  expect(textOf(card())).not.toContain('%');
  expect([spinning(), ring()]).toEqual([true, undefined]);
  uploads.get('b.png')!.input.onProgress!(45, 100);
  uploads.get('a.png')!.input.onProgress!(90, 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(textOf(card())).toContain(`${msg('mention.stateUploading')} 45%`);
  expect([spinning(), ring()]).toEqual([false, '18.4 40.84']);
  uploads.get('b.png')!.input.onProgress!(80, 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(textOf(card())).toContain(`${msg('mention.stateUploading')} 80%`);
  expect(ring()).toBe('32.7 40.84');
  expect(card()!.querySelector('img')).toBe(picture);
  finish('b.png');
  await settle();
  expect(textOf(card())).toContain(msg('mention.stateUploaded'));
  expect(textOf(card())).not.toContain('80%');
  expect([spinning(), ring()]).toEqual([false, undefined]);

  await hover(pill('Image 1'));
  expect(textOf(card())).toContain(`${msg('mention.stateUploading')} 90%`);
  uploads.get('a.png')!.fail(new Error('disk is full'));
  await settle();
  expect(textOf(card())).toContain(msg('mention.attachmentUploadFailed'));
  expect(textOf(card())).toContain(msg('mention.stateUploadFailed'));
});

it('says on the card of a document that its upload failed, and only then', async () => {
  const uploadFile = vi.fn(async ({ file, name = '' }: Upload): Promise<Stored> => {
    if (name === 'broken.txt') throw new Error('disk is full');
    return { id: `id-${name}`, name, mediaType: file.type, size: file.size };
  });
  await openComposer({ api: { uploadFile } });
  await dropFiles(['fine.txt', 'broken.txt'].map((name) => new File([name], name, { type: 'text/plain' })));
  vi.useFakeTimers();
  await hover(pill('fine.txt'));
  expect(textOf(card())).toContain('fine.txt · 8 B');
  expect(textOf(card())).not.toContain(msg('mention.attachmentUploadFailed'));
  await hover(pill('broken.txt'));
  expect(textOf(card())).toContain('broken.txt · 10 B');
  expect(textOf(card())).toContain(msg('mention.attachmentUploadFailed'));
});

it('shows where on the disk a document of the message comes from', async () => {
  vi.stubGlobal('kimiDesktop', { getPathForFile: (file: File) => `/acme/docs/${file.name}` });
  await openComposer({ api: { uploadFile: async ({ file, name = '' }) => ({ id: `id-${name}`, name, mediaType: file.type, size: file.size }) } });
  await dropFiles(['plan.txt', 'notes.txt'].map((name) => new File([name], name, { type: 'text/plain' })));
  vi.useFakeTimers();
  await hover(pill('plan.txt'));
  expect(card()!.textContent).toBe('/acme/docs/plan.txt');
  await hover(pill('notes.txt'));
  expect(card()!.textContent).toBe('/acme/docs/notes.txt');
});

it('keeps the link form open until the new words are saved into the message', async () => {
  render(LinkCardHost);
  const page = await openComposer();
  await pasteFiles([], field(), { 'text/plain': 'https://example.com/docs' });
  expect(page.text().trim()).toBe('[https://example.com/docs](https://example.com/docs)');
  field().querySelector<HTMLElement>('[data-link-href]')!.click();
  await settle();
  await nextMillisecond();
  getByRole(screen.getByRole('dialog'), 'button', { name: msg('composer.linkEditTitle') }).click();
  await settle();
  await nextMillisecond();
  const [words] = getAllByRole(screen.getByRole('dialog'), 'textbox') as HTMLInputElement[];
  expect(document.activeElement).toBe(words);
  typeInto(words!, 'Acme handbook');
  words!.blur();
  await settle();
  getByRole(screen.getByRole('dialog'), 'button', { name: msg('composer.linkEditSave') }).click();
  await settle();
  expect(queryAllByRole(document.body, 'dialog').filter((dialog) => !dialog.hasAttribute('inert'))).toHaveLength(0);
  expect(page.text().trim()).toBe('[Acme handbook](https://example.com/docs)');
});

it('keeps a clip of a sent message playing while a file is uploaded with the next message', async () => {
  const uploads: Upload[] = [];
  const page = await openComposer({ api: { uploadFile: (input) => new Promise<Stored>(() => { uploads.push(input); }), getSessionMediaBlob: () => new Promise(() => {}), getFileUrl: (id) => `/files/${id}` } });
  const clip: TurnAttachment = { kind: 'video', url: '/files/f_demo', fileId: 'f_demo', sessionId: page.sessionId, name: 'demo.mp4', mediaType: 'video/mp4' };
  const sent = render(ComposerText, { text: serializeAttachment({ attId: 'm1', name: 'demo.mp4', kind: 'video' }), attachments: [clip] }).host.firstElementChild!;
  const copied = new Map<string, string>();
  const clipboardData = { getData: (type: string) => copied.get(type) ?? '', setData: (type: string, value: string) => { copied.set(type, value); }, items: [], files: [] };
  window.getSelection()!.selectAllChildren(sent);
  sent.dispatchEvent(Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData }));
  await pasteFiles([], field(), Object.fromEntries(copied));
  expect(field().querySelectorAll('[data-attachment-id]')).toHaveLength(1);

  vi.useFakeTimers();
  await hover(sent.querySelector<HTMLElement>('[data-attachment-id]')!);
  const playing = card()!.querySelector('video')!;
  expect(playing.src).toContain('/files/f_demo');
  await dropFiles([new File(['n'], 'notes.txt', { type: 'text/plain' })]);
  uploads[0]!.onProgress!(45, 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(card()!.querySelector('video')).toBe(playing);
});

it('shows a quote in the message with its source and its comment', async () => {
  const page = await openComposer();
  page.composer.insertQuote('const a = 1;', 'Rename this', 'src/main.ts');
  page.composer.insertQuote('Second passage of the answer, too long for a label');
  await settle();
  vi.useFakeTimers();
  const quote = (start: string) => getByText(field(), (text) => text.startsWith(start)).closest<HTMLElement>('[data-quote-text]')!;
  expect(textOf(quote('const a'))).toBe('const a = 1; Rename this');
  expect(quote('const a').querySelector('svg')).not.toBeNull();
  expect(textOf(quote('Second'))).toMatch(/^Second.*…$/);
  await hover(quote('const a'));
  expect(textOf(card())).toMatch(/^src\/main\.ts .*const a = 1;.*Rename this$/);
  await hover(quote('Second'));
  expect(textOf(card())).toContain('Second passage of the answer, too long for a label');
  expect(textOf(card())).not.toContain('Rename this');
});

it('shows the picture of the reference under the pointer full screen', async () => {
  const { finish } = await openWithTwoPictures();
  finish('a.png');
  finish('b.png');
  await settle();
  const thumbnails = ['a.png', 'b.png'].map((name) => screen.getByRole('button', { name }).querySelector('img')!.src);
  await hover(pill('Image 2'));
  expect(card()!.querySelector('img')!.src).toBe(thumbnails[1]);
  getByRole(card()!, 'button', { name: msg('mention.viewFullscreen') }).click();
  expect(openAttachment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: thumbnails[1], fileId: 'id-b.png', name: 'b.png', kind: 'image' }));
  expect(card()).toBeNull();
});

it('keeps the card of a picture picked with the arrow keys open until Escape, without stopping the agent', async () => {
  const { page, finish } = await openWithTwoPictures();
  finish('a.png');
  finish('b.png');
  await settle();
  const escape = vi.fn();
  window.addEventListener('keydown', escape);
  field().focus();
  const written = page.text().trimEnd();
  await page.placeCaret(written.length);
  move(document.body);
  move(document.body);
  move(pill('Image 1'));
  await vi.advanceTimersByTimeAsync(100);
  await pressKey('ArrowLeft', {}, 37);
  expect(textOf(card())).toContain('b.png');
  await vi.advanceTimersByTimeAsync(100);
  expect(textOf(card())).toContain('b.png');
  move(pill('Image 1'));
  move(document.body);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(textOf(card())).toContain('b.png');
  expect(pill('Image 2').getAttribute('aria-describedby')).toBe(card()!.id);
  escape.mockClear();

  expect((await pressKey('Escape')).defaultPrevented).toBe(true);
  expect(card()).toBeNull();
  expect(escape).not.toHaveBeenCalled();
  expect(page.on.interrupt).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field());
  await page.type('!');
  expect(page.text().trimEnd()).toBe(`${written}!`);
  window.removeEventListener('keydown', escape);
});

it('closes the card when the caret moves off the picture, unless the pointer rests on the card', async () => {
  const { page } = await openWithTwoPictures();
  field().focus();
  const select = async (): Promise<void> => {
    await page.placeCaret(page.text().trimEnd().length);
    await pressKey('ArrowLeft', {}, 37);
    expect(textOf(card())).toContain('b.png');
  };
  await select();
  await page.placeCaret(0);
  await vi.advanceTimersByTimeAsync(120);
  expect(card()).toBeNull();

  await select();
  card()!.getBoundingClientRect = () => new DOMRect(5_000, 5_000, 200, 100);
  const onCard = new MouseEvent('pointermove', { bubbles: true, clientX: 5_050, clientY: 5_050 });
  card()!.dispatchEvent(onCard);
  await page.placeCaret(0);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(textOf(card())).toContain('b.png');
  move(document.body);
  await vi.advanceTimersByTimeAsync(120);
  expect(card()).toBeNull();
});

it('drops the card together with the picture', async () => {
  await openWithTwoPictures();
  await hover(pill('Image 1'));
  expect(textOf(card())).toContain('a.png');
  screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Image 1' }) }).click();
  await settle();
  expect(card()).toBeNull();
  expect(textOf(field())).toBe('compare Image 1');
});
