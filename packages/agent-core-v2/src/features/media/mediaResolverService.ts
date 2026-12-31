import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { abortable } from '#/_base/utils/abort';
import { defineState } from '#/state/state';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentBlobService, MISSING_MEDIA_PLACEHOLDER } from '#/agent/blob/agentBlobService';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { WarningIssued } from '#/features/agentProfile/agent/profileOps';
import { IFileService } from '#/features/files/app/fileService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ImageUploadUnsupportedError } from '#/features/providerCatalog/catalog/errors';
import {
  isMediaPart,
  mediaKindOfPart,
  mediaOmissionOf,
  mediaPlaceholderText,
  type ContentPart,
  type MediaPart,
  type MediaPlaceholderReason,
  type Message,
} from '@moonshot-ai/core/llm/message';
import {
  sniffMediaMetadataFromBytes,
  sniffMediaMetadataFromDataUrl,
  type MediaMetadata,
} from '@moonshot-ai/core/llm/media-metadata';
import { inlineMediaOf, mediaFileIdOf, mediaUrlOf } from '@moonshot-ai/core/llm/protocol/kit/media';
import { MediaUploadFailedError, type LlmRequest } from '@moonshot-ai/core/llm/request';
import { requestModelOf, type RequestModel } from '#/features/providerCatalog/catalog/requester';
import { getProviderDefinition } from '#/features/providerCatalog/catalog/provider/provider-definition';
import { runWithCredentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import {
  imageUploaderFor,
  mediaAcceptsMime,
  mediaAcceptsSource,
  mediaCredentialProvider,
  mediaSupportForRequest,
  supportsLlmUpload,
  uploadFailureCheckFor,
  videoUploaderFor,
  type ImageUploader,
  type MediaKindSupport,
  type MediaPosition,
} from '#/features/providerCatalog/catalog/model/media';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionContext } from '#/session/sessionContext/sessionContext';

import { detectFileType, MEDIA_SNIFF_BYTES, sniffImageDimensions, sniffMediaFromMagic } from './file-type';
import {
  buildCompressedImageCaption,
  compressImageForModel,
  IMAGE_COMPRESSION_CAPTION_OPENING,
  isRecodableImage,
} from './image-compress';
import {
  decodeBase64Prefix,
  isDataUrl,
  isModelAcceptedImageMime,
  normalizeImageMime,
  parseImageDataUrl,
  providerImagePolicy,
} from './image-format-policy';
import { IImageLimitsService } from './imageLimits';
import {
  AUDIO_MIME_BY_SUFFIX,
  buildDaemonFileUrl,
  buildMediaOpenTag,
  buildMediaTag,
  type DaemonFileRef,
  daemonFileRefFromPart,
  matchSingleMediaPathTag,
  type MediaDeliveryBudget,
  mediaExtensionForMime,
  type MediaLabel,
  mediaNameOf,
  parseDaemonFileUrl,
} from './mediaRef';
import { ISessionMediaStore } from './sessionMediaStore';
import { fetchRemoteImage, isHttpUrl, RemoteImageFetchError } from './remoteImage';
import { IAgentMediaResolverService } from './mediaResolver';
import { createVideoUploader } from './registerMediaTools';
import {
  inlineVideoPart,
  inlineVideoSupportedForProtocol,
  isMediaUploadAuthError,
  isMediaUploadRejectedError,
  isVideoUploadUnsupportedError,
} from './videoUpload';

const VIDEO_CACHE_SCOPE = 'video-upload-cache';
const IMAGE_CACHE_SCOPE = 'image-upload-cache';
const IMAGE_FIT_CACHE_SCOPE = 'image-fit-cache';
const REFUSED_VIDEO_SCOPE = 'refused-videos';
const UPLOAD_STATUS_CHECK_CONCURRENCY = 4;
const UPLOAD_STATUS_CHECK_TIMEOUT_MS = 5_000;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VIDEO_UNAVAILABLE_TEXT =
  '[video omitted: the uploaded file is no longer available]';
const IMAGE_UNAVAILABLE_TEXT =
  '[image omitted: the uploaded file is no longer available]';
const AUDIO_UNAVAILABLE_TEXT =
  '[audio omitted: the uploaded file is no longer available]';
const IMAGE_MEMO_MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_MEMO_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const REQUEST_MEDIA_BUDGET_BYTES = 20 * 1024 * 1024;
const REQUEST_MEDIA_BUDGET_LOW_BYTES = 10 * 1024 * 1024;
const REMOTE_IMAGE_UNSUPPORTED_REASON =
  'the current model does not support image input; use a model with image input capability or convert the file to text';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const mediaResolvedKey = defineState<Map<string, ContentPart>>(
  'media.resolved',
  () => new Map(),
);

export const mediaBudgetDroppedKey = defineState<Set<string>>(
  'media.budgetDropped',
  () => new Set(),
);

type ResolvedMediaKind = 'image' | 'video' | 'audio';

interface UploadCoords {
  readonly scope: string;
  readonly cacheKey: string;
}

function inlineOnlyUploadKey(coords: UploadCoords): string {
  return `${coords.scope}\0${coords.cacheKey}`;
}

/**
 * Older versions stored `inline-only` for every .mov, because they uploaded it under a name the service refuses. Videos
 * have a key of their own since then, so that those get another try.
 */
function inlineOnlyUploadBlobKey({ scope, cacheKey }: UploadCoords): string {
  return blobKey(`${scope === VIDEO_CACHE_SCOPE ? 'inline-only-video' : 'inline-only'}\0${cacheKey}`);
}

interface MediaBudgetEntry {
  readonly messageIndex: number;
  readonly slotIndex: number;
  readonly key: string;
  readonly kind: ResolvedMediaKind;
  readonly label: MediaLabel;
  readonly bytes: number;
  readonly videoSeconds: number;
}

interface ResolvedMedia {
  readonly part: ContentPart;
  readonly caption?: string;
}

interface ImageFitSpec {
  readonly maxEdge: number;
  readonly byteBudget?: number;
}

interface FittedImage {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly caption?: string;
}

type FitOutcome =
  | { readonly kind: 'unchanged'; readonly undecodable: boolean }
  | ({ readonly kind: 'fitted' } & FittedImage);

interface ImageResolveSource {
  readonly cacheId: string;
  readonly budget?: MediaDeliveryBudget;
  readonly inlineImageUrl?: Extract<ContentPart, { type: 'image_url' }>['imageUrl'];
  readonly load: (signal?: AbortSignal) => Promise<{ readonly bytes: Buffer; readonly filename: string }>;
  readonly resolveOriginalRef: () => Promise<string | undefined>;
}

interface StoredFitMetadata {
  readonly mimeType: string;
  readonly caption?: string;
}

interface PendingFit {
  readonly promise: Promise<FitOutcome>;
  readonly controller: AbortController;
  waiters: number;
}

interface CachedUploadRecord {
  readonly llmFileId: string;
  readonly media?: MediaMetadata;
  readonly caption?: string;
}

export class AgentMediaResolverService implements IAgentMediaResolverService {
  declare readonly _serviceBrand: undefined;
  private readonly fitCacheScope: string;
  private readonly refusedVideoScope: string;

  constructor(
    @IFileService private readonly files: IFileService,
    @IBlobStore private readonly blobs: IBlobStore,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionMediaStore private readonly mediaStore: ISessionMediaStore,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentEnvironmentBindingService private readonly environmentBinding: IAgentEnvironmentBindingService,
    @IAgentBlobService private readonly blobService: IAgentBlobService,
    @IImageLimitsService private readonly imageLimits: IImageLimitsService,
    @ISessionContext sessionContext: ISessionContext,
  ) {
    this.fitCacheScope = sessionContext.scope(IMAGE_FIT_CACHE_SCOPE);
    this.refusedVideoScope = sessionContext.scope(REFUSED_VIDEO_SCOPE);
    this.states.contributeState(mediaResolvedKey);
    this.states.contributeState(mediaBudgetDroppedKey);
  }

