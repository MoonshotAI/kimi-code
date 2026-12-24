// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImagePreviewOptions } from '../../../src/renderer/client/lib';

const preview = vi.hoisted(() => ({ options: null as unknown as ImagePreviewOptions, src: null as string | null, close: vi.fn() }));

vi.mock('../../../src/renderer/client/lib/mediaPreview', () => ({
  openImagePreview: (options: ImagePreviewOptions) => {
    preview.options = options;
    options.onOpen?.();
    return { close: preview.close, currentIndex: () => options.index, currentSrc: () => preview.src };
  },
}));

import { initClientApi } from '../../../src/renderer/client/client/api';
import { OpenWithDefaultAppKey, RevealInFolderKey } from '../../../src/renderer/client/contracts';
import { warningsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { ToolMedia } from '../../../src/renderer/core/client/types';
import MediaLightbox from '../../../src/renderer/features/chat/MediaLightbox.vue';
import { openDialogCount } from '../../../src/renderer/ui';
import { cleanup, msg, press, render, screen, settle, textOf } from './helpers/dom';

const first: ToolMedia = { kind: 'image', url: 'https://media.example/a', fileId: 'file-a', sessionId: 'session', path: '/srv/app/first.png' };
const second: ToolMedia = { kind: 'image', url: 'https://media.example/b', fileId: 'file-b', path: 'C:\\app\\second.png' };
const unnamed: ToolMedia = { kind: 'image', url: 'https://media.example/c' };
const film: ToolMedia = { kind: 'video', url: 'data:video/mp4;base64,AAAA', name: 'demo.mp4' };

const eventually = (check: () => void) => vi.waitFor(check, { interval: 5 });
const close = vi.fn();
const reveal = vi.fn(async (_path: string) => true);
const openDefault = vi.fn(async (_path: string) => true);
const fetched = vi.fn(async (_url: string) => new Response(new Blob(['c'], { type: 'image/png' })));
const files = {
  getSessionMediaBlob: vi.fn(async (_session: string, _file: string) => new Blob(['a'], { type: 'image/jpeg' })),
  getFileBlob: vi.fn(async (_file: string) => new Blob(['b'], { type: 'image/png' })),
};
const clipboard = { write: vi.fn(async (_items: Array<{ types: string[] }>) => {}), writeText: vi.fn(async (_text: string) => {}) };
let saved: string[] = [];

const show = async (props: Record<string, unknown>) => {
  const shown = render(MediaLightbox, { onClose: close, ...props }, {
    provide: [[RevealInFolderKey as symbol as never, reveal], [OpenWithDefaultAppKey as symbol as never, openDefault]],
  });
  await settle();
  return shown;
};
const tool = (name: string) => screen.getByRole('button', { name: msg(name) });
const warnings = () => warningsStore().warnings.map((warning) => warning.title);
const openMenu = async () => {
  preview.options.onImageContextMenu!({ x: 40, y: 40 });
  await settle();
};
const menu = () => screen.queryAllByRole('menuitem');

beforeEach(() => {
  vi.resetAllMocks();
  preview.src = null;
  saved = [];
  initClientApi(createFakeKimiWebApi(files as never));
  warningsStore().setWarnings([]);
  vi.stubGlobal('fetch', fetched);
  vi.stubGlobal('ClipboardItem', class { types: string[]; constructor(data: Record<string, Blob>) { this.types = Object.keys(data); } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  Object.assign(URL, { createObjectURL: () => 'blob:saved', revokeObjectURL: () => {} });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.href === 'blob:saved' ? this.download : `wrong file: ${this.href}`); });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a picture shown large', () => {
  it('acts on the picture that is on screen after stepping, not on the one it was opened with', async () => {
    await show({ media: first, images: [first, second, unnamed] });
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.jpg']));
    expect(files.getSessionMediaBlob).toHaveBeenCalledExactlyOnceWith('session', 'file-a');

    preview.options.onSlideChange!(1);
    await settle();
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.jpg', 'second.png']));
    expect(files.getFileBlob).toHaveBeenCalledExactlyOnceWith('file-b');
    tool('mediaPreview.reveal').click();
    tool('mediaPreview.openDefault').click();
    expect(reveal.mock.calls).toEqual([['C:\\app\\second.png']]);
    expect(openDefault.mock.calls).toEqual([['C:\\app\\second.png']]);

    preview.options.onSlideChange!(2);
    await settle();
    expect(screen.queryByRole('button', { name: msg('mediaPreview.reveal') })).toBeNull();
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.jpg', 'second.png', 'image-3.png']));
    expect(warnings()).toEqual([]);
  });

  it('is saved from what is already on screen, and asked for again only when that is gone', async () => {
    await show({ media: first });
    preview.src = 'blob:on-screen';
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.png']));
    expect(fetched.mock.calls).toEqual([['blob:on-screen']]);
    expect(files.getSessionMediaBlob).not.toHaveBeenCalled();

    fetched.mockRejectedValueOnce(new Error('revoked'));
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.png', 'first.jpg']));
    fetched.mockResolvedValueOnce(new Response('gone', { status: 404 }));
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(saved).toEqual(['first.png', 'first.jpg', 'first.jpg']));
    expect(files.getSessionMediaBlob).toHaveBeenCalledTimes(2);
    expect(warnings()).toEqual([]);
  });

  it('is not saved as a file when its address answers with an error page', async () => {
    await show({ media: unnamed });
    fetched.mockResolvedValueOnce(new Response('Not found', { status: 404 }));
    tool('mediaPreview.saveAs').click();
    await eventually(() => expect(warnings()).toEqual([msg('mediaPreview.saveFailed')]));
    expect(saved).toEqual([]);
  });

  it('is copied as it is, or as PNG when the clipboard does not take its format', async () => {
    await show({ media: first });
    clipboard.write.mockImplementation(async ([item]) => { if (item!.types[0] !== 'image/png') throw new Error('Type image/jpeg not supported'); });
    const picture = { width: 3, height: 2, close: () => {} };
    const drawn: unknown[][] = [];
    vi.stubGlobal('createImageBitmap', async () => picture);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: (...args: unknown[]) => { drawn.push(args); } } as never);
    const sizes: number[][] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) {
      sizes.push([this.width, this.height]);
      done(new Blob(['png'], { type }));
    });
    await openMenu();
    screen.getByRole('menuitem', { name: msg('mediaPreview.copyImage') }).click();
    await eventually(() => expect(clipboard.write.mock.calls.map(([[item]]) => item!.types)).toEqual([['image/jpeg'], ['image/png']]));
    await settle();
    expect(sizes).toEqual([[3, 2]]);
    expect(drawn).toEqual([[picture, 0, 0]]);
    expect(menu()).toEqual([]);
    expect(warnings()).toEqual([]);
  });

  it.each([
    { action: 'mediaPreview.copyImage', says: 'mediaPreview.copyFailed' },
    { action: 'mediaPreview.saveAs', says: 'mediaPreview.saveFailed' },
    { action: 'mediaPreview.reveal', says: 'mediaPreview.revealFailed' },
    { action: 'mediaPreview.openDefault', says: 'mediaPreview.openFailed' },
  ])('says so when $action does not work', async ({ action, says }) => {
    files.getSessionMediaBlob.mockRejectedValueOnce(new Error('gone'));
    reveal.mockResolvedValueOnce(false);
    openDefault.mockRejectedValueOnce(new Error('no application'));
    await show({ media: first });
    tool(action).click();
    await eventually(() => expect(warnings()).toEqual([msg(says)]));
    expect(saved).toEqual([]);
    expect(clipboard.write).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('says so when no application on this computer can open it', async () => {
    openDefault.mockResolvedValueOnce(false);
    await show({ media: first });
    tool('mediaPreview.openDefault').click();
    await eventually(() => expect(warnings()).toEqual([msg('mediaPreview.openFailed')]));
  });
});

