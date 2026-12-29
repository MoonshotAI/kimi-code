// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePasteImageAutoMention } from '../../../src/renderer/client/composables';
import { warningsStore } from '../../../src/renderer/client/stores';
import { attachmentDraftStorageKey, draftAttachmentsStorageKey, draftStorageKey } from '../../../src/renderer/core/lib';
import {
  closeComposer,
  dropFiles,
  eventually,
  field,
  installComposerBrowser,
  openComposer,
  pasteFiles,
  pressKey,
  type ComposerPageOptions,
} from './helpers/composerPage';
import { openDialogCount } from '../../../src/renderer/ui';
import { accessibleName, containing, getAllByRole, msg, nextMillisecond, press, queryAllByRole, screen, settle, textOf } from './helpers/dom';

type ViewerOptions = { index: number; dataSource: Array<{ src?: string; msrc?: string; element?: HTMLElement }> };
const viewer = vi.hoisted(() => ({ opened: [] as Array<{ options: unknown; close: () => void }> }));

vi.mock('photoswipe', () => ({
  default: class {
    options: ViewerOptions;
    currIndex: number;
    mainScroll = { itemHolders: [] };
    element = document.createElement('div');
    private handlers: Array<[string, () => void]> = [];
    constructor(options: ViewerOptions) {
      this.options = options;
      this.currIndex = options.index;
      viewer.opened.push(this);
    }
    on(name: string, handler: () => void): void { this.handlers.push([name, handler]); }
    addFilter(): void {}
    getItemData(index: number) { return this.options.dataSource[index]; }
    refreshSlideContent(): void {}
    init(): void { this.emit('openingAnimationStart'); }
    close(): void { this.emit('destroy'); }
    private emit(name: string): void {
      for (const [event, handler] of this.handlers) if (event === name) handler();
    }
  },
}));

beforeEach(() => installComposerBrowser());
afterEach(() => {
  usePasteImageAutoMention().setPasteImageAutoMention(false);
  warningsStore().warnings = [];
  closeComposer();
  viewer.opened = [];
  vi.useRealTimers();
});

type UploadInput = Parameters<NonNullable<NonNullable<ComposerPageOptions['api']>['uploadFile']>>[0];

const image = (name: string, type = 'image/png') => new File([name], name, { type });
const video = (name: string) => new File([name], name, { type: 'video/mp4' });
const text = (name: string) => new File([name], name, { type: 'text/plain' });
const stored = ({ file, name = '' }: UploadInput) => ({ id: `id-${name}`, name, mediaType: file.type, size: file.size });

async function openWithUploads(options: ComposerPageOptions = {}) {
  const uploadFile = vi.fn(async (input: UploadInput) => stored(input));
  const page = await openComposer({ ...options, api: { uploadFile, getFileBlob: async () => new Blob(['v']), getFileUrl: (id) => `/files/${id}`, ...options.api } });
  return { ...page, uploadFile, get composer() { return page.composer; } };
}

const rail = () => screen.getByRole('list', { name: msg('composer.mediaAttachments') });
const thumbs = () => queryAllByRole(document.body, 'listitem').map((item) => accessibleName(getAllByRole(item, 'button')[0]!));
const thumb = (name: string) => screen.getByRole('button', { name });
const sent = (page: { on: { submit: { mock: { lastCall?: [{ text: string; attachments?: readonly { fileId?: string }[] }] } } } }) => ({
  text: page.on.submit.mock.lastCall?.[0].text,
  files: page.on.submit.mock.lastCall?.[0].attachments?.map((attachment) => attachment.fileId),
});
const pictureOf = (name: string) => thumb(name).querySelector('img')?.getAttribute('src');
const removeItem = async (label: string): Promise<void> => {
  await nextMillisecond();
  screen.getByRole('button', { name: msg('composer.removeNamed', { name: label }) }).click();
  await settle();
};
const mention = (label: string, index: number) => `[${label}](kimi-code-composer://attachments/${index})`;
const mediaMention = (label: string, index: number) => `[${label}](kimi-code-composer://attachments/m${index})`;

