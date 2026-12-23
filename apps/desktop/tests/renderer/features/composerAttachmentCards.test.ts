// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startMentionTooltip } from '../../../src/renderer/editor/transcript/mentionTooltip';
import { closeComposer, dropFiles, field, installComposerBrowser, openComposer, pressKey } from './helpers/composerPage';
import { getByRole, getByText, msg, screen, settle, textOf } from './helpers/dom';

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
  uploads.get('b.png')!.input.onProgress!(45, 100);
  uploads.get('a.png')!.input.onProgress!(90, 100);
  await vi.advanceTimersByTimeAsync(500);
  expect(textOf(card())).toContain(`${msg('mention.stateUploading')} 45%`);
  finish('b.png');
  await settle();
  expect(textOf(card())).toContain(msg('mention.stateUploaded'));
  expect(textOf(card())).not.toContain('45%');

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

it('shows a quote in the message with its source and its comment', async () => {
  const page = await openComposer();
  page.composer.insertQuote('const a = 1;', 'Rename this', 'src/main.ts');
  page.composer.insertQuote('Second passage of the answer, too long for a label');
  await settle();
  vi.useFakeTimers();
  const quote = (start: string) => getByText(field(), (text) => text.startsWith(start)).closest<HTMLElement>('[data-quote-text]')!;
  expect(textOf(quote('const a'))).toBe('const a = 1; Rename this');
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
  await pressKey('ArrowLeft', {}, 37);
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
