import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi } from 'vitest';

import { parseDaemonFileUrl, type PromptPart } from '@moonshot-ai/kimi-code-sdk/lite';

import { KIMI_CODE_HOME_ENV } from '#/constant/app';
import { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import {
  extractMediaAttachments,
  findMediaPlaceholders,
  makeExtractionResendable,
  omitExpiredVideoFileRefs,
  pendingMediaIngestions,
  refreshExpiringImageFileRefs,
  rewriteMediaPlaceholders,
} from '#/tui/utils/image-placeholder';
import { getCacheDir } from '#/utils/paths';

function storeWith(
  bytes: Uint8Array,
  width = 640,
  height = 480,
): { store: ImageAttachmentStore; placeholder: string } {
  const store = new ImageAttachmentStore();
  const att = store.addImage(bytes, 'image/png', width, height);
  return { store, placeholder: att.placeholder };
}

function setupTempCache(): { cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'kimi-home-'));
  vi.stubEnv(KIMI_CODE_HOME_ENV, home);
  return {
    cleanup: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'kimi-src-'));
}

type VideoUrlPart = { type: 'video_url'; videoUrl: { url: string } };

function videoUrlFromParts(parts: unknown[]): string {
  const part = parts.find(
    (p): p is VideoUrlPart => (p as VideoUrlPart).type === 'video_url',
  );
  if (!part) throw new Error(`no video_url part found in: ${JSON.stringify(parts)}`);
  return part.videoUrl.url;
}

describe('omitExpiredVideoFileRefs', () => {
  it('omits an expired video only when its skill argument has a cached copy', () => {
    const store = new ImageAttachmentStore();
    const expired = store.addVideo('video/mp4', '/tmp/expired.mp4');
    const live = store.addVideo('video/mp4', '/tmp/live.mp4');
    store.completeVideo(expired, { fileId: 'file-expired', fileExpiresAt: Date.now() - 1 });
    store.completeVideo(live, { fileId: 'file-live', fileExpiresAt: Date.now() + 3600_000 });
    const parts: PromptPart[] = [
      { type: 'text', text: 'describe these videos' },
      { type: 'video_url', videoUrl: { url: 'kimi-file://file-expired' } },
      { type: 'video_url', videoUrl: { url: 'kimi-file://file-live' } },
      { type: 'video_url', videoUrl: { url: 'kimi-file://file-uncached' } },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQ==' } },
    ];
    expect(omitExpiredVideoFileRefs(parts, [expired, live])).toEqual([
      parts[0], parts[2], parts[3], parts[4],
    ]);
    expect(omitExpiredVideoFileRefs(parts, [])).toEqual(parts);
  });
});

describe('findMediaPlaceholders', () => {
  it('finds every marker of a text whose submission was refused partway through it', () => {
    const store = new ImageAttachmentStore();
    const image = store.addImage(new Uint8Array([1, 2, 3]), 'image/png', 80, 60);
    const video = store.addVideo('video/mp4', '/tmp/sample.mp4');
    video.pending = new Promise<void>(() => undefined);
    const text = `look ${image.placeholder} ${video.placeholder}`;
    expect(() => extractMediaAttachments(text, store)).toThrow(/still uploading/);
    expect(findMediaPlaceholders(text).map(({ kind, id }) => `${kind} #${id}`)).toEqual([
      `image #${image.id}`,
      `video #${video.id}`,
    ]);
  });
});