  private get resolved(): Map<string, ContentPart> {
    return this.states.get(mediaResolvedKey);
  }

  private get budgetDropped(): Set<string> {
    return this.states.get(mediaBudgetDroppedKey);
  }

  private readonly imageMemo = new Map<
    string,
    { resolved: ResolvedMedia; bytes: number; mimeType: string }
  >();
  private imageMemoBytes = 0;
  private readonly imageUploadUnsupported = new Set<string>();
  private readonly uploadCoords = new WeakMap<ContentPart, UploadCoords>();
  private readonly inlineOnlyUploads = new Set<string>();
  private readonly videoBudgetWarned = new Set<string>();
  private readonly refusedVideos = new Set<string>();
  private readonly videoUploadWarned = new Set<string>();
  private readonly materializedBlobRefs = new Map<string, Promise<DaemonFileRef | null>>();
  private readonly localizedRemoteImages = new Map<string, Promise<DaemonFileRef>>();
  private readonly persistedInlineOriginals = new Map<string, Promise<string | undefined>>();
  private readonly fitCaptions = new Map<string, string | null>();
  private readonly pendingFits = new Map<string, PendingFit>();

  async resolve(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
  ): Promise<readonly Message[]> {
    const includeLocalPaths = this.environmentBinding.current.environmentId === LOCAL_ENVIRONMENT_ID;
    const requestModel = requestModelOf(request);
    const maxVideoDurationSeconds = requestModel.providerType === undefined
      ? undefined
      : (
          getProviderDefinition(requestModel.providerType, requestModel.protocol) ??
          getProviderDefinition(requestModel.providerType)
        )?.maxVideoDurationSeconds;
    const described = new Map<string, MediaLabel>();
    const describeMedia = async (fileId: string): Promise<MediaLabel> => {
      const cached = described.get(fileId);
      if (cached !== undefined) return cached;
      const file = await this.mediaStore.open(fileId);
      const details = {
        name: file?.name,
        path: includeLocalPaths
          ? (file === undefined ? await this.mediaStore.resolveDisplayPath(fileId) : file.path)
          : undefined,
      };
      described.set(fileId, details);
      return details;
    };
    const slots: ContentPart[][][] = [];
    const changedMessages = new Set<number>();
    const budgetEntries: MediaBudgetEntry[] = [];
    for (const [messageIndex, message] of messages.entries()) {
      const messageSlots: ContentPart[][] = [];
      slots.push(messageSlots);
      const user = message.role === 'user';
      const position: MediaPosition = message.role === 'tool' ? 'tool_result' : 'content';
      for (const [partIndex, part] of message.content.entries()) {
        if (!isMediaPart(part)) {
          messageSlots.push([part]);
          continue;
        }
        const kind = mediaKindOfPart(part);
        const explicitName = user ? mediaNameOf(part) : undefined;
        const previous = message.content[partIndex - 1];
        const omitted = mediaOmissionOf(part);
        let daemonRef =
          part.type === 'audio_url'
            ? parseDaemonFileUrl(part.audioUrl.url)
            : daemonFileRefFromPart(part)?.ref;
        let hydratedBlobRef = false;
        const url = mediaUrlOf(part);
        if (daemonRef === undefined && (this.blobService.isBlobRef(url) || url === MISSING_MEDIA_PLACEHOLDER)) {
          if (omitted === undefined) {
            const pending = this.materializeBlobRef(part);
            daemonRef = (signal === undefined ? await pending : await abortable(pending, signal)) ?? undefined;
            hydratedBlobRef = daemonRef !== undefined;
          }
          if (daemonRef === undefined) {
            messageSlots.push([omittedMediaText(kind, omitted ?? 'unavailable', {})]);
            changedMessages.add(messageIndex);
            continue;
          }
        }
        if (daemonRef === undefined && omitted === undefined && part.type === 'image_url' && isHttpUrl(url)) {
          const model = requestModelOf(request);
          if (
            model.spec.capability?.image_in !== true ||
            mediaSupportForRequest(request, 'image', position) === undefined
          ) {
            this.telemetry.track2('media_resolve_fallback', {
              kind: 'image',
              reason: 'unsupported',
              model: model.spec.name,
            });
            messageSlots.push([remoteImageText(url, REMOTE_IMAGE_UNSUPPORTED_REASON)]);
            changedMessages.add(messageIndex);
            continue;
          }
          try {
            const pending = this.localizeRemoteImage(url, model);
            daemonRef = signal === undefined ? await pending : await abortable(pending, signal);
            hydratedBlobRef = true;
          } catch (error) {
            signal?.throwIfAborted();
            const reason = error instanceof RemoteImageFetchError ? error.message : 'download failed';
            messageSlots.push([remoteImageText(url, `remote image could not be downloaded (${reason})`)]);
            changedMessages.add(messageIndex);
            continue;
          }
        }
        const file =
          daemonRef !== undefined && (includeLocalPaths || (user && explicitName === undefined))
            ? await describeMedia(daemonRef.fileId)
            : {};
        const label: MediaLabel = {
          name: user ? explicitName ?? file.name : undefined,
          path: includeLocalPaths ? file.path : undefined,
        };
        if (omitted !== undefined) {
          messageSlots.push([omittedMediaText(kind, omitted, label)]);
          changedMessages.add(messageIndex);
          continue;
        }
        if (daemonRef === undefined) {
          const dataImage =
            part.type === 'image_url' ? this.inlineDataImageSource(part, explicitName) : undefined;
          if (dataImage === undefined) {
            const entry = inlineMediaBudgetEntry(
              part,
              kind,
              label,
              messageIndex,
              messageSlots.length,
              maxVideoDurationSeconds !== undefined,
            );
            if (entry !== undefined) budgetEntries.push(entry);
            const labelled = user ? labelledMedia(part, kind, label, previous) : [part];
            if (labelled.length !== 1) changedMessages.add(messageIndex);
            messageSlots.push(labelled);
            continue;
          }
          const { part: resolved, caption } = await this.resolveImageSource(
            dataImage,
            request,
            position,
            label,
            signal,
          );
          budgetEntries.push({
            messageIndex,
            slotIndex: messageSlots.length,
            key: dataImage.cacheId,
            kind,
            label,
            bytes: inlinePartBytes(resolved),
            videoSeconds: 0,
          });
          const media =
            user && resolved.type !== 'text'
              ? labelledMedia(resolved, kind, label, previous)
              : [resolved];
          const replacedCaption = pushResolvedMediaSlot(messageSlots, media, caption);
          if (replacedCaption || caption !== undefined || media.length !== 1 || media[0] !== part) {
            changedMessages.add(messageIndex);
          }
          continue;
        }
        const { part: resolved, caption } = await this.resolveDaemonPart(kind, daemonRef, request, position, label, signal);
        budgetEntries.push({
          messageIndex,
          slotIndex: messageSlots.length,
          key: daemonRef.fileId,
          kind,
          label,
          bytes: inlinePartBytes(resolved),
          videoSeconds: resolved.type === 'video_url' ? (resolved.media?.durationSeconds ?? 0) : 0,
        });
        const media =
          (user || hydratedBlobRef) && resolved.type !== 'text'
            ? labelledMedia(resolved, kind, label, previous)
            : [resolved];
        pushResolvedMediaSlot(messageSlots, media, caption);
        changedMessages.add(messageIndex);
      }
    }
    this.applyMediaBudget(
      slots,
      budgetEntries,
      changedMessages,
      maxVideoDurationSeconds,
      request.attributes?.kind === 'compaction',
    );
    if (changedMessages.size === 0) return messages;
    return messages.map((message, index) =>
      changedMessages.has(index) ? { ...message, content: slots[index]!.flat() } : message,
    );
  }