describe('attaching files to a message', () => {
  it('sends dropped pictures, clips and documents as they stand after one is removed and one is mentioned', async () => {
    const page = await openWithUploads({ workspace: { hostId: undefined } });
    page.composer.fillDraft('compare ');
    await settle();
    await dropFiles([image('a.png'), image('b.png'), text('notes.txt'), video('clip.mp4')]);
    expect(page.uploadFile.mock.calls.map(([input]) => input.name)).toEqual(['a.png', 'b.png', 'notes.txt', 'clip.mp4']);
    expect(thumbs()).toEqual(['a.png', 'b.png', 'clip.mp4']);
    expect(textOf(field())).toBe('compare notes.txt');

    screen.getByRole('button', { name: msg('composer.mentionNamed', { name: 'Image 2' }) }).click();
    await settle();
    expect(textOf(field())).toBe('compare notes.txt Image 2');
    screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Image 1' }) }).click();
    await settle();
    expect(thumbs()).toEqual(['b.png', 'clip.mp4']);
    expect(textOf(field())).toBe('compare notes.txt Image 1');

    await pressKey('Enter');
    expect(sent(page)).toEqual({
      text: `compare ${mention('notes.txt', 1)} ${mediaMention('Image 1', 1)}`,
      files: ['id-b.png', 'id-notes.txt', 'id-clip.mp4'],
    });
    expect(thumbs()).toEqual([]);
    expect(textOf(field())).toBe('');
  });

  it('attaches what the user picks in the file dialog, and the same file can be picked again later', async () => {
    const openDialog = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const page = await openWithUploads();
    screen.getByRole('button', { name: msg('composer.addMenu') }).click();
    await settle();
    screen.getByRole('menuitem', { name: containing(msg('composer.addFilesDesc')) }).click();
    await settle();
    expect(openDialog).toHaveBeenCalledTimes(1);

    const picker = openDialog.mock.contexts[0] as HTMLInputElement;
    expect(picker.type).toBe('file');
    expect(picker.multiple).toBe(true);
    Object.defineProperty(picker, 'files', { configurable: true, value: [image('one.png'), text('two.txt')] });
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(thumbs()).toEqual(['one.png']);
    expect(picker.value).toBe('');
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-one.png', 'id-two.txt']);
  });

  it('names a pasted screenshot, and takes a paste only while the composer has the focus', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 });
    const page = await openWithUploads();
    const elsewhere = document.createElement('input');
    page.host.append(elsewhere);
    elsewhere.focus();
    await pasteFiles([image('image')], elsewhere);
    expect(page.uploadFile).not.toHaveBeenCalled();
    expect(thumbs()).toEqual([]);

    field().focus();
    await pasteFiles([image('image', 'image/webp')], field(), {
      'text/plain': 'https://example.com/cat.webp',
      'text/html': '<p>A cat</p>',
    });
    expect(textOf(field())).toBe('');
    screen.getByRole('button', { name: msg('composer.addMenu') }).focus();
    await pasteFiles([image('photo.png')], document.activeElement!);
    expect(thumbs()).toEqual(['paste-1700000000000.webp', 'photo.png']);
    expect(textOf(field())).toBe('');
    expect(page.uploadFile.mock.calls.map(([input]) => input.name)).toEqual(['paste-1700000000000.webp', 'photo.png']);

    page.composer.fillDraft('read this');
    await settle();
    await page.placeCaret(0);
    screen.getByRole('button', { name: msg('composer.addMenu') }).focus();
    await pasteFiles([text('last.txt')], document.activeElement!);
    expect(textOf(field())).toBe('read this last.txt');
    field().focus();
    await page.placeCaret('read '.length);
    await pasteFiles([text('first.txt')]);
    expect(textOf(field())).toBe('read first.txt this last.txt');
  });

  it('keeps the name of a file that was copied on the disk, also when it has no ending', async () => {
    vi.stubGlobal('kimiDesktop', { getPathForFile: (file: File) => `/work/${file.name}` });
    const page = await openWithUploads();
    field().focus();
    await pasteFiles([new File(['all:'], 'Makefile')]);
    expect(textOf(field())).toBe('Makefile');
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-Makefile']);
  });

  it('writes the picture into the text at the cursor when the user turned that on', async () => {
    usePasteImageAutoMention().setPasteImageAutoMention(true);
    const page = await openWithUploads();
    page.composer.fillDraft('see ');
    await settle();
    field().focus();
    await pasteFiles([image('one.png'), image('two.png')]);
    expect(textOf(field())).toBe('see Image 1 Image 2');
    await dropFiles([image('three.png')]);
    expect(textOf(field())).toBe('see Image 1 Image 2');
    await pressKey('Enter');
    expect(sent(page)).toEqual({
      text: `see ${mediaMention('Image 1', 1)} ${mediaMention('Image 2', 2)}`,
      files: ['id-one.png', 'id-two.png', 'id-three.png'],
    });
  });

  it('marks a picture that could not be uploaded and uploads it again when the same file is dropped once more', async () => {
    const uploadFile = vi.fn(async (input: UploadInput) => stored(input));
    uploadFile.mockRejectedValueOnce(new Error('disk is full'));
    const page = await openWithUploads({ api: { uploadFile } });
    await dropFiles([image('a.png'), image('b.png')]);
    await eventually(() => expect(thumbs()).toEqual([`a.png ${msg('composer.uploadFailed')}`, 'b.png']));
    expect(warningsStore().warnings.map((warning) => warning.title)).toHaveLength(1);

    await dropFiles([image('a.png')]);
    await eventually(() => expect(thumbs()).toEqual(['a.png', 'b.png']));
    expect(uploadFile.mock.calls.map(([input]) => input.name)).toEqual(['a.png', 'b.png', 'a.png']);
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-a.png', 'id-b.png']);
  });

  it('shows a picture as preparing until the upload ends', async () => {
    const pending: Array<() => void> = [];
    const uploadFile = vi.fn((input: UploadInput) => new Promise<ReturnType<typeof stored>>((resolve) => {
      input.onProgress?.(0, 0);
      input.onProgress?.(1, 4);
      pending.push(() => resolve(stored(input)));
    }));
    await openWithUploads({ api: { uploadFile } });
    await dropFiles([image('a.png'), image('b.png')]);
    expect(thumbs()).toEqual([`a.png ${msg('composer.uploading')}`, `b.png ${msg('composer.uploading')}`]);
    pending[1]!();
    await eventually(() => expect(thumbs()).toEqual([`a.png ${msg('composer.uploading')}`, 'b.png']));
    pending[0]!();
    await eventually(() => expect(thumbs()).toEqual(['a.png', 'b.png']));
  });

  it('waits for the file of a side chat before the question is sent', async () => {
    let finish = (): void => {};
    const uploading = new Promise<void>((resolve) => { finish = resolve; });
    const page = await openWithUploads({
      props: { variant: 'side-chat' },
      api: { uploadFile: async (input) => { await uploading; return stored(input); } },
    });
    await dropFiles([image('a.png')]);
    await page.type('what is this?');
    await pressKey('Enter');
    expect(page.on.submit).not.toHaveBeenCalled();
    expect(textOf(field())).toBe('what is this?');
    finish();
    await eventually(() => expect(thumbs()).toEqual(['a.png']));
    await pressKey('Enter');
    expect(sent(page)).toEqual({ text: 'what is this?', files: ['id-a.png'] });
  });

  it('puts a file into the message from outside the field and keeps typing there', async () => {
    const page = await openWithUploads();
    page.composer.fillDraft('explain ');
    await settle();
    page.composer.insertPathMention('src/core/loop.ts', 'file');
    await settle();
    expect(document.activeElement).toBe(field());
    expect(textOf(field())).toContain('loop.ts');
    await pressKey('Enter');
    expect(sent(page).text).toBe('explain [loop.ts](src/core/loop.ts)');

    page.composer.fillDraft('compare with this');
    await settle();
    field().focus();
    await page.placeCaret('compare '.length);
    page.composer.insertPathMention('docs/', 'folder');
    await settle();
    expect(textOf(field())).toMatch(/^compare docs.*with this$/);

    page.composer.fillDraft('');
    await settle();
    await page.type('/');
    expect(screen.getByRole('listbox')).toBeDefined();
    page.composer.insertPathMention('docs/', 'folder');
    await settle();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('quotes a passage with the comment written for it', async () => {
    const page = await openWithUploads();
    page.composer.insertQuote('The retry never stops', 'why?', 'assistant');
    page.composer.insertQuote('Second passage');
    await settle();
    expect(document.activeElement).toBe(field());
    expect(textOf(field())).toContain('The retry never stops why?');
    await pressKey('Enter');
    expect(sent(page).text).toContain('The retry never stops');
    expect(sent(page).text).toContain('why?');
    expect(sent(page).text).toContain('Second passage');
  });
});