describe('extractMediaAttachments', () => {
  it('uses captured argument media after a reset without retaining a reused attachment id', () => {
    const { cleanup } = setupTempCache();
    try {
      const store = new ImageAttachmentStore();
      const original = store.addImage(new Uint8Array([1]), 'image/png', 1, 1);
      const extraction = extractMediaAttachments(original.placeholder, store);
      store.clear();
      const current = store.addImage(new Uint8Array([2]), 'image/png', 1, 1, 'file-current');
      expect(current.id).toBe(original.id);
      const later = store.addImage(new Uint8Array([3]), 'image/png', 1, 1);
      const rewrite = rewriteMediaPlaceholders(
        `${original.placeholder} ${later.placeholder}`, store, 'plain', extraction.mediaSnapshots,
      );
      expect(rewrite.text).toContain(later.placeholder);
      expect(rewrite.hasMedia).toBe(true);
      expect(readFileSync(rewrite.stagingPaths[0]!)).toEqual(Buffer.from([1]));
      expect(rewrite.imageAttachmentIds).toEqual([]);
      expect(rewrite.videoAttachmentIds).toEqual([]);
      expect(store.takeFileIds([current.id])).toEqual(['file-current']);
    } finally {
      cleanup();
    }
  });
  it('returns no parts and hasMedia=false for plain text', () => {
    const store = new ImageAttachmentStore();
    const r = extractMediaAttachments('hello world', store);
    expect(r.hasMedia).toBe(false);
    expect(r.parts).toEqual([]);
    expect(r.imageAttachmentIds).toEqual([]);
    expect(r.videoAttachmentIds).toEqual([]);
  });

  it('extracts a single matching placeholder into an image content part', () => {
    const { store, placeholder } = storeWith(new Uint8Array([0xaa, 0xbb]));
    const r = extractMediaAttachments(`describe ${placeholder} please`, store);
    expect(r.hasMedia).toBe(true);
    expect(r.imageAttachmentIds).toEqual([1]);
    expect(r.parts).toEqual([
      { type: 'text', text: 'describe ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
      { type: 'text', text: ' please' },
    ]);
  });

  it('keeps matched-placeholder order with multiple images', () => {
    const store = new ImageAttachmentStore();
    const a = store.addImage(new Uint8Array([1]), 'image/png', 10, 10);
    const b = store.addImage(new Uint8Array([2]), 'image/png', 20, 20);
    const text = `first ${a.placeholder} then ${b.placeholder} end`;
    const r = extractMediaAttachments(text, store);
    expect(r.imageAttachmentIds).toEqual([1, 2]);
    expect(r.parts).toEqual([
      { type: 'text', text: 'first ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQ==' } },
      { type: 'text', text: ' then ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,Ag==' } },
      { type: 'text', text: ' end' },
    ]);
  });

  it('keeps matched-placeholder order with mixed image and video attachments', () => {
    const store = new ImageAttachmentStore();
    const img = store.addImage(new Uint8Array([1]), 'image/png', 10, 10);
    const vid = store.addVideo('video/quicktime', '/tmp/clip.mov');
    store.completeVideo(vid, { fileId: 'file-v1' });
    const text = `first ${img.placeholder} then ${vid.placeholder} end`;
    const r = extractMediaAttachments(text, store);
    expect(r.imageAttachmentIds).toEqual([1]);
    expect(r.videoAttachmentIds).toEqual([2]);
    expect(r.parts).toEqual([
      { type: 'text', text: 'first ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQ==' } },
      { type: 'text', text: ' then ' },
      { type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } },
      { type: 'text', text: ' end' },
    ]);
  });

  it('leaves unresolved (typed by hand) placeholders as literal text', () => {
    const store = new ImageAttachmentStore();
    const r = extractMediaAttachments('try [image #999 (1×1)] and [video #42 clip.mov] now', store);
    expect(r.hasMedia).toBe(false);
    expect(r.parts).toEqual([]);
  });

  it('uses pasted image bytes in data URLs', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const { store, placeholder } = storeWith(bytes);
    const r = extractMediaAttachments(placeholder, store);
    expect(r.parts).toHaveLength(1);
    expect(r.parts[0]).toEqual({
      type: 'image_url',
      imageUrl: { url: 'data:image/png;base64,iVBORw==' },
    });
  });

  it('emits a bare kimi-file video_url part for an uploaded video', () => {
    const { cleanup } = setupTempCache();
    try {
      const store = new ImageAttachmentStore();
      const att = store.addVideo('video/mp4', '/tmp/sample.mp4');
      store.completeVideo(att, { fileId: 'file-v1' });
      const r = extractMediaAttachments(att.placeholder, store);
      expect(r.hasMedia).toBe(true);
      expect(r.videoAttachmentIds).toEqual([1]);
      expect(r.parts).toHaveLength(1);
      const part = r.parts[0] as VideoUrlPart;
      expect(part.type).toBe('video_url');
      expect(parseDaemonFileUrl(part.videoUrl.url)).toEqual({ fileId: 'file-v1' });
      expect(existsSync(getCacheDir())).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('refuses a video whose upload is still in flight', () => {
    const store = new ImageAttachmentStore();
    const att = store.addVideo('video/mp4', '/tmp/sample.mp4');
    att.pending = new Promise<void>(() => undefined);
    expect(() => extractMediaAttachments(att.placeholder, store)).toThrow(
      /still uploading/,
    );
  });

  it('refuses a video whose upload failed or is missing', () => {
    const store = new ImageAttachmentStore();
    const att = store.addVideo('video/mp4', '/tmp/sample.mp4');
    expect(() => extractMediaAttachments(att.placeholder, store)).toThrow(
      /could not be uploaded/,
    );
  });

  it('refuses a video whose staged upload is too close to expiry', () => {
    const store = new ImageAttachmentStore();
    const att = store.addVideo('video/mp4', '/tmp/sample.mp4');
    store.completeVideo(att, {
      fileId: 'file-v1',
      fileExpiresAt: Date.now() + 1_000,
    });
    expect(() => extractMediaAttachments(att.placeholder, store)).toThrow(/expired/);
  });

  it('expands an inline paste without adding a compression caption', () => {
    const store = new ImageAttachmentStore();
    const att = store.addImage(new Uint8Array([1, 2, 3]), 'image/png', 2600, 2600);

    const r = extractMediaAttachments(`look ${att.placeholder}`, store);

    expect(r.parts).toEqual([
      { type: 'text', text: 'look ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQID' } },
    ]);
  });

  it('adds no caption for an uncompressed image attachment', () => {
    const { store, placeholder } = storeWith(new Uint8Array([0xaa]));
    const r = extractMediaAttachments(placeholder, store);
    expect(r.parts).toHaveLength(1);
    expect(r.parts[0]?.type).toBe('image_url');
  });

  it('expands an uploaded (fileId) image into a bare kimi-file reference', () => {
    const { cleanup } = setupTempCache();
    try {
      const store = new ImageAttachmentStore();
      const att = store.addImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'image/png', 640, 480, 'file-1');
      const r = extractMediaAttachments(`describe ${att.placeholder} please`, store);
      expect(r.hasMedia).toBe(true);
      expect(r.imageAttachmentIds).toEqual([1]);
      expect(r.parts).toEqual([
        { type: 'text', text: 'describe ' },
        { type: 'image_url', imageUrl: { url: 'kimi-file://file-1' } },
        { type: 'text', text: ' please' },
      ]);
      expect(parseDaemonFileUrl('kimi-file://file-1')).toEqual({ fileId: 'file-1' });
      expect(existsSync(getCacheDir())).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('falls back to retained bytes when an uploaded image is too close to expiry', () => {
    const store = new ImageAttachmentStore();
    const att = store.addImage(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      'image/png',
      640,
      480,
      'file-1',
      1_060_000,
    );

    const parts = refreshExpiringImageFileRefs(
      [{ type: 'image_url', imageUrl: { url: 'kimi-file://file-1' } }],
      [att.id],
      store,
      1_000_000,
    );

    expect(parts).toEqual([
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw==' } },
    ]);
    expect(att.fileId).toBeUndefined();
    expect(att.fileExpiresAt).toBeUndefined();
  });

  it('rebuilds an uploaded image as inline bytes for a new-session resend', () => {
    const { cleanup } = setupTempCache();
    try {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      const store = new ImageAttachmentStore();
      const att = store.addImage(bytes, 'image/png', 640, 480, 'file-1');
      const extraction = extractMediaAttachments(att.placeholder, store);

      const resend = makeExtractionResendable(extraction);

      expect(resend.imageAttachmentIds).toEqual([]);
      expect(resend.parts).toContainEqual({
        type: 'image_url',
        imageUrl: { url: 'data:image/png;base64,iVBORw==' },
      });
    } finally {
      cleanup();
    }
  });

  it('rebuilds an uploaded paste as inline bytes without a compression caption for a new-session resend', () => {
    const store = new ImageAttachmentStore();
    const att = store.addImage(new Uint8Array([1, 2, 3]), 'image/png', 2600, 1300, 'file-1');
    const extraction = extractMediaAttachments(att.placeholder, store);

    const resend = makeExtractionResendable(extraction);

    expect(resend.imageAttachmentIds).toEqual([]);
    expect(resend.parts).toEqual([
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQID' } },
    ]);
  });

  it('keeps expanding an uploaded image as a bare reference when the cache dir is broken', () => {
    const { cleanup } = setupTempCache();
    try {
      writeFileSync(getCacheDir(), 'occupied');
      const store = new ImageAttachmentStore();
      const uploaded = store.addImage(new Uint8Array([1]), 'image/png', 10, 10, 'file-1');
      const plain = store.addImage(new Uint8Array([2]), 'image/png', 20, 20);
      const r = extractMediaAttachments(`${uploaded.placeholder} and ${plain.placeholder}`, store);
      expect(r.imageAttachmentIds).toEqual([1, 2]);
      expect(r.parts).toEqual([
        { type: 'image_url', imageUrl: { url: 'kimi-file://file-1' } },
        { type: 'text', text: ' and ' },
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,Ag==' } },
      ]);
    } finally {
      cleanup();
    }
  });

  it('stages nothing when a later video refuses the submission', () => {
    const { cleanup } = setupTempCache();
    try {
      const store = new ImageAttachmentStore();
      const first = store.addVideo('video/mp4', '/tmp/first.mp4');
      store.completeVideo(first, { fileId: 'file-v1' });
      const missing = store.addVideo('video/mp4', '/tmp/missing.mp4');

      expect(() =>
        extractMediaAttachments(`${first.placeholder} ${missing.placeholder}`, store),
      ).toThrow(/could not be uploaded/);
      expect(existsSync(getCacheDir())).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe('rewriteMediaPlaceholders', () => {
  it('returns plain text untouched with hasMedia=false', () => {
    const store = new ImageAttachmentStore();
    const r = rewriteMediaPlaceholders('just some args', store);
    expect(r.text).toBe('just some args');
    expect(r.hasMedia).toBe(false);
    expect(r.imageAttachmentIds).toEqual([]);
    expect(r.videoAttachmentIds).toEqual([]);
  });

  it('rewrites an image placeholder into a cache-path image tag', () => {
    const { cleanup } = setupTempCache();
    try {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      const { store, placeholder } = storeWith(bytes);
      const r = rewriteMediaPlaceholders(`look at ${placeholder} please`, store);
      expect(r.hasMedia).toBe(true);
      expect(r.imageAttachmentIds).toEqual([1]);
      const m = /^look at <image path="([^"]+)"><\/image> please$/.exec(r.text);
      if (!m) throw new Error(`no image tag found in: ${r.text}`);
      expect(m[1]!.startsWith(getCacheDir())).toBe(true);
      expect(m[1]!.endsWith('.png')).toBe(true);
      expect(new Uint8Array(readFileSync(m[1]!))).toEqual(bytes);
    } finally {
      cleanup();
    }
  });

  it('rewrites a video placeholder into a cache-path video tag', () => {
    const { cleanup } = setupTempCache();
    const srcDir = makeTempDir();
    try {
      const srcVideo = join(srcDir, 'clip.mov');
      writeFileSync(srcVideo, 'video-bytes');
      const store = new ImageAttachmentStore();
      const att = store.addVideo('video/quicktime', srcVideo);
      const r = rewriteMediaPlaceholders(att.placeholder, store);
      expect(r.hasMedia).toBe(true);
      expect(r.videoAttachmentIds).toEqual([1]);
      const m = /<video path="([^"]+)"><\/video>/.exec(r.text);
      if (!m) throw new Error(`no video tag found in: ${r.text}`);
      expect(m[1]!.startsWith(getCacheDir())).toBe(true);
      expect(readFileSync(m[1]!, 'utf8')).toBe('video-bytes');
    } finally {
      cleanup();
      rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it('leaves unresolved (typed by hand) placeholders as literal text', () => {
    const store = new ImageAttachmentStore();
    const text = 'try [image #999 (1×1)] and [video #42 clip.mov] now';
    const r = rewriteMediaPlaceholders(text, store);
    expect(r.text).toBe(text);
    expect(r.hasMedia).toBe(false);
  });

  it('preserves surrounding text verbatim across multiple attachments', () => {
    const { cleanup } = setupTempCache();
    try {
      const store = new ImageAttachmentStore();
      const a = store.addImage(new Uint8Array([1]), 'image/png', 10, 10);
      const b = store.addImage(new Uint8Array([2]), 'image/jpeg', 20, 20);
      const r = rewriteMediaPlaceholders(
        `first ${a.placeholder}   then ${b.placeholder} end`,
        store,
      );
      expect(r.imageAttachmentIds).toEqual([1, 2]);
      const tags = [...r.text.matchAll(/<image path="([^"]+)"><\/image>/g)];
      expect(tags).toHaveLength(2);
      expect(r.text.startsWith('first <image path=')).toBe(true);
      expect(r.text).toContain('>   then <image path=');
      expect(r.text.endsWith('> end')).toBe(true);
      expect(new Uint8Array(readFileSync(tags[0]![1]!))).toEqual(new Uint8Array([1]));
      expect(new Uint8Array(readFileSync(tags[1]![1]!))).toEqual(new Uint8Array([2]));
    } finally {
      cleanup();
    }
  });

  it("rewrites an image placeholder into an escape-proof plain reference in 'plain' style", () => {
    const { cleanup } = setupTempCache();
    try {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
      const { store, placeholder } = storeWith(bytes);
      const r = rewriteMediaPlaceholders(`look at ${placeholder}`, store, 'plain');
      expect(r.hasMedia).toBe(true);
      expect(r.imageAttachmentIds).toEqual([1]);
      expect(r.text).not.toMatch(/[<>&"]/);
      const m = /^look at Attached image file: (.+)$/.exec(r.text);
      if (!m) throw new Error(`no plain reference found in: ${r.text}`);
      expect(m[1]!.startsWith(getCacheDir())).toBe(true);
      expect(new Uint8Array(readFileSync(m[1]!))).toEqual(bytes);
    } finally {
      cleanup();
    }
  });

  it("rewrites a video placeholder into an escape-proof plain reference in 'plain' style", () => {
    const { cleanup } = setupTempCache();
    const srcDir = makeTempDir();
    try {
      const srcVideo = join(srcDir, 'clip.mov');
      writeFileSync(srcVideo, 'video-bytes');
      const store = new ImageAttachmentStore();
      const att = store.addVideo('video/quicktime', srcVideo);
      const r = rewriteMediaPlaceholders(att.placeholder, store, 'plain');
      expect(r.hasMedia).toBe(true);
      expect(r.videoAttachmentIds).toEqual([1]);
      expect(r.text).not.toMatch(/[<>&"]/);
      const m = /^Attached video file: (.+)$/.exec(r.text);
      if (!m) throw new Error(`no plain reference found in: ${r.text}`);
      expect(readFileSync(m[1]!, 'utf8')).toBe('video-bytes');
    } finally {
      cleanup();
      rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it("sanitizes XML boundary chars out of plain-style video cache names", () => {
    const { cleanup } = setupTempCache();
    const srcDir = makeTempDir();
    try {
      const srcVideo = join(srcDir, 'clip.mov');
      writeFileSync(srcVideo, 'video-bytes');
      const store = new ImageAttachmentStore();
      const att = store.addVideo('video/quicktime', srcVideo, 'clip<1>&.mov');
      const r = rewriteMediaPlaceholders(att.placeholder, store, 'plain');
      expect(r.text).not.toMatch(/[<>&"]/);
      const m = /^Attached video file: (.+)$/.exec(r.text);
      if (!m) throw new Error(`no plain reference found in: ${r.text}`);
      expect(readFileSync(m[1]!, 'utf8')).toBe('video-bytes');
    } finally {
      cleanup();
      rmSync(srcDir, { recursive: true, force: true });
    }
  });
});

describe('pendingMediaIngestions', () => {
  it('returns undefined for text without media placeholders', () => {
    const store = new ImageAttachmentStore();
    expect(pendingMediaIngestions('hello world', store, 5)).toBeUndefined();
  });

  it('returns undefined when no referenced image has a pending ingestion', () => {
    const { store, placeholder } = storeWith(new Uint8Array([0xaa, 0xbb]));
    expect(pendingMediaIngestions(`describe ${placeholder}`, store, 5)).toBeUndefined();
  });

  it('waits for a pending ingestion so extraction can use the daemon-ref form', async () => {
    const { store, placeholder } = storeWith(new Uint8Array([0xaa, 0xbb]));
    const att = store.get(1);
    if (att?.kind !== 'image') throw new Error('expected image attachment');
    let finish!: () => void;
    att.pending = new Promise<void>((resolve) => {
      finish = () => {
        att.fileId = 'file-1';
        att.fileExpiresAt = Date.now() + 60 * 60 * 1000;
        att.pending = undefined;
        resolve();
      };
    });

    const waited = pendingMediaIngestions(`describe ${placeholder}`, store, 1_000);
    if (waited === undefined) throw new Error('expected a pending wait');
    let settled = false;
    void waited.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);

    finish();
    await waited;
    expect(settled).toBe(true);

    const r = extractMediaAttachments(`describe ${placeholder}`, store);
    const part = r.parts.find((p) => p.type === 'image_url');
    expect(part?.type).toBe('image_url');
    if (part?.type !== 'image_url') throw new Error('expected an image part');
    expect(parseDaemonFileUrl(part.imageUrl.url)?.fileId).toBe('file-1');
  });

  it('waits for a pending video upload so extraction can use the daemon-ref form', async () => {
    const store = new ImageAttachmentStore();
    const att = store.addVideo('video/mp4', '/tmp/clip.mp4');
    let finish!: () => void;
    att.pending = new Promise<void>((resolve) => {
      finish = () => {
        store.completeVideo(att, { fileId: 'file-v1' });
        resolve();
      };
    });

    const waited = pendingMediaIngestions(`watch ${att.placeholder}`, store, 1_000);
    if (waited === undefined) throw new Error('expected a pending wait');
    finish();
    await waited;

    const r = extractMediaAttachments(`watch ${att.placeholder}`, store);
    expect(videoUrlFromParts(r.parts)).toBe('kimi-file://file-v1');
  });

  it('bounds the wait by the timeout so a slow ingestion extracts to the inline form', async () => {
    const { store, placeholder } = storeWith(new Uint8Array([0xaa, 0xbb]));
    const att = store.get(1);
    if (att?.kind !== 'image') throw new Error('expected image attachment');
    att.pending = new Promise<void>(() => undefined);

    const start = Date.now();
    const waited = pendingMediaIngestions(`describe ${placeholder}`, store, 20);
    if (waited === undefined) throw new Error('expected a pending wait');
    await waited;
    expect(Date.now() - start).toBeLessThan(1_000);

    const r = extractMediaAttachments(`describe ${placeholder}`, store);
    const part = r.parts.find((p) => p.type === 'image_url');
    if (part?.type !== 'image_url') throw new Error('expected an image part');
    expect(part.imageUrl.url.startsWith('data:image/png;base64,')).toBe(true);
  });
});