  async recoverFailedUploads(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const checkUpload = uploadFailureCheckFor(request);
    if (checkUpload === undefined) return false;
    const uploads = new Map<string, Map<string, UploadCoords>>();
    for (const message of messages) {
      for (const part of message.content) {
        if (part.type !== 'image_url' && part.type !== 'video_url') continue;
        const coords = this.uploadCoords.get(part);
        const id = msFileIdFromUrl(mediaUrlOf(part));
        if (coords === undefined || id === undefined || !PROVIDER_ID_RE.test(id)) continue;
        const coordsByKey = uploads.get(id) ?? new Map<string, UploadCoords>();
        coordsByKey.set(inlineOnlyUploadKey(coords), coords);
        uploads.set(id, coordsByKey);
      }
    }
    if (uploads.size === 0) return false;

    const timeout = AbortSignal.timeout(UPLOAD_STATUS_CHECK_TIMEOUT_MS);
    const probeSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const pending = uploads.entries();
    let recovered = false;
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_STATUS_CHECK_CONCURRENCY, uploads.size) }, async () => {
        for (const [id, coordsByKey] of pending) {
          if (probeSignal.aborted) break;
          const failed = await abortable(checkUpload(id, probeSignal), probeSignal).catch(() => false);
          if (!failed) continue;
          for (const coords of coordsByKey.values()) await this.markUploadInlineOnly(coords);
          recovered = true;
        }
      }),
    );
    signal?.throwIfAborted();
    return recovered;
  }

  private async isUploadInlineOnly(coords: UploadCoords): Promise<boolean> {
    const key = inlineOnlyUploadKey(coords);
    if (this.inlineOnlyUploads.has(key)) return true;
    const inlineOnly = await this.blobs.has(coords.scope, inlineOnlyUploadBlobKey(coords)).catch(() => false);
    if (inlineOnly) this.inlineOnlyUploads.add(key);
    return inlineOnly;
  }

  private async markUploadInlineOnly(coords: UploadCoords): Promise<void> {
    this.inlineOnlyUploads.add(inlineOnlyUploadKey(coords));
    this.resolved.delete(coords.cacheKey);
    await this.blobs.put(coords.scope, inlineOnlyUploadBlobKey(coords), new Uint8Array([1]))
      .catch(() => undefined);
  }

  /** Kept per session: another session tries once, so that its user is told too and a file the service has learned to read gets through. */
  private async isVideoRefused(coords: UploadCoords): Promise<boolean> {
    if (this.refusedVideos.has(coords.cacheKey)) return true;
    const refused = await this.blobs.has(this.refusedVideoScope, blobKey(coords.cacheKey)).catch(() => false);
    if (refused) this.refusedVideos.add(coords.cacheKey);
    return refused;
  }

  private async markVideoRefused(coords: UploadCoords): Promise<void> {
    this.refusedVideos.add(coords.cacheKey);
    await this.blobs.put(this.refusedVideoScope, blobKey(coords.cacheKey), new Uint8Array([1])).catch(() => undefined);
  }

  private trackUploadedMedia(coords: UploadCoords, part: ContentPart): ContentPart {
    this.resolved.set(coords.cacheKey, part);
    this.uploadCoords.set(part, coords);
    return part;
  }

  private applyMediaBudget(
    slots: ContentPart[][][],
    entries: readonly MediaBudgetEntry[],
    changedMessages: Set<number>,
    maxVideoDurationSeconds?: number,
    suppressWarnings = false,
  ): void {
    if (entries.length === 0) return;
    const omit = (
      entry: MediaBudgetEntry,
      replacement: ContentPart = omittedMediaText(entry.kind, 'budget', entry.label),
    ): void => {
      slots[entry.messageIndex]![entry.slotIndex] = [replacement];
      changedMessages.add(entry.messageIndex);
    };
    const dropped = this.budgetDropped;
    const pending = new Map<string, number>();
    for (const entry of entries) {
      if (dropped.has(entry.key)) {
        omit(entry);
        continue;
      }
      pending.set(entry.key, (pending.get(entry.key) ?? 0) + entry.bytes);
    }
    let total = 0;
    for (const bytes of pending.values()) total += bytes;
    if (total > REQUEST_MEDIA_BUDGET_BYTES) {
      const droppedNow = new Set<string>();
      for (const [key, bytes] of pending) {
        if (total <= REQUEST_MEDIA_BUDGET_LOW_BYTES) break;
        if (bytes === 0) continue;
        dropped.add(key);
        droppedNow.add(key);
        total -= bytes;
      }
      for (const entry of entries) {
        if (droppedNow.has(entry.key)) omit(entry);
      }
    }

    const newVideoDrops: MediaBudgetEntry[] = [];
    if (maxVideoDurationSeconds !== undefined) {
      const videoLimit = maxVideoDurationSeconds + 1e-6;
      let videoTotal = 0;
      for (const entry of entries) {
        if (!dropped.has(entry.key)) videoTotal += entry.videoSeconds;
      }
      if (videoTotal > videoLimit) {
        for (const entry of entries) {
          if (videoTotal <= videoLimit) break;
          if (dropped.has(entry.key) || entry.videoSeconds <= 0) continue;
          omit(entry, videoDurationOmittedText(maxVideoDurationSeconds, entry.label));
          if (!suppressWarnings && !this.videoBudgetWarned.has(entry.key)) {
            newVideoDrops.push(entry);
            this.videoBudgetWarned.add(entry.key);
          }
          videoTotal -= entry.videoSeconds;
        }
      }
    }
    if (newVideoDrops.length === 0 || maxVideoDurationSeconds === undefined) return;

    const hasNoSavedPath = newVideoDrops.some((entry) => entry.label.path === undefined);
    const message =
      `Conversation videos exceeded the ${String(maxVideoDurationSeconds)}s per-request total duration limit; ` +
      `${String(newVideoDrops.length)} video(s) were omitted` +
      (hasNoSavedPath
        ? '.'
        : ' and remain available at their saved paths; trim or split long videos into shorter clips.');
    try {
      void this.dispatcher.dispatch(
        new WarningIssued({
          agentId: this.scopeContext.agentId,
          code: 'media-budget-exceeded',
          message,
        }),
      );
    } catch {
    }
  }

  private materializeBlobRef(part: MediaPart): Promise<DaemonFileRef | null> {
    const url = mediaUrlOf(part);
    const cached = this.materializedBlobRefs.get(url);
    if (cached !== undefined) return cached;
    const pending = this.writeBlobRefToMediaStore(part).catch(() => null);
    this.materializedBlobRefs.set(url, pending);
    return pending;
  }

  private localizeRemoteImage(url: string, model: RequestModel): Promise<DaemonFileRef> {
    const cached = this.localizedRemoteImages.get(url);
    if (cached !== undefined) return cached;
    const pending = this.downloadRemoteImage(url, model);
    pending.catch(() => undefined);
    this.localizedRemoteImages.set(url, pending);
    return pending;
  }

  private async downloadRemoteImage(url: string, model: RequestModel): Promise<DaemonFileRef> {
    try {
      const image = await fetchRemoteImage(url);
      const reference = await this.mediaStore.put({
        bytes: image.bytes,
        mimeType: image.mimeType,
        filename: image.filename,
      });
      const ref = parseDaemonFileUrl(reference);
      if (ref === undefined) throw new Error('media store returned an invalid reference');
      return ref;
    } catch (error) {
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: error instanceof RemoteImageFetchError && error.invalidContent ? 'invalid' : 'read_failed',
        model: model.spec.name,
      });
      if (error instanceof RemoteImageFetchError) throw error;
      throw new RemoteImageFetchError(error instanceof Error ? error.message : String(error));
    }
  }

  private async writeBlobRefToMediaStore(part: MediaPart): Promise<DaemonFileRef | null> {
    const url = mediaUrlOf(part);
    if (!this.blobService.isBlobRef(url)) return null;
    const [hydrated] = await this.blobService.loadParts([part]);
    const inline = hydrated !== undefined && isMediaPart(hydrated) ? inlineMediaOf(hydrated) : undefined;
    if (inline === undefined) return null;
    try {
      const reference = await this.mediaStore.put({
        bytes: Buffer.from(inline.data, 'base64'),
        mimeType: inline.mimeType,
        filename: `recovered${mediaExtensionForMime(inline.mimeType) ?? '.bin'}`,
      });
      return parseDaemonFileUrl(reference) ?? null;
    } catch {
      return null;
    }
  }

  private async resolveDaemonPart(
    kind: ResolvedMediaKind,
    ref: DaemonFileRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedMedia> {
    if (kind === 'video') return { part: await this.resolveVideoPart(ref, request, position, label, signal) };
    if (kind === 'audio') return { part: await this.resolveAudioPart(ref, request, position, label, signal) };
    return this.resolveImagePart(ref, request, position, label, signal);
  }

  private async resolveAudioPart(
    ref: DaemonFileRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    const model = requestModelOf(request);
    const support = mediaSupportForRequest(request, 'audio', position);
    if (model.spec.capability?.audio_in !== true || support === undefined) {
      return model.spec.capability?.audio_in === true ? audioTag(label) : unsupportedMedia('audio', label);
    }
    if (!support.sources.includes('inline')) return audioTag(label);
    let source: { readonly bytes: Buffer; readonly filename: string };
    try {
      source = await this.readMedia(ref, signal);
    } catch {
      signal?.throwIfAborted();
      return audioTag(label);
    }
    const stored = await this.mediaStore.open(ref.fileId).catch(() => undefined);
    signal?.throwIfAborted();
    const mimeType = AUDIO_MIME_BY_SUFFIX[extname(source.filename).toLowerCase()] ?? stored?.mediaType;
    if (mimeType === undefined || !mimeType.startsWith('audio/') || !mediaAcceptsMime(support, mimeType)) {
      return audioTag(label);
    }
    return {
      type: 'audio_url',
      audioUrl: { url: `data:${mimeType};base64,${source.bytes.toString('base64')}` },
    };
  }

  private inlineDataImageSource(
    part: Extract<ContentPart, { type: 'image_url' }>,
    explicitName: string | undefined,
  ): ImageResolveSource | undefined {
    const url = part.imageUrl.url;
    if (!isDataUrl(url)) return undefined;
    const parsed = parseImageDataUrl(url);
    if (parsed === null) return undefined;
    if (sniffMediaFromMagic(decodeBase64Prefix(parsed.base64))?.kind !== 'image') {
      return undefined;
    }
    const bytes = Buffer.from(parsed.base64, 'base64');
    if (bytes.length === 0) return undefined;
    const hash = createHash('sha256').update(bytes).digest('hex');
    const mimeType = normalizeImageMime(parsed.mimeType);
    const filename = explicitName ?? `image${mediaExtensionForMime(mimeType) ?? '.img'}`;
    return {
      cacheId: `inline:${hash}`,
      inlineImageUrl: part.imageUrl,
      load: async () => ({ bytes, filename }),
      resolveOriginalRef: () => this.persistInlineOriginal(hash, bytes, mimeType, filename),
    };
  }

  private persistInlineOriginal(
    hash: string,
    bytes: Buffer,
    mimeType: string,
    filename: string,
  ): Promise<string | undefined> {
    const cached = this.persistedInlineOriginals.get(hash);
    if (cached !== undefined) return cached;
    const pending = this.mediaStore
      .put({ bytes, mimeType, filename })
      .then(
        (reference) => reference,
        () => {
          this.persistedInlineOriginals.delete(hash);
          return undefined;
        },
      );
    this.persistedInlineOriginals.set(hash, pending);
    return pending;
  }

  private async resolveImagePart(
    ref: DaemonFileRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedMedia> {
    return this.resolveImageSource(
      {
        cacheId: ref.fileId,
        budget: ref.budget,
        load: (sig) => this.readMedia(ref, sig),
        resolveOriginalRef: async () => buildDaemonFileUrl(ref.fileId),
      },
      request,
      position,
      label,
      signal,
    );
  }

  private async resolveImageSource(
    source: ImageResolveSource,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedMedia> {
    const model = requestModelOf(request);
    const support = mediaSupportForRequest(request, 'image', position);
    if (model.spec.capability?.image_in !== true || support === undefined) {
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'unsupported',
        model: model.spec.name,
      });
      return {
        part: model.spec.capability?.image_in === true ? degradedImage(label) : unsupportedMedia('image', label),
      };
    }
    const providerKey = model.providerType ?? model.protocol;
    const uploadSupported = support.sources.includes('file') || support.sources.includes('url');
    const uploader =
      !uploadSupported || this.imageUploadUnsupported.has(providerKey)
        ? undefined
        : imageUploaderFor(request);
    const inlineKey = `image\0${source.cacheId}`;
    const maxEdge = this.imageLimits.maxEdgePx();
    const deliverOriginal = source.budget === 'original';
    const providerCeiling = providerImagePolicy(model.providerType).inlineByteBudget;
    const configuredReadBudget = this.imageLimits.readByteBudget();
    const inlineFit: ImageFitSpec | undefined = deliverOriginal
      ? undefined
      : { maxEdge, byteBudget: Math.min(configuredReadBudget, providerCeiling) };
    const inlineCeiling = deliverOriginal
      ? Math.max(providerCeiling, configuredReadBudget)
      : providerCeiling;
    const memoKey = `${inlineKey}${fitKeySuffix(inlineFit)}`;
    const inline = { memoKey, fit: inlineFit, byteLimit: inlineCeiling };
    const uploadFit: ImageFitSpec | undefined = deliverOriginal ? undefined : { maxEdge };
    const uploadKey = `${inlineKey}${fitKeySuffix(uploadFit)}`;
    const preserveInlineAttrs = (resolved: ResolvedMedia): ResolvedMedia => {
      if (
        source.inlineImageUrl === undefined ||
        resolved.part.type !== 'image_url' ||
        !isDataUrl(resolved.part.imageUrl.url)
      ) {
        return resolved;
      }
      return {
        ...resolved,
        part: {
          ...resolved.part,
          imageUrl: { ...source.inlineImageUrl, url: resolved.part.imageUrl.url },
        },
      };
    };
    const resolveInline = async (): Promise<ResolvedMedia> => {
      const memoed = this.memoedImage(memoKey, inlineCeiling, model.providerType, support);
      if (memoed !== undefined) return preserveInlineAttrs(memoed);
      return preserveInlineAttrs(
        await this.resolveImageUncached(source, label, model, request, inline, undefined, support, signal),
      );
    };
    if (uploader === undefined) return resolveInline();
    const coords: UploadCoords = {
      scope: IMAGE_CACHE_SCOPE,
      cacheKey: `${uploadKey}\0${providerKey}\0${model.protocol}\0${model.endpoint.baseUrl ?? ''}\0${await accountHashFor(model)}`,
    };
    if (await this.isUploadInlineOnly(coords)) return resolveInline();
    const memoed = this.resolved.get(coords.cacheKey);
    if (memoed?.type === 'image_url' && mediaAcceptsSource(support, memoed)) {
      const caption = await this.readFitCaption(source.cacheId, uploadFit, async () =>
        (await this.readCachedUpload(coords.scope, coords.cacheKey))?.caption,
      );
      return { part: this.trackUploadedMedia(coords, memoed), caption };
    }
    const cachedUpload = await this.readCachedUpload(coords.scope, coords.cacheKey);
    if (cachedUpload !== undefined) {
      const part: ContentPart = {
        type: 'image_url',
        imageUrl: { url: `ms://${cachedUpload.llmFileId}`, id: cachedUpload.llmFileId },
        ...(cachedUpload.media === undefined ? {} : { media: cachedUpload.media }),
      };
      if (mediaAcceptsSource(support, part)) {
        const caption = await this.readFitCaption(source.cacheId, uploadFit, () => cachedUpload.caption);
        return { part: this.trackUploadedMedia(coords, part), caption };
      }
    }
    const upload = { uploader, coords, fit: uploadFit };
    return preserveInlineAttrs(
      await this.resolveImageUncached(source, label, model, request, inline, upload, support, signal),
    );
  }

  private async resolveImageUncached(
    input: ImageResolveSource,
    label: MediaLabel,
    model: RequestModel,
    request: LlmRequest,
    inline: { readonly memoKey: string; readonly fit: ImageFitSpec | undefined; readonly byteLimit: number },
    upload:
      | {
          readonly uploader: ImageUploader;
          readonly coords: UploadCoords;
          readonly fit: ImageFitSpec | undefined;
        }
      | undefined,
    support: MediaKindSupport,
    signal: AbortSignal | undefined,
  ): Promise<ResolvedMedia> {
    let source: { readonly bytes: Buffer; readonly filename: string };
    try {
      source = await input.load(signal);
    } catch {
      signal?.throwIfAborted();
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'read_failed',
        model: model.spec.name,
      });
      return { part: degradedImage(label) };
    }

    const fileType = detectFileType(
      source.filename,
      source.bytes.subarray(0, MEDIA_SNIFF_BYTES),
      'media',
    );
    const mimeType = normalizeImageMime(fileType.mimeType);
    if (
      fileType.kind !== 'image' ||
      !isModelAcceptedImageMime(mimeType, model.providerType) ||
      !mediaAcceptsMime(support, mimeType)
    ) {
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'invalid',
        model: model.spec.name,
      });
      return { part: degradedImage(label) };
    }

    if (upload !== undefined) {
      const uploadOutcome =
        upload.fit === undefined
          ? undefined
          : await this.fitImage(
              input.cacheId,
              source.bytes,
              mimeType,
              upload.fit,
              'request_upload',
              input.resolveOriginalRef,
              signal,
            );
      const fittedUpload = uploadOutcome?.kind === 'fitted' ? uploadOutcome : undefined;
      const uploadBytes = fittedUpload?.bytes ?? source.bytes;
      const uploadMime = fittedUpload?.mimeType ?? mimeType;
      const uploaded = await this.uploadImagePart(
        model,
        request,
        fittedUpload === undefined
          ? source
          : { bytes: uploadBytes, filename: fittedUploadFilename(source.filename, mimeType, uploadMime) },
        source.filename,
        uploadMime,
        sniffMediaMetadataFromBytes(uploadBytes, 'image'),
        fittedUpload?.caption,
        upload,
        support,
        signal,
      );
      if (uploaded !== undefined) {
        return { part: uploaded, caption: fittedUpload?.caption };
      }
    }
    if (!support.sources.includes('inline')) return { part: degradedImage(label) };

    const fitOutcome =
      inline.fit === undefined
        ? undefined
        : await this.fitImage(
            input.cacheId,
            source.bytes,
            mimeType,
            inline.fit,
            'request_inline',
            input.resolveOriginalRef,
            signal,
          );
    const fitted = fitOutcome?.kind === 'fitted' ? fitOutcome : undefined;
    const bytes = fitted?.bytes ?? source.bytes;
    const inlineMime = fitted?.mimeType ?? mimeType;
    const byteLimit =
      inline.fit?.byteBudget === undefined ||
      (fitOutcome?.kind === 'unchanged' && fitOutcome.undecodable)
        ? inline.byteLimit
        : inline.fit.byteBudget;
    if (bytes.length > byteLimit) {
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'over_budget',
        model: model.spec.name,
      });
      return {
        part: overBudgetImageNotice(
          bytes.length,
          byteLimit,
          inline.fit?.maxEdge,
          await input.resolveOriginalRef(),
        ),
      };
    }
    const media = sniffMediaMetadataFromBytes(bytes, 'image');
    const resolved: ResolvedMedia = {
      part: {
        type: 'image_url',
        imageUrl: { url: `data:${inlineMime};base64,${bytes.toString('base64')}` },
        ...(media === undefined ? {} : { media }),
      },
      caption: fitted?.caption,
    };
    if (bytes.length <= IMAGE_MEMO_MAX_BYTES) {
      this.memoizeImage(inline.memoKey, resolved, bytes.length, inlineMime);
    }
    return resolved;
  }

  private async readFitCaption(
    cacheId: string,
    fit: ImageFitSpec | undefined,
    fallback?: () => Promise<string | undefined> | string | undefined,
  ): Promise<string | undefined> {
    if (fit === undefined) return undefined;
    const cacheKey = fitCacheKey(cacheId, fit);
    if (this.fitCaptions.has(cacheKey)) return this.fitCaptions.get(cacheKey) ?? undefined;
    const meta = await this.readStoredFitMeta(cacheKey);
    const caption = meta !== undefined ? meta.caption : await fallback?.();
    this.fitCaptions.set(cacheKey, caption ?? null);
    return caption;
  }

  private async readStoredFitMeta(cacheKey: string): Promise<StoredFitMetadata | undefined> {
    const raw = await this.blobs.get(this.fitCacheScope, `${cacheKey}.meta`).catch(() => undefined);
    if (raw === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(textDecoder.decode(raw));
      if (typeof parsed !== 'object' || parsed === null) return undefined;
      const candidate = parsed as Partial<StoredFitMetadata>;
      if (typeof candidate.mimeType !== 'string' || candidate.mimeType.length === 0) return undefined;
      if (candidate.caption !== undefined && typeof candidate.caption !== 'string') return undefined;
      return { mimeType: candidate.mimeType, caption: candidate.caption };
    } catch {
      return undefined;
    }
  }

  private fitImage(
    cacheId: string,
    bytes: Buffer,
    mimeType: string,
    fit: ImageFitSpec,
    telemetrySource: 'request_inline' | 'request_upload',
    resolveOriginalRef: () => Promise<string | undefined>,
    signal: AbortSignal | undefined,
  ): Promise<FitOutcome> {
    signal?.throwIfAborted();
    const byteBudget = fit.byteBudget ?? Number.POSITIVE_INFINITY;
    const dims = sniffImageDimensions(bytes);
    const longestEdge = dims === null ? 0 : Math.max(dims.width, dims.height);
    const cacheKey = fitCacheKey(cacheId, fit);
    if (!isRecodableImage(bytes, mimeType)) {
      this.fitCaptions.set(cacheKey, null);
      return Promise.resolve({ kind: 'unchanged', undecodable: true });
    }
    if (bytes.length <= byteBudget && longestEdge > 0 && longestEdge <= fit.maxEdge) {
      this.fitCaptions.set(cacheKey, null);
      return Promise.resolve({ kind: 'unchanged', undecodable: false });
    }
    let entry = this.pendingFits.get(cacheKey);
    if (entry === undefined) {
      const controller = new AbortController();
      const created: PendingFit = {
        controller,
        waiters: 0,
        promise: this.loadOrFitImage(
          cacheKey,
          bytes,
          mimeType,
          fit,
          telemetrySource,
          resolveOriginalRef,
          controller.signal,
        ).finally(() => {
          if (this.pendingFits.get(cacheKey) === created) this.pendingFits.delete(cacheKey);
        }),
      };
      created.promise.catch(() => undefined);
      this.pendingFits.set(cacheKey, created);
      entry = created;
    }
    entry.waiters += 1;
    if (signal === undefined) return entry.promise;
    const active = entry;
    const onAbort = (): void => {
      if (this.pendingFits.get(cacheKey) !== active) return;
      active.waiters -= 1;
      if (active.waiters <= 0) {
        this.pendingFits.delete(cacheKey);
        active.controller.abort(signal.reason);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    return abortable(active.promise, signal).finally(() => signal.removeEventListener('abort', onAbort));
  }

  private async loadOrFitImage(
    cacheKey: string,
    bytes: Buffer,
    mimeType: string,
    fit: ImageFitSpec,
    telemetrySource: 'request_inline' | 'request_upload',
    resolveOriginalRef: () => Promise<string | undefined>,
    signal: AbortSignal,
  ): Promise<FitOutcome> {
    const [storedBytes, storedMeta] = await Promise.all([
      this.blobs.get(this.fitCacheScope, cacheKey).catch(() => undefined),
      this.readStoredFitMeta(cacheKey),
    ]);
    signal.throwIfAborted();
    if (storedBytes !== undefined && storedMeta !== undefined) {
      this.fitCaptions.set(cacheKey, storedMeta.caption ?? null);
      return {
        kind: 'fitted',
        bytes: Buffer.from(storedBytes),
        mimeType: storedMeta.mimeType,
        caption: storedMeta.caption,
      };
    }
    const result = await compressImageForModel(bytes, mimeType, {
      maxEdge: fit.maxEdge,
      byteBudget: fit.byteBudget ?? Number.POSITIVE_INFINITY,
      signal,
      telemetry: this.telemetry,
      telemetrySource,
    });
    signal.throwIfAborted();
    if (!result.changed) {
      this.fitCaptions.set(cacheKey, null);
      return { kind: 'unchanged', undecodable: result.undecodable === true };
    }
    const isLossless = result.kind === 'lossless';
    const originalRef = isLossless ? undefined : await resolveOriginalRef();
    signal.throwIfAborted();
    const caption = isLossless
      ? undefined
      : buildCompressedImageCaption(result, mimeType, originalRef ?? null);
    const fitted: FitOutcome = {
      kind: 'fitted',
      bytes: Buffer.from(result.data),
      mimeType: result.mimeType,
      caption,
    };
    if (isLossless || originalRef !== undefined) {
      this.fitCaptions.set(cacheKey, caption ?? null);
      const metaPayload = textEncoder.encode(
        JSON.stringify({ mimeType: fitted.mimeType, ...(caption === undefined ? {} : { caption }) }),
      );
      await Promise.all([
        this.blobs.put(this.fitCacheScope, cacheKey, fitted.bytes).catch(() => undefined),
        this.blobs.put(this.fitCacheScope, `${cacheKey}.meta`, metaPayload).catch(() => undefined),
      ]);
    }
    return fitted;
  }

  private async uploadImagePart(
    model: RequestModel,
    request: LlmRequest,
    source: { readonly bytes: Buffer; readonly filename: string },
    originalFilename: string,
    mimeType: string,
    media: MediaMetadata | undefined,
    caption: string | undefined,
    upload: { readonly uploader: ImageUploader; readonly coords: UploadCoords },
    support: MediaKindSupport,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart | undefined> {
    try {
      const uploaded = await runWithCredentialRecovery(
        mediaCredentialProvider(request),
        () =>
          upload.uploader(
            { data: source.bytes, mimeType, filename: source.filename },
            { signal },
          ),
        signal,
      );
      if (!mediaAcceptsSource(support, uploaded)) {
        this.telemetry.track2('media_resolve_fallback', {
          kind: 'image',
          reason: 'upload_failed',
          model: model.spec.name,
        });
        return undefined;
      }
      if (await this.isUploadInlineOnly(upload.coords)) return undefined;
      const llmFileId = mediaFileIdOf(uploaded) ?? msFileIdFromUrl(mediaUrlOf(uploaded));
      if (llmFileId !== undefined) {
        await this.writeCachedUpload(upload.coords.scope, upload.coords.cacheKey, llmFileId, media, caption);
        this.trackFileUploaded(llmFileId, 'image', originalFilename, mimeType, source.bytes.length);
      }
      return this.trackUploadedMedia(
        upload.coords,
        media === undefined ? uploaded : { ...uploaded, media },
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isMediaUploadAuthError(error)) throw error;
      if (error instanceof ImageUploadUnsupportedError) {
        this.imageUploadUnsupported.add(model.providerType ?? model.protocol);
      } else {
        await this.markUploadInlineOnly(upload.coords);
      }
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'upload_failed',
        model: model.spec.name,
      });
      return undefined;
    }
  }

  private memoedImage(
    cacheKey: string,
    byteLimit: number,
    providerType: string | undefined,
    support: MediaKindSupport,
  ): ResolvedMedia | undefined {
    const entry = this.imageMemo.get(cacheKey);
    if (entry === undefined) return undefined;
    if (entry.bytes > byteLimit) return undefined;
    if (!isModelAcceptedImageMime(entry.mimeType, providerType)) return undefined;
    if (!mediaAcceptsSource(support, entry.resolved.part)) return undefined;
    this.imageMemo.delete(cacheKey);
    this.imageMemo.set(cacheKey, entry);
    return entry.resolved;
  }

  private memoizeImage(
    cacheKey: string,
    resolved: ResolvedMedia,
    bytes: number,
    mimeType: string,
  ): void {
    const previous = this.imageMemo.get(cacheKey);
    if (previous !== undefined) {
      this.imageMemo.delete(cacheKey);
      this.imageMemoBytes -= previous.bytes;
    }
    this.imageMemo.set(cacheKey, { resolved, bytes, mimeType });
    this.imageMemoBytes += bytes;
    for (const [key, entry] of this.imageMemo) {
      if (this.imageMemoBytes <= IMAGE_MEMO_MAX_TOTAL_BYTES) return;
      this.imageMemo.delete(key);
      this.imageMemoBytes -= entry.bytes;
    }
  }

  private async resolveVideoPart(
    ref: DaemonFileRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    const model = requestModelOf(request);
    const support = mediaSupportForRequest(request, 'video', position);
    if (model.spec.capability?.video_in !== true || support === undefined) {
      return model.spec.capability?.video_in === true ? videoTag(label) : unsupportedMedia('video', label);
    }
    const providerKey = model.providerType ?? model.protocol;
    const uploadSupported = support.sources.includes('file') || support.sources.includes('url');
    const uploadable = uploadSupported && supportsLlmUpload(request, 'video');
    const coords: UploadCoords = {
      scope: VIDEO_CACHE_SCOPE,
      cacheKey: uploadable
        ? `${ref.fileId}\0${providerKey}\0${model.protocol}\0${model.endpoint.baseUrl ?? ''}\0${await accountHashFor(model)}`
        : `${ref.fileId}\0${providerKey}`,
    };
    if (uploadable && (await this.isVideoRefused(coords))) return refusedVideoText(label);
    const uploadCache = uploadable && !(await this.isUploadInlineOnly(coords));

    const memoed = this.resolved.get(coords.cacheKey);
    if (memoed !== undefined && (memoed.type === 'text' || mediaAcceptsSource(support, memoed))) {
      if (memoed.type === 'text') return videoTag(label);
      if (memoed.type !== 'video_url') return memoed;
      if (msFileIdFromUrl(memoed.videoUrl.url) === undefined) return memoed;
      if (uploadCache) return this.trackUploadedMedia(coords, memoed);
    }

    const { part, memoize } = await this.resolveVideoUncached(
      ref,
      label,
      model,
      request,
      coords,
      support,
      signal,
      uploadCache,
    );
    if (memoize) this.resolved.set(coords.cacheKey, part);
    return part;
  }

  private async resolveVideoUncached(
    ref: DaemonFileRef,
    label: MediaLabel,
    model: RequestModel,
    request: LlmRequest,
    coords: UploadCoords,
    support: MediaKindSupport,
    signal: AbortSignal | undefined,
    uploadCache: boolean,
  ): Promise<{ part: ContentPart; memoize: boolean }> {
    if (uploadCache) {
      const cachedUpload = await this.readCachedUpload(coords.scope, coords.cacheKey);
      if (cachedUpload !== undefined) {
        const part: ContentPart = {
          type: 'video_url',
          videoUrl: { url: `ms://${cachedUpload.llmFileId}`, id: cachedUpload.llmFileId },
          ...(cachedUpload.media === undefined ? {} : { media: cachedUpload.media }),
        };
        if (mediaAcceptsSource(support, part)) {
          return { part: this.trackUploadedMedia(coords, part), memoize: true };
        }
      }
    }
    let source: { readonly bytes: Buffer; readonly filename: string };
    try {
      source = await this.readMedia(ref, signal);
    } catch {
      signal?.throwIfAborted();
      return { part: videoTag(label), memoize: true };
    }

    const { bytes, filename } = source;
    const fileType = detectFileType(filename, bytes.subarray(0, MEDIA_SNIFF_BYTES), 'media');
    if (fileType.kind !== 'video' || !mediaAcceptsMime(support, fileType.mimeType)) {
      return { part: videoTag(label), memoize: true };
    }
    const mimeType = fileType.mimeType;
    const media = sniffMediaMetadataFromBytes(bytes, 'video');

    const inlineSupported =
      inlineVideoSupportedForProtocol(model.protocol) && support.sources.includes('inline');
    const uploader = uploadCache
      ? createVideoUploader(videoUploaderFor(request), {
          client: this.telemetry,
          props: {
            model: model.spec.name,
            provider_type: model.providerType ?? model.protocol,
            protocol: model.protocol,
          },
        })
      : undefined;
    if (uploader === undefined) {
      return {
        part: inlineSupported ? inlineVideoPart(bytes, mimeType, media) : videoTag(label),
        memoize: true,
      };
    }

    try {
      const uploaded = await runWithCredentialRecovery(
        mediaCredentialProvider(request),
        () => uploader({ data: bytes, mimeType, filename }, { signal }),
        signal,
      );
      if (!mediaAcceptsSource(support, uploaded)) {
        this.telemetry.track2('media_resolve_fallback', {
          kind: 'video',
          reason: 'upload_failed',
          model: model.spec.name,
        });
        return {
          part: inlineSupported ? inlineVideoPart(bytes, mimeType, media) : videoTag(label),
          memoize: true,
        };
      }
      const llmFileId = mediaFileIdOf(uploaded) ?? msFileIdFromUrl(mediaUrlOf(uploaded));
      if (llmFileId !== undefined) {
        await this.writeCachedUpload(coords.scope, coords.cacheKey, llmFileId, media);
        this.trackFileUploaded(llmFileId, 'video', filename, mimeType, bytes.length);
      }
      const part: ContentPart = media === undefined ? uploaded : { ...uploaded, media };
      return { part: this.trackUploadedMedia(coords, part), memoize: true };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isMediaUploadAuthError(error)) throw error;
      const unreadable = error instanceof MediaUploadFailedError;
      if (unreadable && inlineSupported) await this.markUploadInlineOnly(coords);
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'video',
        reason: 'upload_failed',
        model: model.spec.name,
      });
      if ((unreadable && inlineSupported) || isVideoUploadUnsupportedError(error)) {
        return {
          part: inlineSupported ? inlineVideoPart(bytes, mimeType, media) : videoTag(label),
          memoize: true,
        };
      }
      const refused = unreadable || isMediaUploadRejectedError(error);
      if (refused) await this.markVideoRefused(coords);
      this.warnVideoNotUploaded(label.name ?? filename, refused, coords, request);
      return { part: refused ? refusedVideoText(label) : unsentVideoText(label), memoize: false };
    }
  }

  private warnVideoNotUploaded(name: string, refused: boolean, coords: UploadCoords, request: LlmRequest): void {
    const key = `${coords.cacheKey}\0${String(request.attributes?.turnId)}`;
    if (this.videoUploadWarned.has(key)) return;
    this.videoUploadWarned.add(key);
    try {
      void this.dispatcher.dispatch(
        new WarningIssued({
          agentId: this.scopeContext.agentId,
          code: refused ? 'media-upload-refused' : 'media-upload-failed',
          message: refused
            ? `The model service did not accept the video ${name}, so the model cannot see it. Convert it to MP4 or make it smaller, then attach it again.`
            : `The video ${name} could not be uploaded, so the model cannot see it. Kimi Code uploads it again with your next message.`,
        }),
      );
    } catch {
    }
  }

  private async readMedia(
    ref: DaemonFileRef,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly bytes: Buffer; readonly filename: string }> {
    try {
      signal?.throwIfAborted();
      const file = await this.files.get(ref.fileId);
      const bytes = await readStream(file.stream(), signal);
      return { bytes, filename: file.meta.name };
    } catch {
      signal?.throwIfAborted();
      const stored = await this.mediaStore.get(buildDaemonFileUrl(ref.fileId), signal);
      if (stored !== undefined) {
        return { bytes: Buffer.from(stored.bytes), filename: stored.filename };
      }
      const canonical = await this.mediaStore.read(ref.fileId);
      if (canonical === undefined) throw new Error(`media ${ref.fileId} is unavailable`);
      return { bytes: Buffer.from(canonical.data), filename: canonical.name };
    }
  }

  private trackFileUploaded(
    fileId: string,
    mediaKind: 'image' | 'video',
    filename: string,
    mimeType: string,
    sizeBytes: number,
  ): void {
    const basename = filename.split(/[\\/]/).at(-1) || filename;
    this.telemetry.track2('file_uploaded', {
      file_id: fileId,
      file_name_hash: createHash('sha256').update(basename).digest('hex'),
      media_kind: mediaKind,
      mime_type: mimeType,
      size_bytes: sizeBytes,
    });
  }

  private async readCachedUpload(
    scope: string,
    cacheKey: string,
  ): Promise<CachedUploadRecord | undefined> {
    const data = await this.blobs.get(scope, blobKey(cacheKey)).catch(() => undefined);
    if (data === undefined) return undefined;
    const text = textDecoder.decode(data);
    const newline = text.indexOf('\n');
    const llmFileId = newline < 0 ? text : text.slice(0, newline);
    if (!PROVIDER_ID_RE.test(llmFileId)) return undefined;
    if (newline < 0) return { llmFileId };
    return { llmFileId, ...parseCachedUploadExtras(text.slice(newline + 1)) };
  }

  private async writeCachedUpload(
    scope: string,
    cacheKey: string,
    llmFileId: string,
    media?: MediaMetadata,
    caption?: string,
  ): Promise<void> {
    if (!PROVIDER_ID_RE.test(llmFileId)) return;
    const extras =
      media === undefined && caption === undefined
        ? undefined
        : { ...media, ...(caption === undefined ? undefined : { caption }) };
    const payload = extras === undefined ? llmFileId : `${llmFileId}\n${JSON.stringify(extras)}`;
    await this.blobs.put(scope, blobKey(cacheKey), textEncoder.encode(payload)).catch(
      () => undefined,
    );
  }
}