describe('screenshots taken from the app', () => {
  it('adds the marked-up screenshot with its comment, and a plain one without text', async () => {
    const page = await openWithUploads();
    page.composer.fillDraft('Header: ');
    await settle();
    await page.placeCaret(0);
    field().blur();
    expect(page.composer.insertScreenshotAnnotation(image('shot.png'), 'too close to the edge')).toBe(true);
    page.composer.addFiles([image('second.png')]);
    await settle();
    expect(thumbs()).toEqual(['shot.png', 'second.png']);
    expect(thumb('shot.png').querySelector('img')?.getAttribute('src')).toMatch(/^blob:/);
    expect(textOf(field())).toBe('Header: Image 1 too close to the edge');
    await pressKey('Enter');
    expect(sent(page)).toEqual({
      text: `Header:\n\n> ${mediaMention('Image 1', 1)}\n\ntoo close to the edge`,
      files: ['id-shot.png', 'id-second.png'],
    });

    page.composer.fillDraft('above below');
    await settle();
    field().focus();
    await page.placeCaret('above '.length);
    page.composer.insertScreenshotAnnotation(image('middle.png'), 'here');
    await settle();
    expect(textOf(field())).toMatch(/^above Image 1 here.*below$/);
  });
});

describe('arranging pictures', () => {
  const place = (): void => {
    const slots = getAllByRole(rail(), 'listitem');
    const strip = rail();
    strip.getBoundingClientRect = () => new DOMRect(0, 0, 400, 60);
    slots.forEach((slot, index) => {
      Object.defineProperty(slot, 'offsetLeft', { configurable: true, value: index * 60 });
      Object.defineProperty(slot, 'offsetWidth', { configurable: true, value: 50 });
    });
  };
  const pointer = (type: string, target: EventTarget, x: number, y = 30, init: PointerEventInit = {}): PointerEvent => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: init.button ?? 0 }) as PointerEvent;
    Object.defineProperties(event, {
      pointerId: { value: init.pointerId ?? 1 },
      pointerType: { value: init.pointerType ?? 'mouse' },
      isPrimary: { value: init.isPrimary ?? true },
    });
    target.dispatchEvent(event);
    return event;
  };
  const drop = async (): Promise<void> => {
    await dropFiles([video('one.mp4'), image('two.png'), image('three.png')]);
    place();
  };

  const shift = (name: string): string => {
    const { transform } = thumb(name).closest<HTMLElement>('[role="listitem"]')!.style;
    if (transform === '' || /^translateX\(-?\d+px\)$/.test(transform)) return transform;
    return transform.includes('* -1') ? 'one place left' : 'one place right';
  };
  const marker = () => [...rail().children].find((child): child is HTMLElement => child.getAttribute('role') !== 'listitem')?.style.left;

  it('moves a picture one step with Alt and an arrow key and stops at the ends', async () => {
    const page = await openWithUploads();
    await drop();
    const altArrow = async (name: string, key: string, altKey = true) => {
      const event = new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true });
      thumb(name).dispatchEvent(event);
      expect(event.defaultPrevented).toBe(altKey);
      await settle();
    };
    await altArrow('three.png', 'ArrowLeft');
    expect(thumbs()).toEqual(['one.mp4', 'three.png', 'two.png']);
    await altArrow('one.mp4', 'ArrowLeft');
    await altArrow('two.png', 'ArrowRight');
    await altArrow('three.png', 'ArrowLeft', false);
    screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Video 1' }) })
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'three.png', 'two.png']);
    await altArrow('one.mp4', 'ArrowRight');
    field().focus();
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-three.png', 'id-one.mp4', 'id-two.png']);
  });

  it('drops a dragged clip where it is released, does not open it, and numbers the others again', async () => {
    const page = await openWithUploads();
    await drop();
    thumb('one.mp4').focus();
    pointer('pointerdown', thumb('one.mp4'), 20);
    pointer('pointermove', window, 22);
    expect(document.activeElement).toBe(thumb('one.mp4'));
    expect(pointer('pointermove', window, 90).defaultPrevented).toBe(true);
    expect(rail().contains(document.activeElement)).toBe(false);
    await settle();
    expect(['one.mp4', 'two.png', 'three.png'].map(shift)).toEqual(['translateX(70px)', 'one place left', '']);
    expect(marker()).toBe('55px');
    pointer('pointermove', window, 170, 30, { pointerId: 9 });
    pointer('pointerup', window, 90, 30, { pointerId: 9 });
    pointer('pointerup', window, 90);
    thumb('one.mp4').click();
    await settle();
    expect(thumbs()).toEqual(['two.png', 'one.mp4', 'three.png']);
    expect(['one.mp4', 'two.png', 'three.png'].map(shift)).toEqual(['', '', '']);
    expect(marker()).toBeUndefined();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Video 2' }) })).toBeDefined();
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-two.png', 'id-one.mp4', 'id-three.png']);
  });

  it('keeps hold of a dragged picture when another finger is lifted or another key is pressed', async () => {
    await openWithUploads();
    await drop();
    for (const interrupt of [
      () => { pointer('pointerup', window, 90, 30, { pointerId: 9 }); },
      () => { pointer('pointercancel', window, 90, 30, { pointerId: 9 }); },
      () => { press(window, 'Shift'); },
    ]) {
      place();
      const [first, ...others] = thumbs();
      pointer('pointerdown', thumb(first!), 20);
      pointer('pointermove', window, 90);
      interrupt();
      pointer('pointermove', window, 170);
      pointer('pointerup', window, 170);
      await settle();
      expect(thumbs()).toEqual([...others, first]);
    }
  });

  it.each([
    ['Escape', () => { expect(press(window, 'Escape').defaultPrevented).toBe(true); }],
    ['a release outside the strip', () => { pointer('pointerup', window, 170, 300); }],
    ['an interrupted pointer', () => { pointer('pointercancel', window, 170); }],
  ])('leaves the order alone after %s', async (_how, end) => {
    await openWithUploads();
    await drop();
    pointer('pointerdown', thumb('one.mp4'), 20);
    pointer('pointermove', window, 170);
    end();
    pointer('pointermove', window, 90);
    pointer('pointerup', window, 90);
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);
    expect(press(window, 'Escape').defaultPrevented).toBe(false);
  });

  it('does not start a drag from the remove button or with the right button', async () => {
    await openWithUploads();
    await drop();
    const remove = screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Video 1' }) });
    for (const [target, init] of [[remove, {}], [thumb('one.mp4'), { button: 2 }], [thumb('one.mp4'), { isPrimary: false }]] as const) {
      pointer('pointerdown', target, 20, 30, init);
      pointer('pointermove', window, 170, 30);
      pointer('pointerup', window, 170, 30);
    }
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);
  });

  it('brings a picture that was just added into view, and stays put when one is removed', async () => {
    await openWithUploads();
    await dropFiles([image('one.png')]);
    const strip = rail();
    Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: 900 });
    await dropFiles([image('two.png')]);
    expect(strip.scrollLeft).toBe(900);
    strip.scrollLeft = 10;
    const remove = screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Image 1' }) });
    remove.focus();
    remove.click();
    await settle();
    expect(thumbs()).toEqual(['two.png']);
    expect(strip.scrollLeft).toBe(10);
    expect(document.activeElement).toBe(field());
  });

  it('scrolls the strip while a picture is held at its edge', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0; });
    await openWithUploads();
    await drop();
    const strip = rail();
    strip.scrollLeft = 40;
    pointer('pointerdown', thumb('one.mp4'), 20);
    frames.length = 0;
    pointer('pointermove', window, 390);
    frames.shift()!(0);
    expect(strip.scrollLeft).toBeGreaterThan(40);
    const right = strip.scrollLeft;
    pointer('pointermove', window, 10);
    frames.shift()!(0);
    expect(strip.scrollLeft).toBeLessThan(right);
    const left = strip.scrollLeft;
    pointer('pointermove', window, 200);
    expect(frames).toHaveLength(0);
    pointer('pointerup', window, 200);
    expect(strip.scrollLeft).toBe(left);
    await settle();
    expect(thumbs()).toEqual(['two.png', 'three.png', 'one.mp4']);

    place();
    strip.scrollLeft = 40;
    pointer('pointerdown', thumb('one.mp4'), 80);
    pointer('pointermove', window, 10);
    for (let frame = 0; frame < 4; frame += 1) frames.shift()!(0);
    await settle();
    expect(strip.scrollLeft).toBe(8);
    expect(['two.png', 'three.png', 'one.mp4'].map(shift)).toEqual(['one place right', 'one place right', 'translateX(-102px)']);
    pointer('pointerup', window, 10);
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);
  });

  it('on a touch screen scrolls with a quick swipe and picks a picture up after a long press', async () => {
    const page = await openWithUploads();
    await drop();
    vi.useFakeTimers();
    const touch = { pointerType: 'touch' };
    const strip = rail();
    strip.scrollLeft = 30;
    pointer('pointerdown', thumb('one.mp4'), 100, 30, touch);
    expect(pointer('pointermove', window, 80, 30, touch).defaultPrevented).toBe(true);
    expect(strip.scrollLeft).toBe(50);
    await vi.advanceTimersByTimeAsync(1_000);
    pointer('pointerup', window, 80, 30, touch);
    pointer('pointermove', window, 10, 30, touch);
    expect(strip.scrollLeft).toBe(50);
    thumb('one.mp4').click();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);
    await vi.advanceTimersByTimeAsync(0);
    thumb('one.mp4').click();
    await settle();
    expect(accessibleName(screen.getByRole('dialog'))).toBe('one.mp4');
    press(window, 'Escape');
    await settle();

    strip.scrollLeft = 0;
    pointer('pointerdown', thumb('one.mp4'), 20, 30, touch);
    pointer('pointermove', window, 20, 90, touch);
    await vi.advanceTimersByTimeAsync(1_000);
    pointer('pointermove', window, 170, 30, touch);
    pointer('pointerup', window, 170, 30, touch);
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);

    pointer('pointerdown', thumb('two.png'), 80, 30, touch);
    await vi.advanceTimersByTimeAsync(200);
    pointer('pointerup', window, 80, 30, touch);
    pointer('pointerdown', thumb('two.png'), 80, 30, touch);
    await vi.advanceTimersByTimeAsync(200);
    expect(marker()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(marker()).toBe('55px');
    pointer('pointerup', window, 80, 30, touch);
    await settle();
    expect(thumbs()).toEqual(['one.mp4', 'two.png', 'three.png']);

    pointer('pointerdown', thumb('one.mp4'), 20, 30, touch);
    await vi.advanceTimersByTimeAsync(1_000);
    pointer('pointermove', window, 170, 30, touch);
    pointer('pointerup', window, 170, 30, touch);
    await settle();
    expect(thumbs()).toEqual(['two.png', 'three.png', 'one.mp4']);
    expect(page.on.submit).not.toHaveBeenCalled();
  });
});