describe('the menu of a picture', () => {
  const names = ['copyImage', 'copyPath', 'saveAs', 'reveal', 'openDefault'].map((name) => msg(`mediaPreview.${name}`));

  it('can be walked with the keyboard, around both ends', async () => {
    await show({ media: first });
    await openMenu();
    expect(menu().map((item) => textOf(item))).toEqual(names);
    const at = () => textOf(document.activeElement);
    expect(at()).toBe(names[0]);
    expect(press(document.activeElement!, 'Enter').defaultPrevented).toBe(false);
    expect(at()).toBe(names[0]);
    expect(press(document.activeElement!, 'ArrowUp').defaultPrevented).toBe(true);
    expect(at()).toBe(names[4]);
    press(document.activeElement!, 'ArrowDown');
    expect(press(document.activeElement!, 'Tab').defaultPrevented).toBe(true);
    expect(at()).toBe(names[1]);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(at()).toBe(names[0]);
  });

  it('closes with Escape or a click elsewhere, leaves the picture open and gives the focus back', async () => {
    await show({ media: first });
    tool('mediaPreview.saveAs').focus();
    await openMenu();
    const conversation = vi.fn();
    document.addEventListener('keydown', conversation);
    expect(press(document.activeElement!, 'Escape').defaultPrevented).toBe(true);
    document.removeEventListener('keydown', conversation);
    await settle();
    expect(conversation).not.toHaveBeenCalled();
    expect(menu()).toEqual([]);
    expect(document.activeElement).toBe(tool('mediaPreview.saveAs'));

    await openMenu();
    menu()[1]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(menu()).toHaveLength(5);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    await settle();
    expect(menu()).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    expect(clipboard.write).not.toHaveBeenCalled();
  });

  it('copies the path of the picture', async () => {
    await show({ media: first });
    await openMenu();
    screen.getByRole('menuitem', { name: msg('mediaPreview.copyPath') }).click();
    await eventually(() => expect(clipboard.writeText.mock.calls).toEqual([['/srv/app/first.png']]));
    expect(menu()).toEqual([]);
    expect(warnings()).toEqual([]);

    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    await openMenu();
    screen.getByRole('menuitem', { name: msg('mediaPreview.copyPath') }).click();
    await eventually(() => expect(warnings()).toEqual([msg('mediaPreview.copyFailed')]));
  });

  it('is gone as soon as one of its actions is chosen', async () => {
    await show({ media: first });
    const outcomes = [
      { name: 'saveAs', done: () => expect(saved).toEqual(['first.jpg']) },
      { name: 'reveal', done: () => expect(reveal.mock.calls).toEqual([['/srv/app/first.png']]) },
      { name: 'openDefault', done: () => expect(openDefault.mock.calls).toEqual([['/srv/app/first.png']]) },
    ];
    for (const { name, done } of outcomes) {
      await openMenu();
      screen.getByRole('menuitem', { name: msg(`mediaPreview.${name}`) }).click();
      await settle();
      expect(menu()).toEqual([]);
      await eventually(done);
    }
    await openMenu();
    preview.options.onSlideChange!(0);
    await settle();
    expect(menu()).toEqual([]);
    expect(warnings()).toEqual([]);
  });
});