async function accountHashFor(model: RequestModel): Promise<string> {
  let identity: string | undefined;
  const authorization = model.endpoint.headers?.['Authorization'];
  if (authorization !== undefined) {
    identity = `authorization\0${authorization.trim()}`;
  } else {
    try {
      const apiKey = (await model.endpoint.credentials?.resolve())?.apiKey;
      if (apiKey !== undefined && apiKey.length > 0) {
        identity = `api-key\0${stableJwtSubject(apiKey) ?? apiKey}`;
      }
    } catch {
      identity = undefined;
    }
  }
  if (identity === undefined) return 'no-key';
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

function stableJwtSubject(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    if (typeof payload !== 'object' || payload === null) return undefined;
    const sub = (payload as { sub?: unknown }).sub;
    if (typeof sub === 'string' && sub.length > 0) return sub;
    const userId = (payload as { user_id?: unknown }).user_id;
    if (typeof userId === 'string' && userId.length > 0) return userId;
    return undefined;
  } catch {
    return undefined;
  }
}

function labelledMedia(
  part: ContentPart,
  kind: ResolvedMediaKind,
  label: MediaLabel,
  previous: ContentPart | undefined,
): ContentPart[] {
  if (label.name === undefined && label.path === undefined) return [part];
  const legacyTag = previous?.type === 'text' ? matchSingleMediaPathTag(previous.text) : undefined;
  if (legacyTag?.kind === kind && legacyTag.path === label.path) return [part];
  return [
    { type: 'text', text: buildMediaOpenTag(kind, label) },
    part,
    { type: 'text', text: `</${kind}>` },
  ];
}

