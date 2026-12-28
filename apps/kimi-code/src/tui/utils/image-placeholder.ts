import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PromptPart } from '@moonshot-ai/kimi-code-sdk';
import { buildDaemonFileUrl, buildMediaPathTag } from '@moonshot-ai/kimi-code-sdk/lite';

import { t } from '#/tui/i18n';
import { getCacheDir } from '#/utils/paths';

import { MEDIA_FILE_REF_MIN_REMAINING_MS } from '../constant/media';
import type {
  ImageAttachment,
  ImageAttachmentStore,
  MediaAttachment,
  VideoAttachment,
} from './image-attachment-store';

const PLACEHOLDER_REGEX = /\[(image|video) #(\d+) (?:(\(\d+×\d+\))|([^\]]+))\]/g;

export interface MediaPlaceholder {
  readonly kind: 'image' | 'video';
  readonly id: number;
  readonly start: number;
  readonly end: number;
}

export function findMediaPlaceholders(text: string): MediaPlaceholder[] {
  return Array.from(text.matchAll(new RegExp(PLACEHOLDER_REGEX)), (match) => ({
    kind: match[1] === 'video' ? 'video' : 'image',
    id: Number(match[2]),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

export interface ExtractionResult {
  parts: PromptPart[];
  hasMedia: boolean;
  imageAttachmentIds: number[];
  videoAttachmentIds: number[];
  imageSnapshots: ImageResendSnapshot[];
  mediaSnapshots?: readonly MediaAttachment[];
  mediaGeneration?: number;
}

export interface ImageResendSnapshot {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
}

export function extractMediaAttachments(
  text: string,
  store: ImageAttachmentStore,
): ExtractionResult {
  const parts: PromptPart[] = [];
  const imageAttachmentIds: number[] = [];
  const videoAttachmentIds: number[] = [];
  const imageSnapshots: ImageResendSnapshot[] = [];
  const mediaSnapshots: MediaAttachment[] = [];
  let cursor = 0;
  let hasMedia = false;

  PLACEHOLDER_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_REGEX.exec(text)) !== null) {
    const [literal, kind, idStr] = match;
    if (kind !== 'image' && kind !== 'video') continue;
    if (idStr === undefined) continue;
    const id = Number.parseInt(idStr, 10);
    const attachment = store.get(id);
    if (attachment === undefined) continue;
    if (attachment.kind !== kind) continue;
    mediaSnapshots.push(attachment);
    const before = text.slice(cursor, match.index);
    pushText(parts, before);
    if (attachment.kind === 'video') {
      parts.push(videoPartForAttachment(attachment));
      videoAttachmentIds.push(id);
    } else {
      imageSnapshots.push({
        bytes: attachment.bytes,
        mime: attachment.mime,
        width: attachment.width,
        height: attachment.height,
      });
      if (attachment.fileId !== undefined) {
        parts.push({
          type: 'image_url',
          imageUrl: { url: buildDaemonFileUrl(attachment.fileId) },
        });
      } else {
        parts.push(imagePartForAttachment(attachment));
      }
      imageAttachmentIds.push(id);
    }
    hasMedia = true;
    cursor = match.index + literal.length;
  }
  const tail = text.slice(cursor);
  pushText(parts, tail);

  store.retainFileIds([...imageAttachmentIds, ...videoAttachmentIds]);
  const freshParts = refreshExpiringImageFileRefs(parts, imageAttachmentIds, store);
  return {
    parts: hasMedia ? freshParts : [],
    hasMedia,
    imageAttachmentIds,
    videoAttachmentIds,
    imageSnapshots,
    mediaSnapshots: mediaSnapshots.length > 0 ? mediaSnapshots : undefined,
    mediaGeneration: store.generation,
  };
}

export function pendingMediaIngestions(
  text: string,
  store: ImageAttachmentStore,
  timeoutMs: number,
): Promise<void> | undefined {
  const pendings: Promise<void>[] = [];
  PLACEHOLDER_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PLACEHOLDER_REGEX.exec(text)) !== null) {
    const [, kind, idStr] = match;
    if (kind !== 'image' && kind !== 'video') continue;
    if (idStr === undefined) continue;
    const attachment = store.get(Number.parseInt(idStr, 10));
    if (attachment?.kind === kind && attachment.pending !== undefined) {
      pendings.push(attachment.pending);
    }
  }
  if (pendings.length === 0) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.allSettled(pendings).then(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

export function refreshExpiringImageFileRefs(
  parts: readonly PromptPart[],
  imageAttachmentIds: readonly number[],
  store: ImageAttachmentStore,
  now = Date.now(),
): PromptPart[] {
  if (imageAttachmentIds.length === 0) return [...parts];
  let imageIndex = 0;
  let changed = false;
  const next = parts.map((part) => {
    if (part.type !== 'image_url') return part;
    const attachmentId = imageAttachmentIds[imageIndex++];
    if (attachmentId === undefined || !part.imageUrl.url.startsWith('kimi-file://')) return part;
    const attachment = store.get(attachmentId);
    if (attachment?.kind !== 'image') return part;

    const fileId = attachment.fileId;
    const expiresAt = attachment.fileExpiresAt;
    const usable =
      fileId !== undefined &&
      (expiresAt === undefined || expiresAt - now > MEDIA_FILE_REF_MIN_REMAINING_MS);
    if (usable) {
      const url = buildDaemonFileUrl(fileId);
      if (url === part.imageUrl.url) return part;
      changed = true;
      return { ...part, imageUrl: { ...part.imageUrl, url } };
    }

    attachment.fileId = undefined;
    attachment.fileExpiresAt = undefined;
    changed = true;
    return imagePartForAttachment(attachment);
  });
  return changed ? next : [...parts];
}

export function makeExtractionResendable(extraction: ExtractionResult): ExtractionResult {
  if (extraction.imageSnapshots.length === 0) return extraction;

  let imageIndex = 0;
  const parts: PromptPart[] = [];
  for (const part of extraction.parts) {
    if (part.type !== 'image_url') {
      parts.push(part);
      continue;
    }
    const snapshot = extraction.imageSnapshots[imageIndex++];
    if (snapshot === undefined || !part.imageUrl.url.startsWith('kimi-file://')) {
      parts.push(part);
      continue;
    }
    parts.push({
      ...part,
      imageUrl: {
        ...part.imageUrl,
        url: `data:${snapshot.mime};base64,${Buffer.from(snapshot.bytes).toString('base64')}`,
      },
    });
  }

  return {
    ...extraction,
    parts,
    imageAttachmentIds: [],
  };
}

export interface MediaTagRewriteResult {
  text: string;
  hasMedia: boolean;
  imageAttachmentIds: number[];
  videoAttachmentIds: number[];
  stagingPaths: string[];
  cachedVideos: VideoAttachment[];
}

export type MediaReferenceStyle = 'tag' | 'plain';

export function rewriteMediaPlaceholders(
  text: string,
  store: ImageAttachmentStore,
  style: MediaReferenceStyle = 'tag',
  mediaSnapshots?: readonly MediaAttachment[],
): MediaTagRewriteResult {
  const imageAttachmentIds: number[] = [];
  const videoAttachmentIds: number[] = [];
  const stagingPaths: string[] = [];
  const cachedVideos: VideoAttachment[] = [];
  let cursor = 0;
  let out = '';

  try {
    PLACEHOLDER_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PLACEHOLDER_REGEX.exec(text)) !== null) {
      const [literal, kind, idStr] = match;
      if (kind !== 'image' && kind !== 'video') continue;
      if (idStr === undefined) continue;
      const id = Number.parseInt(idStr, 10);
      const attachment = mediaSnapshots === undefined
        ? store.get(id)
        : mediaSnapshots.find((snapshot) => snapshot.id === id);
      if (attachment === undefined) continue;
      if (attachment.kind !== kind) continue;
      out += text.slice(cursor, match.index);
      if (attachment.kind === 'video') {
        const path = materializeVideoToCache(attachment, style === 'plain');
        stagingPaths.push(path);
        out +=
          style === 'plain'
            ? formatMediaReference('video', path)
            : buildMediaPathTag('video', path);
        cachedVideos.push(attachment);
        if (store.get(id) === attachment) videoAttachmentIds.push(id);
      } else {
        const path = materializeImageToCache(attachment);
        stagingPaths.push(path);
        out +=
          style === 'plain'
            ? formatMediaReference('image', path)
            : buildMediaPathTag('image', path);
        if (store.get(id) === attachment) imageAttachmentIds.push(id);
      }
      cursor = match.index + literal.length;
    }

    const hasMedia = stagingPaths.length > 0;
    store.retainFileIds(imageAttachmentIds);
    return {
      text: hasMedia ? out + text.slice(cursor) : text,
      hasMedia,
      imageAttachmentIds,
      videoAttachmentIds,
      stagingPaths,
      cachedVideos,
    };
  } catch (error) {
    cleanupStagingPaths(stagingPaths);
    throw error;
  }
}

export function omitExpiredVideoFileRefs(
  parts: readonly PromptPart[],
  cachedVideos: readonly VideoAttachment[],
): PromptPart[] {
  const expiredUrls = new Set(
    cachedVideos.flatMap((attachment) =>
      attachment.fileId !== undefined &&
      attachment.fileExpiresAt !== undefined &&
      attachment.fileExpiresAt - Date.now() <= MEDIA_FILE_REF_MIN_REMAINING_MS
        ? [buildDaemonFileUrl(attachment.fileId)]
        : [],
    ),
  );
  return parts.filter((part) => part.type !== 'video_url' || !expiredUrls.has(part.videoUrl.url));
}

function cleanupStagingPaths(paths: readonly string[]): void {
  for (const path of paths) {
    try {
      unlinkSync(path);
    } catch {}
  }
}

function pushText(parts: PromptPart[], segment: string): void {
  if (segment.length === 0) return;
  if (segment.trim().length === 0) return;
  const last = parts.at(-1);
  if (last?.type === 'text') {
    parts[parts.length - 1] = { type: 'text', text: last.text + segment };
    return;
  }
  parts.push({ type: 'text', text: segment });
}

function imagePartForAttachment(att: ImageAttachment): Extract<PromptPart, { type: 'image_url' }> {
  const base64 = Buffer.from(att.bytes).toString('base64');
  return {
    type: 'image_url',
    imageUrl: { url: `data:${att.mime};base64,${base64}` },
  };
}

function videoPartForAttachment(att: VideoAttachment): PromptPart {
  const fileId = att.fileId;
  const expired =
    att.fileExpiresAt !== undefined &&
    att.fileExpiresAt - Date.now() <= MEDIA_FILE_REF_MIN_REMAINING_MS;
  if (fileId !== undefined && !expired) {
    return {
      type: 'video_url',
      videoUrl: { url: buildDaemonFileUrl(fileId) },
    };
  }
  if (att.pending !== undefined) {
    throw new Error(
      t({
        en: `Video "${att.label}" is still uploading; try again in a moment.`,
        zh: `视频「${att.label}」还在上传，稍后再试。`,
      }),
    );
  }
  throw new Error(
    expired
      ? t({
          en: `Video "${att.label}" expired before it was sent; paste it again.`,
          zh: `视频「${att.label}」发送前已过期，请重新粘贴。`,
        })
      : t({
          en: `Video "${att.label}" could not be uploaded; paste it again.`,
          zh: `视频「${att.label}」上传失败，请重新粘贴。`,
        }),
  );
}

function materializeVideoToCache(att: VideoAttachment, escapeProofName = false): string {
  const cacheDir = getCacheDir();
  mkdirSync(cacheDir, { recursive: true });
  const label = escapeProofName ? att.label.replaceAll(/[<>&"]/g, '_') : att.label;
  const target = join(cacheDir, `${randomUUID()}-${label}`);
  copyFileSync(att.sourcePath, target);
  return target;
}

const IMAGE_MIME_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/tiff': 'tif',
};

export function imageExtensionForMime(mime: string): string {
  return IMAGE_MIME_EXTENSION[mime.trim().toLowerCase()] ?? 'img';
}

function materializeImageToCache(att: ImageAttachment): string {
  const cacheDir = getCacheDir();
  mkdirSync(cacheDir, { recursive: true });
  const target = join(cacheDir, `${randomUUID()}.${imageExtensionForMime(att.mime)}`);
  writeFileSync(target, att.bytes);
  return target;
}

function formatMediaReference(kind: 'image' | 'video', path: string): string {
  return `Attached ${kind} file: ${path}`;
}