describe('looking at an attachment', () => {
  it('opens the clip that was clicked, and removing it later leaves the other one', async () => {
    await openWithUploads();
    await dropFiles([video('one.mp4'), video('two.mp4')]);
    thumb('two.mp4').focus();
    thumb('two.mp4').click();
    await settle();
    expect(accessibleName(screen.getByRole('dialog'))).toBe('two.mp4');
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    expect(openDialogCount.value).toBe(1);
    expect(press(window, 'Escape').defaultPrevented).toBe(true);
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(openDialogCount.value).toBe(0);
    expect(press(window, 'Escape').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(thumb('two.mp4'));
    expect(thumbs()).toEqual(['one.mp4', 'two.mp4']);
    thumb('two.mp4').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await settle();
    press(window, 'Escape');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).not.toBe(thumb('two.mp4'));

    thumb('one.mp4').click();
    await settle();
    expect(accessibleName(screen.getByRole('dialog'))).toBe('one.mp4');
    screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Video 1' }) }).click();
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(thumbs()).toEqual(['two.mp4']);
  });

  it('opens the picture that was clicked among the other pictures, without the clips', async () => {
    await openWithUploads();
    await dropFiles([image('one.png'), video('clip.mp4'), image('two.png'), image('three.png')]);
    const pictures = ['one.png', 'two.png', 'three.png'].map((name) => thumb(name).querySelector('img')!);
    for (const picture of pictures) {
      Object.defineProperties(picture, { currentSrc: { value: picture.src }, naturalWidth: { value: 40 }, naturalHeight: { value: 30 } });
    }
    thumb('two.png').click();
    await eventually(() => expect(viewer.opened).toHaveLength(1));
    const options = viewer.opened[0]!.options as ViewerOptions;
    expect(options.dataSource.map(({ src }) => src)).toEqual(pictures.map((picture) => picture.src));
    expect(options.index).toBe(1);
    expect(options.dataSource[1]!.element).toBe(pictures[1]);
    expect(openDialogCount.value).toBe(1);

    screen.getByRole('button', { name: msg('composer.removeNamed', { name: 'Image 3' }) }).click();
    await settle();
    expect(openDialogCount.value).toBe(0);
    expect(thumbs()).toEqual(['one.png', 'clip.mp4', 'three.png']);

    thumb('three.png').click();
    await eventually(() => expect(viewer.opened).toHaveLength(2));
    viewer.opened[1]!.close();
    await settle();
    thumb('three.png').click();
    await eventually(() => expect(viewer.opened).toHaveLength(3));
    expect((viewer.opened[2]!.options as ViewerOptions).index).toBe(1);
  });

  it('shows a frame of a dropped clip once it can be read', async () => {
    const frame = 'data:image/jpeg;base64,AAAA';
    HTMLMediaElement.prototype.load = function load(this: HTMLMediaElement) {
      if (!this.src.startsWith('blob:')) return;
      setTimeout(() => {
        Object.defineProperties(this, { videoWidth: { value: 320 }, videoHeight: { value: 200 } });
        this.dispatchEvent(new Event('loadeddata'));
      });
    };
    const drawImage = vi.fn();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, measureText: () => ({ width: 1 }) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(frame);
    const page = await openWithUploads({ api: { getSessionMediaBlob: async () => new Blob(['v'], { type: 'video/mp4' }) } });
    await dropFiles([image('one.png'), video('two.mp4')]);
    await eventually(() => expect(thumb('two.mp4').querySelector('img')?.getAttribute('src')).toBe(frame));
    const [source, left, top, width, height] = drawImage.mock.lastCall!;
    expect(source).toBeInstanceOf(HTMLVideoElement);
    expect([left, top, width / height]).toEqual([0, 0, 320 / 200]);
    expect(getContext.mock.contexts.map((canvas) => [(canvas as HTMLCanvasElement).width, (canvas as HTMLCanvasElement).height])).toContainEqual([width, height]);
    expect(thumb('one.png').querySelector('img')?.getAttribute('src')).not.toBe(frame);

    page.composer.loadAttachmentsForEdit([
      { kind: 'video', url: '', fileId: 'theirs', sessionId: 'other-session', name: 'theirs.mp4' },
      { kind: 'video', url: '', fileId: 'mine', sessionId: page.sessionId, name: 'mine.mp4' },
    ]);
    for (const name of ['theirs.mp4', 'mine.mp4']) {
      await eventually(() => expect(thumb(name).querySelector('img')?.getAttribute('src')).toBe(frame));
    }
    await page.type('@');
    const offered = queryAllByRole(document.body, 'option');
    expect(offered.map(textOf)).toEqual(['Video 1 theirs.mp4', 'Video 2 mine.mp4']);
    expect(offered.map((option) => option.querySelector('img')?.getAttribute('src'))).toEqual([frame, frame]);
  });

  describe('while the frames of clips are read one by one', () => {
    let loading: Map<string, () => void>;
    const clip = (size: number) => new File(['x'.repeat(size)], 'clip.mp4', { type: 'video/mp4' });
    const frameOf = (size: number) => `data:image/jpeg;base64,${String(size).padStart(4, 'A')}`;

    beforeEach(() => {
      vi.stubGlobal('kimiDesktop', { getPathForFile: (file: File) => `/work/${file.name}` });
      let blobs = 0;
      URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => `blob:${(blob as Blob).size}-${++blobs}`);
      loading = new Map();
      HTMLMediaElement.prototype.load = function load(this: HTMLMediaElement) {
        const size = /^blob:(\d+)-/.exec(this.src)?.[1];
        if (size === undefined) return;
        loading.set(size, () => {
          Object.defineProperties(this, { videoWidth: { value: 320 }, videoHeight: { value: 200 } });
          this.dispatchEvent(new Event('loadeddata'));
        });
      };
      let drawn = 0;
      const drawImage = (source: HTMLVideoElement) => { drawn = Number(/\d+/.exec(source.src)![0]); };
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, measureText: () => ({ width: 1 }) } as never);
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => frameOf(drawn));
    });

    it('shows the new frame of a clip that was changed on the disk and dropped again', async () => {
      const page = await openWithUploads();
      page.uploadFile.mockImplementation(async (input) => ({ ...stored(input), id: `upload-${input.file.size}` }));
      await dropFiles([clip(11)]);
      const readFirst = loading.get('11')!;
      await dropFiles([clip(22)]);
      expect(thumbs()).toEqual(['clip.mp4']);
      loading.get('22')!();
      await eventually(() => expect(pictureOf('clip.mp4')).toBe(frameOf(22)));
      readFirst();
      await settle();
      await settle();
      expect(pictureOf('clip.mp4')).toBe(frameOf(22));
      await pressKey('Enter');
      expect(page.uploadFile.mock.calls.map(([input]) => input.file.size)).toEqual([11, 22]);
      expect(sent(page).files).toEqual(['upload-22']);
    });

    it('shows the frame of a clip that was removed and taken back before it was read', async () => {
      await openWithUploads({ api: { uploadFile: () => new Promise(() => {}) } });
      await dropFiles([clip(11)]);
      const readFirst = loading.get('11')!;
      await removeItem('Video 1');
      expect(thumbs()).toEqual([]);
      readFirst();
      await settle();
      await pressKey('z', { ctrlKey: true });
      expect(thumbs()).toEqual([`clip.mp4 ${msg('composer.uploading')}`]);
      expect(pictureOf(`clip.mp4 ${msg('composer.uploading')}`)).toBeUndefined();
      loading.get('11')!();
      await eventually(() => expect(pictureOf(`clip.mp4 ${msg('composer.uploading')}`)).toBe(frameOf(11)));
    });
  });

  it('still sends a clip that cannot be played, without a frame', async () => {
    HTMLMediaElement.prototype.load = function load(this: HTMLMediaElement) {
      const source = this.getAttribute('src');
      if (source !== null) queueMicrotask(() => this.dispatchEvent(new Event('error')));
    };
    let finishUpload = (): void => {};
    const uploading = new Promise<void>((resolve) => { finishUpload = resolve; });
    const page = await openWithUploads({ api: { uploadFile: async (input) => { await uploading; return stored(input); } } });
    await dropFiles([video('broken.mp4')]);
    await eventually(() => expect(URL.revokeObjectURL).toHaveBeenCalled());
    finishUpload();
    await settle();
    expect(thumb('broken.mp4').querySelector('img')).toBeNull();
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-broken.mp4']);
  });
});