function withMediaTag(text: string, kind: ResolvedMediaKind, label: MediaLabel): ContentPart {
  const tag = buildMediaTag(kind, label);
  return { type: 'text', text: tag === undefined ? text : `${text}\n${tag}` };
}

function pathTagOr(fallback: string, kind: ResolvedMediaKind, label: MediaLabel): ContentPart {
  if (label.path === undefined) return withMediaTag(fallback, kind, label);
  return { type: 'text', text: `${buildMediaOpenTag(kind, label)}</${kind}>` };
}

function omittedMediaText(
  kind: ResolvedMediaKind,
  reason: MediaPlaceholderReason,
  label: MediaLabel,
): ContentPart {
  return pathTagOr(mediaPlaceholderText(kind, reason), kind, label);
}

function videoDurationOmittedText(limitSeconds: number, label: MediaLabel): ContentPart {
  const saved = label.path === undefined ? '' : ` The video is saved at "${label.path}".`;
  return {
    type: 'text',
    text:
      `[video omitted: total video duration per request exceeds the ${String(limitSeconds)}s limit.` +
      saved +
      ' Trim or split the video into shorter clips (e.g. with ffmpeg -ss <start> -t <duration>) before reading.]',
  };
}

function inlineMediaBudgetEntry(
  part: ContentPart,
  kind: ResolvedMediaKind,
  label: MediaLabel,
  messageIndex: number,
  slotIndex: number,
  sniffVideoDuration: boolean,
): MediaBudgetEntry | undefined {
  if (!isMediaPart(part)) return undefined;
  const url = mediaUrlOf(part);
  if (!isDataUrl(url)) return undefined;
  const hash = createHash('sha256').update(kind).update('\0').update(url).digest('hex');
  const videoSeconds =
    sniffVideoDuration && part.type === 'video_url'
      ? (part.media?.durationSeconds ?? sniffMediaMetadataFromDataUrl(url, 'video')?.durationSeconds ?? 0)
      : 0;
  return { messageIndex, slotIndex, key: `inline\0${hash}`, kind, label, bytes: url.length, videoSeconds };
}

