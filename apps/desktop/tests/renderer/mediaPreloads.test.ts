// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVideoThumbnail } from '../../src/renderer/client/lib';
import { preloadAnnouncementMedia } from '../../src/renderer/lib/desktopAnnouncement';

const VIDEO = new Blob(['clip'], { type: 'video/mp4' });

let videos: HTMLVideoElement[];
let drawn: unknown[][];
let exported: unknown[][];
let sizes: string[];
let context: { drawImage: (...args: unknown[]) => void } | null;
const revoke = vi.fn();
const createUrl = vi.fn(() => 'blob:clip');

function describeVideo(video: HTMLVideoElement, info: { duration: number; videoWidth: number; videoHeight: number }): void {
  for (const [key, value] of Object.entries(info)) Object.defineProperty(video, key, { configurable: true, value });
}

beforeEach(() => {
  videos = [];
  drawn = [];
  exported = [];
  sizes = [];
  context = { drawImage: (...args) => { drawn.push(args.slice(1)); } };
  revoke.mockReset();
  createUrl.mockClear();
  vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: createUrl, revokeObjectURL: revoke }));
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function load(this: HTMLMediaElement) {
    if (!videos.includes(this as HTMLVideoElement)) videos.push(this as HTMLVideoElement);
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => context as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function toDataURL(this: HTMLCanvasElement, ...args: unknown[]) {
    sizes.push(`${this.width}x${this.height}`);
    exported.push(args);
    return 'data:image/jpeg;base64,thumb';
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('preview picture of an attached video', () => {
  it.each([
    { name: 'a wide clip', info: { duration: 12, videoWidth: 1920, videoHeight: 1080 }, at: 0.1, size: '160x90' },
    { name: 'a tall and very short clip', info: { duration: 0.16, videoWidth: 540, videoHeight: 960 }, at: 0.08, size: '90x160' },
    { name: 'a clip smaller than the preview', info: { duration: 3, videoWidth: 80, videoHeight: 60 }, at: 0.1, size: '80x60' },
  ])('takes a frame just after the start and keeps the proportions of $name', async ({ info, at, size }) => {
    const thumbnail = createVideoThumbnail(VIDEO);
    const video = videos[0]!;
    expect(createUrl).toHaveBeenCalledExactlyOnceWith(VIDEO);
    expect(video.getAttribute('src')).toBe('blob:clip');
    expect(video.muted).toBe(true);
    describeVideo(video, info);
    video.dispatchEvent(new Event('loadeddata'));
    await vi.waitFor(() => expect(video.currentTime).toBeCloseTo(at));
    expect(drawn).toEqual([]);
    video.dispatchEvent(new Event('seeked'));
    await expect(thumbnail).resolves.toBe('data:image/jpeg;base64,thumb');
    expect(sizes).toEqual([size]);
    expect(drawn).toEqual([[0, 0, ...size.split('x').map(Number)]]);
    expect(exported[0]?.[0]).toBe('image/jpeg');
    expect(video.hasAttribute('src')).toBe(false);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:clip');
  });

  it('uses the first frame as it is when the clip has no length', async () => {
    const thumbnail = createVideoThumbnail(VIDEO);
    describeVideo(videos[0]!, { duration: Number.NaN, videoWidth: 320, videoHeight: 320 });
    videos[0]!.dispatchEvent(new Event('loadeddata'));
    await expect(thumbnail).resolves.toBe('data:image/jpeg;base64,thumb');
    expect(sizes).toEqual(['160x160']);
    expect(videos[0]!.currentTime).toBe(0);
  });

  it('goes without a picture when the clip only has sound or nothing can be drawn', async () => {
    const soundOnly = createVideoThumbnail(VIDEO);
    describeVideo(videos[0]!, { duration: 0.05, videoWidth: 0, videoHeight: 0 });
    videos[0]!.dispatchEvent(new Event('loadeddata'));
    await expect(soundOnly).resolves.toBeUndefined();

    context = null;
    const undrawable = createVideoThumbnail(VIDEO);
    describeVideo(videos[1]!, { duration: 0.05, videoWidth: 640, videoHeight: 480 });
    videos[1]!.dispatchEvent(new Event('loadeddata'));
    await expect(undrawable).resolves.toBeUndefined();
    expect(exported).toEqual([]);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it('gives up and lets go of the clip when it cannot be read, takes too long or is removed', async () => {
    const broken = createVideoThumbnail(VIDEO);
    videos[0]!.dispatchEvent(new Event('error'));
    await expect(broken).resolves.toBeUndefined();

    const removal = new AbortController();
    const removed = createVideoThumbnail(VIDEO, removal.signal);
    removal.abort();
    await expect(removed).resolves.toBeUndefined();

    const removedWhileSeeking = new AbortController();
    const seeking = createVideoThumbnail(VIDEO, removedWhileSeeking.signal);
    describeVideo(videos[2]!, { duration: 5, videoWidth: 640, videoHeight: 480 });
    videos[2]!.dispatchEvent(new Event('loadeddata'));
    removedWhileSeeking.abort();
    await expect(seeking).resolves.toBeUndefined();

    vi.useFakeTimers();
    const settled = vi.fn();
    const stuck = createVideoThumbnail(VIDEO).then(settled);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await stuck;
    expect(settled).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(videos.map((video) => video.hasAttribute('src'))).toEqual([false, false, false, false]);
    expect(revoke).toHaveBeenCalledTimes(4);
    expect(exported).toEqual([]);

    await expect(createVideoThumbnail(VIDEO, removal.signal)).resolves.toBeUndefined();
    expect(createUrl).toHaveBeenCalledTimes(4);
  });
});

describe('picture or video of a desktop announcement', () => {
  let images: Array<{ src: string; onload: (() => void) | null; onerror: (() => void) | null }>;

  beforeEach(() => {
    images = [];
    vi.stubGlobal('Image', class {
      src = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        images.push(this);
      }
    });
  });

  it.each([
    { event: 'load' as const, ready: true },
    { event: 'error' as const, ready: false },
  ])('is ready to show only if its picture loads ($event)', async ({ event, ready }) => {
    const loaded = preloadAnnouncementMedia({ type: 'image', url: 'https://cdn.example.com/popup.png' });
    expect(images[0]!.src).toBe('https://cdn.example.com/popup.png');
    const handler = event === 'load' ? images[0]!.onload : images[0]!.onerror;
    handler!();
    await expect(loaded).resolves.toBe(ready);
    expect([images[0]!.onload, images[0]!.onerror]).toEqual([null, null]);
  });

  it.each([
    { event: 'loadeddata', ready: true },
    { event: 'error', ready: false },
  ])('is ready to show only if its video starts loading ($event)', async ({ event, ready }) => {
    const video = document.createElement('video');
    vi.spyOn(document, 'createElement').mockReturnValueOnce(video);
    const loaded = preloadAnnouncementMedia({ type: 'video', url: 'https://cdn.example.com/popup.mp4' });
    expect(video.src).toBe('https://cdn.example.com/popup.mp4');
    expect(video.muted).toBe(true);
    video.dispatchEvent(new Event(event));
    video.dispatchEvent(new Event(ready ? 'error' : 'loadeddata'));
    await expect(loaded).resolves.toBe(ready);
    expect(video.hasAttribute('src')).toBe(false);
  });

  it('is skipped when nothing has loaded within ten seconds', async () => {
    vi.useFakeTimers();
    const settled = vi.fn();
    void preloadAnnouncementMedia({ type: 'image', url: 'https://cdn.example.com/slow.png' }).then(settled);
    await vi.advanceTimersByTimeAsync(9_900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toHaveBeenCalledExactlyOnceWith(false);
  });
});