describe('attachments of an earlier message or an earlier visit', () => {
  it('reads the picture again and keeps trying when the server is not ready yet', async () => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn(async (_id: string) => new Blob(['pixels'], { type: 'image/png' }));
    getFileBlob.mockRejectedValueOnce(new Error('not ready'));
    const page = await openWithUploads({ api: { getFileBlob } });
    page.composer.loadForEdit('look again');
    page.composer.loadAttachmentsForEdit([{ kind: 'image', url: '', fileId: 'kept', name: 'kept.png', mediaType: 'image/png' }]);
    await settle();
    expect(getFileBlob.mock.calls.map(([id]) => id)).toEqual(['kept']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getFileBlob.mock.calls.map(([id]) => id)).toEqual(['kept', 'kept']);
    expect(thumb('kept.png').querySelector('img')?.getAttribute('src')).toMatch(/^blob:/);
    await pressKey('Enter');
    expect(sent(page)).toEqual({ text: 'look again', files: ['kept'] });
    expect(page.uploadFile).not.toHaveBeenCalled();
  });

  it('gives up on a picture that stays unreadable, yet still sends it', async () => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn(async (_id: string): Promise<Blob> => { throw new Error('gone'); });
    const page = await openWithUploads({ api: { getFileBlob } });
    page.composer.loadAttachmentsForEdit([{ kind: 'image', url: '', fileId: 'kept', name: 'kept.png' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getFileBlob).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getFileBlob).toHaveBeenCalledTimes(6);
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['kept']);
  });

  it('shows every picture and the start of the clip of a message that is edited', async () => {
    const getFileBlob = vi.fn(async (_id: string, _options?: { prefixBytes?: number }) => new Blob(['pixels'], { type: 'image/png' }));
    const page = await openWithUploads({ api: { getFileBlob } });
    page.composer.loadAttachmentsForEdit([
      { kind: 'image', url: '', fileId: 'pic-1', name: 'one.png' },
      { kind: 'image', url: '', fileId: 'pic-2', name: 'two.png' },
      { kind: 'video', url: '', fileId: 'clip', name: 'clip.mp4' },
    ]);
    await settle();
    expect(getFileBlob.mock.calls.slice(0, 3).map(([id, options]) => [id, options?.prefixBytes])).toEqual([
      ['pic-1', undefined],
      ['pic-2', undefined],
      ['clip', 2 * 1024 * 1024],
    ]);
    expect(pictureOf('one.png')).toMatch(/^blob:/);
    expect(pictureOf('two.png')).toMatch(/^blob:/);
    expect(pictureOf('one.png')).not.toBe(pictureOf('two.png'));
  });

  it('reads a picture again after it was removed and taken back, however often that failed before', async () => {
    vi.useFakeTimers();
    const getFileBlob = vi.fn(async (_id: string) => new Blob(['pixels'], { type: 'image/png' }));
    getFileBlob.mockRejectedValueOnce(new Error('not ready'));
    const page = await openWithUploads({ api: { getFileBlob } });
    page.composer.loadAttachmentsForEdit([{ kind: 'image', url: '', fileId: 'kept', name: 'kept.png' }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pictureOf('kept.png')).toMatch(/^blob:/);

    await removeItem('Image 1');
    expect(thumbs()).toEqual([]);
    getFileBlob.mockRejectedValueOnce(new Error('not ready')).mockRejectedValueOnce(new Error('not ready'));
    await pressKey('z', { ctrlKey: true });
    expect(thumbs()).toEqual(['kept.png']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getFileBlob).toHaveBeenCalledTimes(5);
    expect(pictureOf('kept.png')).toMatch(/^blob:/);
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['kept']);
  });

  it('copies a picture that belongs to another session into this one before it is sent', async () => {
    const getSessionMediaBlob = vi.fn(async () => new Blob(['pixels'], { type: 'image/png' }));
    const page = await openWithUploads({ api: { getSessionMediaBlob } });
    page.composer.loadAttachmentsForEdit([
      { kind: 'image', url: '', fileId: 'theirs', sessionId: 'other-session', name: 'theirs.png' },
      { kind: 'image', url: '', fileId: 'mine', sessionId: page.sessionId, name: 'mine.png' },
    ]);
    await eventually(() => expect(page.uploadFile).toHaveBeenCalledTimes(1));
    await eventually(() => expect(thumbs()).toEqual(['theirs.png', 'mine.png']));
    expect(pictureOf('theirs.png')).toMatch(/^blob:/);
    expect(pictureOf('mine.png')).toMatch(/^blob:/);
    expect(getSessionMediaBlob.mock.calls.map((call) => (call as unknown[]).slice(0, 2))).toEqual([
      ['other-session', 'theirs'],
      [page.sessionId, 'mine'],
    ]);
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-theirs.png', 'mine']);
  });

  it('copies a picture from another session after all when it was removed and taken back meanwhile', async () => {
    const answers: Array<() => void> = [];
    const getSessionMediaBlob = vi.fn((_session: string, _file: string, options?: { signal?: AbortSignal }) => new Promise<Blob>((resolve, reject) => {
      answers.push(() => resolve(new Blob(['pixels'], { type: 'image/png' })));
      options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const page = await openWithUploads({ api: { getSessionMediaBlob } });
    page.composer.loadAttachmentsForEdit([{ kind: 'image', url: '', fileId: 'theirs', sessionId: 'other-session', name: 'theirs.png' }]);
    await settle();
    expect(thumbs()).toEqual([`theirs.png ${msg('composer.uploading')}`]);
    await removeItem('Image 1');
    expect(thumbs()).toEqual([]);
    await pressKey('z', { ctrlKey: true });
    expect(thumbs()).toEqual([`theirs.png ${msg('composer.uploading')}`]);
    answers.at(-1)!();
    await eventually(() => expect(thumbs()).toEqual(['theirs.png']));
    await pressKey('Enter');
    expect(sent(page).files).toEqual(['id-theirs.png']);
  });

  it('marks a picture from another session as failed when it can no longer be read', async () => {
    const page = await openWithUploads({ api: { getSessionMediaBlob: async () => { throw new Error('gone'); } } });
    page.composer.loadAttachmentsForEdit([{ kind: 'image', url: '', fileId: 'theirs', sessionId: 'other-session', name: 'theirs.png' }]);
    await eventually(() => expect(thumbs()).toEqual([`theirs.png ${msg('composer.uploadFailed')}`]));
    expect(page.uploadFile).not.toHaveBeenCalled();
  });

  it('brings back the attachments a former version left behind for a session', async () => {
    const page = await openWithUploads();
    page.unmount();
    localStorage.setItem(attachmentDraftStorageKey(page.sessionId), JSON.stringify([
      { fileId: 'old-doc', kind: 'file', name: 'plan.md', size: 3 },
      { fileId: 'old-pic', kind: 'image', name: 'pic.png' },
      { fileId: '', kind: 'image' },
      { fileId: 'odd', kind: 'folder' },
      null,
    ]));
    const again = await openWithUploads({ sessionId: page.sessionId });
    expect(textOf(field())).toContain('plan.md');
    expect(thumbs()).toEqual(['pic.png']);
    await pressKey('Enter');
    expect(sent(again).files?.toSorted()).toEqual(['old-doc', 'old-pic']);
    expect(localStorage.getItem(attachmentDraftStorageKey(page.sessionId))).toBeNull();
  });

  it('brings back an unsent message that a former version kept as words and files apart', async () => {
    localStorage.setItem(draftStorageKey('left-behind'), `read ${mention('plan.md', 1)} first`);
    localStorage.setItem(draftAttachmentsStorageKey('left-behind'), JSON.stringify([
      { attId: '1', key: 'blob:1', kind: 'file', name: 'plan.md', size: 3, fileId: 'old-doc' },
      { attId: '2', key: 'blob:2', kind: 'image', name: 'pic.png', size: 3, fileId: 'old-pic' },
    ]));
    const page = await openWithUploads({ sessionId: 'left-behind' });
    expect(textOf(field())).toBe('read plan.md first');
    expect(thumbs()).toEqual(['pic.png']);
    await pressKey('Enter');
    expect(sent(page)).toEqual({ text: `read ${mention('plan.md', 1)} first`, files: ['old-doc', 'old-pic'] });
  });

  it('keeps unsent words and pictures of a session while the user visits another one', async () => {
    const first = await openWithUploads();
    first.composer.fillDraft('half done');
    await settle();
    await dropFiles([image('a.png')]);
    first.unmount();
    const second = await openWithUploads();
    expect(textOf(field())).toBe('');
    expect(thumbs()).toEqual([]);
    second.unmount();
    const back = await openWithUploads({ sessionId: first.sessionId });
    expect(textOf(field())).toBe('half done');
    expect(thumbs()).toEqual(['a.png']);
    await pressKey('Enter');
    expect(sent(back)).toEqual({ text: 'half done', files: ['id-a.png'] });
  });
});