function inlinePartBytes(part: ContentPart): number {
  if (!isMediaPart(part)) return 0;
  const url = mediaUrlOf(part);
  return isDataUrl(url) ? url.length : 0;
}

function remoteImageText(url: string, reason: string): ContentPart {
  return { type: 'text', text: `[image omitted: ${reason}; source: ${JSON.stringify(url)}]` };
}

function unsupportedMedia(kind: ResolvedMediaKind, label: MediaLabel): ContentPart {
  const capability = `${kind} input`;
  return withMediaTag(
    `[${kind} omitted: the current model does not support ${capability}; ` +
      `use a model with ${capability} capability or convert the file to text]`,
    kind,
    label,
  );
}

function degradedImage(label: MediaLabel): ContentPart {
  return pathTagOr(IMAGE_UNAVAILABLE_TEXT, 'image', label);
}

function videoTag(label: MediaLabel): ContentPart {
  return pathTagOr(VIDEO_UNAVAILABLE_TEXT, 'video', label);
}

function refusedVideoText(label: MediaLabel): ContentPart {
  return withMediaTag(
    '[video omitted: the model service did not accept this file, so you cannot see the video. ' +
      'Converting it to MP4 or making it smaller (e.g. with ffmpeg) and reading the result may work.]',
    'video',
    label,
  );
}