describe('a video shown large', () => {
  const opener = () => {
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    return button;
  };

  it('takes the focus, keeps it inside and gives it back when it closes', async () => {
    const button = opener();
    const before = openDialogCount.value;
    const shown = await show({ media: film, images: [first] });
    const dialog = screen.getByRole('dialog', { name: 'demo.mp4' });
    const closer = tool('model.close');
    expect(document.activeElement).toBe(closer);
    expect(openDialogCount.value).toBe(before + 1);
    const player = dialog.querySelector('video')!;
    player.tabIndex = 0;
    expect(press(closer, 'Tab').defaultPrevented).toBe(false);
    player.focus();
    expect(press(player, ' ').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(player);
    expect(press(player, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closer);
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    closer.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(player);
    button.focus();
    expect(press(button, 'Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closer);

    shown.unmount();
    expect(document.activeElement).toBe(button);
    expect(openDialogCount.value).toBe(before);
    button.remove();
  });

  it.each([
    { how: 'Escape', act: () => press(document.body, 'Escape'), times: 1 },
    { how: 'the close button', act: () => tool('model.close').click(), times: 1 },
    { how: 'a click beside it', act: () => screen.getByRole('dialog').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), times: 1 },
    { how: 'a click on its name', act: () => screen.getByText('demo.mp4').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })), times: 0 },
  ])('after $how is asked to close $times times', async ({ act, times }) => {
    await show({ media: film });
    act();
    expect(close).toHaveBeenCalledTimes(times);
  });
});