function unsentVideoText(label: MediaLabel): ContentPart {
  return withMediaTag('[video omitted: uploading it to the model service failed, so you cannot see the video.]', 'video', label);
}

function audioTag(label: MediaLabel): ContentPart {
  return pathTagOr(AUDIO_UNAVAILABLE_TEXT, 'audio', label);
}

function msFileIdFromUrl(url: string): string | undefined {
  if (!url.startsWith('ms://')) return undefined;
  const id = url.slice('ms://'.length);
  return id.length > 0 ? id : undefined;
}

function parseCachedUploadExtras(raw: string): Omit<CachedUploadRecord, 'llmFileId'> {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    const media: Record<string, number> = {};
    for (const key of ['width', 'height', 'durationSeconds', 'fps', 'byteLength'] as const) {
      const field = record[key];
      if (typeof field === 'number' && Number.isFinite(field) && field > 0) media[key] = field;
    }
    const caption =
      typeof record['caption'] === 'string' && record['caption'].length > 0 ? record['caption'] : undefined;
    return {
      ...(Object.keys(media).length === 0 ? undefined : { media: media as MediaMetadata }),
      ...(caption === undefined ? undefined : { caption }),
    };
  } catch {
    return {};
  }
}

function fittedUploadFilename(filename: string, originalMime: string, finalMime: string): string {
  if (finalMime === originalMime) return filename;
  const ext = mediaExtensionForMime(finalMime);
  if (ext === undefined) return filename;
  const base = filename.replace(/\.[^./\\]+$/, '');
  return `${base.length > 0 ? base : 'image'}${ext}`;
}

function pushResolvedMediaSlot(
  messageSlots: ContentPart[][],
  media: ContentPart[],
  caption: string | undefined,
): boolean {
  if (caption === undefined) {
    messageSlots.push(media);
    return false;
  }
  const previousSlot = messageSlots.at(-1);
  const previousPart = previousSlot?.at(-1);
  if (
    previousPart?.type === 'text' &&
    previousPart.text.startsWith(IMAGE_COMPRESSION_CAPTION_OPENING)
  ) {
    previousSlot![previousSlot!.length - 1] = { type: 'text', text: caption };
    messageSlots.push(media);
    return true;
  }
  messageSlots.push([{ type: 'text', text: caption }, ...media]);
  return false;
}

function overBudgetImageNotice(
  finalBytes: number,
  byteBudget: number,
  maxEdge: number | undefined,
  originalRef: string | undefined,
): ContentPart {
  const limit = maxEdge === undefined
    ? `${String(byteBudget)} bytes`
    : `${String(byteBudget)} bytes and ${String(maxEdge)}px on the longest edge`;
  const saved =
    originalRef === undefined ? '' : `The uncompressed original is saved at "${originalRef}"; `;
  return {
    type: 'text',
    text:
      `[Image omitted: ${String(finalBytes)} bytes is over the inline delivery limit ` +
      `(limit ${limit}). ` +
      saved +
      `use Bash or an image-processing tool to crop or create a smaller copy within ${maxEdge === undefined ? 'this limit' : 'both limits'}, then read that copy.]`,
  };
}

function blobKey(cacheKey: string): string {
  return createHash('sha256').update(cacheKey).digest('hex');
}

function fitKeySuffix(fit: ImageFitSpec | undefined): string {
  if (fit === undefined) return '';
  return `\0fit\0${String(fit.maxEdge)}\0${fit.byteBudget === undefined ? 'inf' : String(fit.byteBudget)}`;
}

function fitCacheKey(fileId: string, fit: ImageFitSpec): string {
  return blobKey(`fit\0${fileId}${fitKeySuffix(fit)}`);
}

async function readStream(stream: NodeJS.ReadableStream, signal?: AbortSignal): Promise<Buffer> {
  const onAbort = (): void => {
    const reason = signal?.reason instanceof Error ? signal.reason : undefined;
    (stream as NodeJS.ReadableStream & { destroy?(error?: Error): void }).destroy?.(reason);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const chunks: Buffer[] = [];
  try {
    signal?.throwIfAborted();
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      chunks.push(Buffer.from(chunk as string | Uint8Array));
    }
    return Buffer.concat(chunks);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
