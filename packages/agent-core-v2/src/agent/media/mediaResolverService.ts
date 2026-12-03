import { createHash, randomUUID } from 'node:crypto';

import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { abortable } from '#/_base/utils/abort';
import { defineState } from '#/state/state';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { WarningIssued } from '#/agent/profile/profileOps';
import { BLOBREF_PROTOCOL, IAgentBlobService } from '#/agent/blob/agentBlobService';
import { IFileService } from '#/app/file/fileService';
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ImageUploadUnsupportedError } from '#/provider-catalog/errors';
import {
  isMediaPart,
  mediaKeyOf,
  mediaOmissionOf,
  mediaPlaceholderText,
  type ContentPart,
  type ImageURLPart,
  type MediaPart,
  type MediaPlaceholderReason,
  type Message,
  type VideoURLPart,
} from '@moonshot-ai/core/llm/message';
import { headerValue } from '@moonshot-ai/core/llm/endpoint';
import { inlineMediaOf, mediaFileIdOf, mediaUrlOf } from '@moonshot-ai/core/llm/protocol/kit/media';
import {
  capabilityAccepts,
  MediaUploadFailedError,
  type LlmCredential,
  type LlmRequest,
} from '@moonshot-ai/core/llm/request';
import { requestModelOf, type RequestModel } from '#/provider-catalog/requester';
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
} from '#/provider-catalog/model/media';
import { IBlobStore } from '#/persistence/interface/blobStore';

import { detectFileType, MEDIA_SNIFF_BYTES } from './file-type';
import { isDataUrl, isModelAcceptedImageMime, normalizeImageMime } from './image-format-policy';
import {
  buildDaemonFileUrl,
  buildMediaOpenTag,
  buildMediaTag,
  type DaemonFileRef,
  daemonFileRefFromPart,
  matchSingleMediaPathTag,
  mediaExtensionForMime,
  type MediaLabel,
  mediaNameOf,
} from './mediaRef';
import { ISessionMediaStore } from './sessionMediaStore';
import { IAgentMediaResolverService } from './mediaResolver';
import { createVideoUploader } from './registerMediaTools';
import {
  inlineVideoPart,
  inlineVideoSupportedForProtocol,
  isMediaUploadAuthError,
  isVideoUploadUnsupportedError,
} from './videoUpload';

const VIDEO_CACHE_SCOPE = 'video-upload-cache';
const IMAGE_CACHE_SCOPE = 'image-upload-cache';
const MEDIA_REJECTED_CACHE_SCOPE = 'media-rejected-cache';
const UPLOAD_STATUS_CHECK_CONCURRENCY = 4;
const UPLOAD_STATUS_CHECK_TIMEOUT_MS = 5_000;
const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VIDEO_UNAVAILABLE_TEXT =
  '[video omitted: the uploaded file is no longer available]';
const IMAGE_UNAVAILABLE_TEXT =
  '[image omitted: the uploaded file is no longer available]';
const IMAGE_MEMO_MAX_BYTES = 8 * 1024 * 1024;
const IMAGE_MEMO_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const REQUEST_MEDIA_BUDGET_BYTES = 20 * 1024 * 1024;
const REQUEST_MEDIA_BUDGET_LOW_BYTES = 10 * 1024 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const pendingMarkerWrites = new Set<Promise<void>>();

export async function drainMediaMarkerWrites(): Promise<void> {
  while (pendingMarkerWrites.size > 0) {
    await Promise.all(pendingMarkerWrites);
  }
}

export const mediaResolvedKey = defineState<Map<string, ContentPart>>(
  'media.resolved',
  () => new Map(),
);

export const mediaBudgetDroppedKey = defineState<Set<string>>(
  'media.budgetDropped',
  () => new Set(),
);

type ResolvedMediaKind = 'image' | 'video';
type BudgetMediaKind = ResolvedMediaKind | 'audio';

interface UploadCoords {
  readonly scope: string;
  readonly cacheKey: string;
  readonly modelKey: string;
  readonly persistent: boolean;
  readonly position: MediaPosition;
  readonly modelScoped?: boolean;
}

interface TentativeInlineOnlyUpload {
  readonly coords: UploadCoords;
  readonly persist: boolean;
}

function inlineOnlyUploadKey(coords: UploadCoords, modelScoped = coords.modelScoped === true): string {
  const base = `${coords.scope}\0${coords.cacheKey}\0${coords.position}`;
  return modelScoped ? `${base}\0model\0${coords.modelKey}` : base;
}

function inlineOnlyUploadBlobKey(coords: UploadCoords, modelScoped = coords.modelScoped === true): string {
  return blobKey(modelScoped
    ? `inline-only-model\0${coords.cacheKey}\0${coords.position}\0${coords.modelKey}`
    : `inline-only\0${coords.cacheKey}\0${coords.position}`);
}

interface MediaSourceRef extends DaemonFileRef {
  readonly source?: { readonly bytes: Buffer; readonly filename: string };
  readonly load?: (
    signal: AbortSignal | undefined,
  ) => Promise<{ readonly bytes: Buffer; readonly filename: string } | undefined>;
}

interface MediaBudgetEntry {
  readonly messageIndex: number;
  readonly slotIndex: number;
  readonly key: string;
  readonly kind: BudgetMediaKind;
  readonly label: MediaLabel;
  readonly bytes: number;
}

export class AgentMediaResolverService implements IAgentMediaResolverService {
  declare readonly _serviceBrand: undefined;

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
  ) {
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
    { part: ContentPart; bytes: number; mimeType: string }
  >();
  private imageMemoBytes = 0;
  private readonly imageUploadUnsupported = new Set<string>();
  private readonly uploadCoords = new WeakMap<ContentPart, UploadCoords>();
  private readonly resolvedFingerprints = new WeakMap<ContentPart, string>();
  private readonly inlineOnlyUploads = new Set<string>();
  private readonly tentativeInlineOnlyUploads = new Map<AbortSignal | undefined, Map<string, TentativeInlineOnlyUpload>>();
  private readonly rejectedMedia = new Set<string>();
  private readonly rejectedCohortEntries = new Map<string, readonly string[]>();
  private readonly pendingWrites = new Set<Promise<void>>();

  async drainMarkerWrites(): Promise<void> {
    while (this.pendingWrites.size > 0) {
      await Promise.all(this.pendingWrites);
    }
  }

  async dispose(): Promise<void> {
    this.tentativeInlineOnlyUploads.clear();
    await this.drainMarkerWrites();
  }

  private trackWrite(write: Promise<unknown>): Promise<void> {
    const tracked = write.then(
      () => undefined,
      () => undefined,
    );
    this.pendingWrites.add(tracked);
    pendingMarkerWrites.add(tracked);
    void tracked.finally(() => {
      this.pendingWrites.delete(tracked);
      pendingMarkerWrites.delete(tracked);
    });
    return tracked;
  }

  async resolve(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
  ): Promise<readonly Message[]> {
    const includeLocalPaths = this.environmentBinding.current.environmentId === LOCAL_ENVIRONMENT_ID;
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
    const rejectedKeys = await this.findRejectedMedia(messages, requestModelOf(request));
    for (const [messageIndex, message] of messages.entries()) {
      const messageSlots: ContentPart[][] = [];
      slots.push(messageSlots);
      const user = message.role === 'user';
      const position = mediaPositionOfMessage(message);
      for (const [partIndex, part] of message.content.entries()) {
        if (part.type === 'audio_url') {
          const omitted = mediaOmissionOf(part);
          if (omitted !== undefined || takeRejectedOccurrence(rejectedKeys, rejectedLookupKey(part, position))) {
            messageSlots.push([{ type: 'text', text: mediaPlaceholderText('audio', omitted ?? 'stripped') }]);
            changedMessages.add(messageIndex);
            continue;
          }
          const audioUrl = part.audioUrl.url;
          if (this.blobService.isBlobRef(audioUrl)) {
            const audioUnsupported = !capabilityAccepts(requestModelOf(request).spec.capability, 'audio')
              ? 'unsupported'
              : mediaSupportForRequest(request, 'audio', position) === undefined
                ? 'protocol_unsupported'
                : undefined;
            if (audioUnsupported !== undefined) {
              messageSlots.push([{ type: 'text', text: mediaPlaceholderText('audio', audioUnsupported) }]);
              changedMessages.add(messageIndex);
              continue;
            }
            if (this.budgetDropped.has(audioUrl)) {
              messageSlots.push([{ type: 'text', text: mediaPlaceholderText('audio', 'budget') }]);
              changedMessages.add(messageIndex);
              continue;
            }
            signal?.throwIfAborted();
            const [hydrated] = await this.blobService.loadParts([part], signal);
            signal?.throwIfAborted();
            const hydratedPart = hydrated !== undefined && hydrated.type === 'audio_url' && inlineMediaOf(hydrated) !== undefined
              ? hydrated
              : { type: 'text' as const, text: mediaPlaceholderText('audio', 'unavailable') };
            const resolved = this.noteResolvedMedia(budgetEntries, messageIndex, messageSlots.length, audioUrl, 'audio', {}, part, position, hydratedPart);
            messageSlots.push([resolved]);
            changedMessages.add(messageIndex);
            continue;
          }
          const entry = inlineMediaBudgetEntry(part, 'audio', {}, messageIndex, messageSlots.length);
          if (entry !== undefined) budgetEntries.push(entry);
          messageSlots.push([part]);
          continue;
        }
        if (part.type !== 'image_url' && part.type !== 'video_url') {
          messageSlots.push([part]);
          continue;
        }
        const kind: ResolvedMediaKind = part.type === 'image_url' ? 'image' : 'video';
        const daemonRef = daemonFileRefFromPart(part)?.ref;
        const explicitName = user ? mediaNameOf(part) : undefined;
        const needFile =
          daemonRef !== undefined && (includeLocalPaths || (user && explicitName === undefined));
        const file = needFile ? await describeMedia(daemonRef.fileId) : {};
        const label: MediaLabel = {
          name: user ? explicitName ?? file.name : undefined,
          path: includeLocalPaths ? file.path : undefined,
        };
        const previous = message.content[partIndex - 1];
        const omitted = mediaOmissionOf(part);
        if (omitted !== undefined) {
          messageSlots.push([omittedMediaText(kind, omitted, label)]);
          changedMessages.add(messageIndex);
          continue;
        }
        if (takeRejectedOccurrence(rejectedKeys, rejectedLookupKey(part, position))) {
          messageSlots.push([omittedMediaText(kind, 'stripped', label)]);
          changedMessages.add(messageIndex);
          continue;
        }
        if (daemonRef === undefined && this.blobService.isBlobRef(mediaUrlOf(part))) {
          const hydrated = await this.resolveBlobRefPart(part, kind, request, position, label, signal);
          const resolved = this.noteResolvedMedia(budgetEntries, messageIndex, messageSlots.length, mediaUrlOf(part), kind, label, part, position, hydrated);
          messageSlots.push(user && resolved.type !== 'text' ? labelledMedia(resolved, kind, label, previous) : [resolved]);
          changedMessages.add(messageIndex);
          continue;
        }
        if (daemonRef === undefined) {
          const entry = inlineMediaBudgetEntry(part, kind, label, messageIndex, messageSlots.length);
          if (entry !== undefined) budgetEntries.push(entry);
          const labelled = user ? labelledMedia(part, kind, label, previous) : [part];
          if (labelled.length !== 1) changedMessages.add(messageIndex);
          messageSlots.push(labelled);
          continue;
        }
        const resolvedPart =
          kind === 'video'
            ? await this.resolveVideoPart(daemonRef, request, position, label, signal)
            : await this.resolveImagePart(daemonRef, request, position, label, signal);
        const resolved = this.noteResolvedMedia(budgetEntries, messageIndex, messageSlots.length, daemonRef.fileId, kind, label, part, position, resolvedPart);
        messageSlots.push(user && resolved.type !== 'text' ? labelledMedia(resolved, kind, label, previous) : [resolved]);
        changedMessages.add(messageIndex);
      }
    }
    this.applyMediaBudget(slots, budgetEntries, changedMessages);
    if (changedMessages.size === 0) return messages;
    return messages.map((message, index) =>
      changedMessages.has(index) ? { ...message, content: slots[index]!.flat() } : message,
    );
  }

  async recoverFailedUploads(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
    fallbackOnGeneric400 = false,
  ): Promise<boolean> {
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

    const checkUpload = uploadFailureCheckFor(request);
    if (checkUpload === undefined) {
      if (!fallbackOnGeneric400) return false;
      for (const coordsByKey of uploads.values()) {
        for (const coords of coordsByKey.values()) this.deferUploadInlineOnly(coords, signal, true);
      }
      return true;
    }

    const timeout = AbortSignal.timeout(UPLOAD_STATUS_CHECK_TIMEOUT_MS);
    const probeSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const pending = uploads.entries();
    const outcomes: {
      readonly coordsByKey: Map<string, UploadCoords>;
      readonly failed: boolean;
      readonly conclusive: boolean;
    }[] = [];
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_STATUS_CHECK_CONCURRENCY, uploads.size) }, async () => {
        for (const [id, coordsByKey] of pending) {
          if (probeSignal.aborted) break;
          try {
            const failed = await abortable(checkUpload(id, probeSignal), probeSignal);
            outcomes.push({ coordsByKey, failed, conclusive: true });
          } catch {
            outcomes.push({ coordsByKey, failed: false, conclusive: false });
          }
        }
      }),
    );
    signal?.throwIfAborted();
    const allConclusive = outcomes.length === uploads.size && outcomes.every((outcome) => outcome.conclusive);
    const anyFailed = outcomes.some((outcome) => outcome.failed);
    let recovered = false;
    for (const outcome of outcomes) {
      if (outcome.failed) {
        for (const coords of outcome.coordsByKey.values()) await this.markUploadInlineOnly(coords);
        recovered = true;
      } else if (fallbackOnGeneric400 && (!outcome.conclusive || (allConclusive && !anyFailed))) {
        for (const coords of outcome.coordsByKey.values()) {
          this.deferUploadInlineOnly(coords, signal, true, outcome.conclusive);
        }
        recovered = true;
      }
    }
    return recovered;
  }

  commitInlineOnlyUploads(signal?: AbortSignal): Promise<void> {
    const pending = this.tentativeInlineOnlyUploads.get(signal);
    if (pending === undefined) return Promise.resolve();
    this.tentativeInlineOnlyUploads.delete(signal);
    const durable = [...pending.values()].filter((entry) => entry.persist);
    if (durable.length === 0) return Promise.resolve();
    return this.trackWrite((async () => {
      for (const { coords } of durable) await this.markUploadInlineOnly(coords);
    })());
  }

  discardInlineOnlyUploads(signal?: AbortSignal): void {
    this.tentativeInlineOnlyUploads.delete(signal);
  }

  persistRejectedMedia(messages: readonly Message[], model: RequestModel): Promise<void> {
    return this.trackWrite(this.writeRejectedMedia(messages, model));
  }

  private async writeRejectedMedia(messages: readonly Message[], model: RequestModel): Promise<void> {
    const fingerprints: string[] = [];
    for (const message of messages) {
      const position = mediaPositionOfMessage(message);
      for (const part of message.content) {
        if (isMediaPart(part) && mediaOmissionOf(part) === undefined) {
          fingerprints.push(this.resolvedFingerprints.get(part) ?? mediaFingerprintOf(part, position));
        }
      }
    }
    if (fingerprints.length === 0) return;
    const scope = await mediaRejectionScopeFor(model);
    if (scope === undefined) return;
    const sorted = [...fingerprints].toSorted();
    const key = rejectedCohortKey(scope, sorted);
    if (this.rejectedMedia.has(key)) return;
    this.rejectedMedia.add(key);
    this.rejectedCohortEntries.set(key, sorted);
    await this.blobs
      .put(MEDIA_REJECTED_CACHE_SCOPE, key, textEncoder.encode(JSON.stringify(sorted)))
      .catch(() => undefined);
  }

  private async findRejectedMedia(messages: readonly Message[], model: RequestModel): Promise<Map<string, number>> {
    const occurrences: { readonly key: string; readonly part: MediaPart; readonly position: MediaPosition }[] = [];
    const uniqueParts = new Map<string, { readonly part: MediaPart; readonly position: MediaPosition }>();
    for (const message of messages) {
      const position = mediaPositionOfMessage(message);
      for (const part of message.content) {
        if (isMediaPart(part) && mediaOmissionOf(part) === undefined) {
          const key = rejectedLookupKey(part, position);
          occurrences.push({ key, part, position });
          uniqueParts.set(key, { part, position });
        }
      }
    }
    const rejected = new Map<string, number>();
    if (occurrences.length === 0) return rejected;
    const scope = await mediaRejectionScopeFor(model);
    if (scope === undefined) return rejected;
    const fingerprints = new Map<string, string>();
    await Promise.all([...uniqueParts].map(async ([key, { part, position }]) => {
      const fingerprint = mediaFingerprintOf(part, position);
      fingerprints.set(key, fingerprint);
      if (await this.isRejectedCohort(rejectedCohortKey(scope, [fingerprint]))) {
        rejected.set(key, Number.MAX_SAFE_INTEGER);
      }
    }));
    const remainingOccurrences = occurrences.filter(({ key }) => !rejected.has(key));
    const remaining = remainingOccurrences.map(({ key }) => fingerprints.get(key)!);
    if (remaining.length === 0) return rejected;
    if (await this.isRejectedCohort(rejectedCohortKey(scope, remaining))) {
      for (const { key } of remainingOccurrences) rejected.set(key, Number.MAX_SAFE_INTEGER);
      return rejected;
    }
    if (remaining.length > 1) {
      await this.matchRejectedSubCohorts(scope, remainingOccurrences, fingerprints, rejected);
    }
    return rejected;
  }

  private async matchRejectedSubCohorts(
    scope: string,
    remaining: readonly { readonly key: string }[],
    fingerprints: ReadonlyMap<string, string>,
    rejected: Map<string, number>,
  ): Promise<void> {
    const counts = new Map<string, number>();
    const lookupByFingerprint = new Map<string, string>();
    for (const { key } of remaining) {
      const fingerprint = fingerprints.get(key)!;
      counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
      lookupByFingerprint.set(fingerprint, key);
    }
    for (const cohort of await this.listRejectedCohorts(scope)) {
      if (cohort.length >= remaining.length) continue;
      const needed = new Map<string, number>();
      const contained = cohort.every((fingerprint) => {
        const count = (needed.get(fingerprint) ?? 0) + 1;
        if (count > (counts.get(fingerprint) ?? 0)) return false;
        needed.set(fingerprint, count);
        return true;
      });
      if (!contained) continue;
      for (const [fingerprint, count] of needed) {
        const key = lookupByFingerprint.get(fingerprint);
        if (key !== undefined) rejected.set(key, Math.max(rejected.get(key) ?? 0, count));
      }
    }
  }

  private async listRejectedCohorts(scope: string): Promise<readonly (readonly string[])[]> {
    const prefix = rejectedScopePrefix(scope);
    const keys = await this.blobs.list(MEDIA_REJECTED_CACHE_SCOPE, prefix).catch(() => []);
    const cohorts: (readonly string[])[] = [];
    const seen = new Set(keys);
    for (const key of keys) {
      this.rejectedMedia.add(key);
      let fingerprints = this.rejectedCohortEntries.get(key);
      if (fingerprints === undefined) {
        const bytes = await this.blobs.get(MEDIA_REJECTED_CACHE_SCOPE, key).catch(() => undefined);
        fingerprints = parseRejectedCohortFingerprints(bytes);
        if (fingerprints === undefined) continue;
        this.rejectedCohortEntries.set(key, fingerprints);
      }
      cohorts.push(fingerprints);
    }
    for (const [key, fingerprints] of this.rejectedCohortEntries) {
      if (key.startsWith(prefix) && !seen.has(key)) cohorts.push(fingerprints);
    }
    return cohorts;
  }

  private async isRejectedCohort(key: string): Promise<boolean> {
    if (this.rejectedMedia.has(key)) return true;
    const rejected = await this.blobs.has(MEDIA_REJECTED_CACHE_SCOPE, key).catch(() => false);
    if (rejected) this.rejectedMedia.add(key);
    return rejected;
  }

  private checkMediaSupport(
    kind: ResolvedMediaKind,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
  ):
    | {
        readonly support: MediaKindSupport;
        readonly model: RequestModel;
        readonly providerKey: string;
        readonly uploadSupported: boolean;
      }
    | { readonly unsupported: ContentPart } {
    const model = requestModelOf(request);
    const capability = kind === 'image' ? model.spec.capability?.image_in : model.spec.capability?.video_in;
    const support = capability === true ? mediaSupportForRequest(request, kind, position) : undefined;
    if (support !== undefined) {
      return {
        support,
        model,
        providerKey: model.providerType ?? model.protocol,
        uploadSupported: support.sources.includes('file') || support.sources.includes('url'),
      };
    }
    if (kind === 'image') {
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'unsupported',
        model: model.spec.name,
      });
      return { unsupported: capability === true ? degradedImage(label) : unsupportedMedia('image', label) };
    }
    return { unsupported: capability === true ? videoTag(label) : unsupportedMedia('video', label) };
  }

  private async resolveBlobRefPart(
    part: ImageURLPart | VideoURLPart,
    kind: ResolvedMediaKind,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    const check = this.checkMediaSupport(kind, request, position, label);
    if ('unsupported' in check) return check.unsupported;
    if (this.budgetDropped.has(mediaUrlOf(part))) return omittedMediaText(kind, 'budget', label);
    signal?.throwIfAborted();
    const ref: MediaSourceRef = {
      fileId: mediaUrlOf(part),
      load: async (loadSignal) => {
        const [hydrated] = await this.blobService.loadParts([part], loadSignal);
        loadSignal?.throwIfAborted();
        const inline = hydrated !== undefined && isMediaPart(hydrated) ? inlineMediaOf(hydrated) : undefined;
        if (inline === undefined) return undefined;
        return {
          bytes: Buffer.from(inline.data, 'base64'),
          filename: `blob${mediaExtensionForMime(inline.mimeType) ?? '.bin'}`,
        };
      },
    };
    return kind === 'video'
      ? this.resolveVideoPart(ref, request, position, label, signal)
      : this.resolveImagePart(ref, request, position, label, signal);
  }

  private noteResolvedMedia(
    entries: MediaBudgetEntry[],
    messageIndex: number,
    slotIndex: number,
    key: string,
    kind: BudgetMediaKind,
    label: MediaLabel,
    source: MediaPart,
    position: MediaPosition,
    resolved: ContentPart,
  ): ContentPart {
    let occurrence = resolved;
    if (isMediaPart(resolved)) {
      const coords = this.uploadCoords.get(resolved);
      occurrence = { ...resolved };
      if (coords !== undefined) this.uploadCoords.set(occurrence, coords);
      this.resolvedFingerprints.set(occurrence, mediaFingerprintOf(source, position));
    }
    entries.push({ messageIndex, slotIndex, key, kind, label, bytes: inlinePartBytes(resolved) });
    return occurrence;
  }

  private deferUploadInlineOnly(
    coords: UploadCoords,
    signal: AbortSignal | undefined,
    modelScoped = false,
    persist = true,
  ): void {
    let pending = this.tentativeInlineOnlyUploads.get(signal);
    if (pending === undefined) {
      pending = new Map();
      this.tentativeInlineOnlyUploads.set(signal, pending);
      signal?.addEventListener('abort', () => this.discardInlineOnlyUploads(signal), { once: true });
    }
    const scoped: UploadCoords = { ...coords, modelScoped };
    pending.set(inlineOnlyUploadKey(scoped), { coords: scoped, persist });
    this.resolved.delete(coords.cacheKey);
  }

  private async isUploadInlineOnly(coords: UploadCoords, signal?: AbortSignal): Promise<boolean> {
    const sharedKey = inlineOnlyUploadKey(coords, false);
    const modelKey = inlineOnlyUploadKey(coords, true);
    const tentative = this.tentativeInlineOnlyUploads.get(signal);
    if (
      this.inlineOnlyUploads.has(sharedKey) ||
      this.inlineOnlyUploads.has(modelKey) ||
      tentative?.has(sharedKey) === true ||
      tentative?.has(modelKey) === true
    ) {
      return true;
    }
    if (!coords.persistent) return false;
    if (await this.blobs.has(coords.scope, inlineOnlyUploadBlobKey(coords, false)).catch(() => false)) {
      this.inlineOnlyUploads.add(sharedKey);
      return true;
    }
    const inlineOnly = await this.blobs.has(coords.scope, inlineOnlyUploadBlobKey(coords, true)).catch(() => false);
    if (inlineOnly) this.inlineOnlyUploads.add(modelKey);
    return inlineOnly;
  }

  private async markUploadInlineOnly(coords: UploadCoords): Promise<void> {
    const modelScoped = coords.modelScoped === true;
    this.inlineOnlyUploads.add(inlineOnlyUploadKey(coords, modelScoped));
    this.resolved.delete(coords.cacheKey);
    if (!coords.persistent) return;
    await this.trackWrite(
      this.blobs.put(coords.scope, inlineOnlyUploadBlobKey(coords), new Uint8Array([1]))
        .catch(() => undefined),
    );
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
  ): void {
    if (entries.length === 0) return;
    const omit = (entry: MediaBudgetEntry): void => {
      slots[entry.messageIndex]![entry.slotIndex] = [omittedMediaText(entry.kind, 'budget', entry.label)];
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
    if (total <= REQUEST_MEDIA_BUDGET_BYTES) return;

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
    const hasNoSavedPath = entries.some(
      (entry) => droppedNow.has(entry.key) && entry.label.path === undefined,
    );
    try {
      void this.dispatcher.dispatch(
        new WarningIssued({
          agentId: this.scopeContext.agentId,
          code: 'media-budget-exceeded',
          message:
            `Conversation media exceeded the ${String(REQUEST_MEDIA_BUDGET_BYTES / (1024 * 1024))} MB ` +
            `per-request budget; ${String(droppedNow.size)} older media item(s) were omitted` +
            (hasNoSavedPath ? '.' : ' and remain available at their saved paths.'),
        }),
      );
    } catch {
    }
  }

  private async resolveImagePart(
    ref: MediaSourceRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    const check = this.checkMediaSupport('image', request, position, label);
    if ('unsupported' in check) return check.unsupported;
    const { support, model, providerKey, uploadSupported } = check;
    const uploader =
      !uploadSupported || this.imageUploadUnsupported.has(providerKey)
        ? undefined
        : imageUploaderFor(request);
    const inlineKey = `image\0${ref.fileId}`;
    if (uploader === undefined) {
      const memoed = this.memoedImage(inlineKey, model.providerType, support);
      if (memoed !== undefined) return memoed;
      return this.resolveImageUncached(ref, label, model, request, inlineKey, undefined, support, signal);
    }
    const accountScope = await uploadAccountScopeFor(model);
    const coords: UploadCoords = {
      scope: IMAGE_CACHE_SCOPE,
      cacheKey: `${inlineKey}\0${providerKey}\0${model.protocol}\0${model.endpoint.baseUrl ?? ''}\0${accountScope ?? randomUUID()}`,
      modelKey: model.spec.name,
      persistent: accountScope !== undefined,
      position,
    };
    if (await this.isUploadInlineOnly(coords, signal)) {
      const memoed = this.memoedImage(inlineKey, model.providerType, support);
      if (memoed !== undefined) return memoed;
      return this.resolveImageUncached(ref, label, model, request, inlineKey, undefined, support, signal);
    }
    const memoed = this.resolved.get(coords.cacheKey);
    if (memoed?.type === 'image_url' && mediaAcceptsSource(support, memoed)) {
      return this.trackUploadedMedia(coords, memoed);
    }
    const cachedLlmFileId = coords.persistent
      ? await this.readCachedUpload(coords.scope, coords.cacheKey)
      : undefined;
    if (cachedLlmFileId !== undefined) {
      const part: ContentPart = {
        type: 'image_url',
        imageUrl: { url: `ms://${cachedLlmFileId}`, id: cachedLlmFileId },
      };
      if (mediaAcceptsSource(support, part)) {
        return this.trackUploadedMedia(coords, part);
      }
    }
    return this.resolveImageUncached(ref, label, model, request, inlineKey, { uploader, coords }, support, signal);
  }

  private async resolveImageUncached(
    ref: MediaSourceRef,
    label: MediaLabel,
    model: RequestModel,
    request: LlmRequest,
    inlineKey: string,
    upload: { readonly uploader: ImageUploader; readonly coords: UploadCoords } | undefined,
    support: MediaKindSupport,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    let source: { readonly bytes: Buffer; readonly filename: string };
    try {
      source = await this.readMedia(ref, signal);
    } catch {
      signal?.throwIfAborted();
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'image',
        reason: 'read_failed',
        model: model.spec.name,
      });
      return degradedImage(label);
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
      return degradedImage(label);
    }

    if (upload !== undefined) {
      const uploaded = await this.uploadImagePart(model, request, source, mimeType, upload, support, signal);
      if (uploaded !== undefined) return uploaded;
    }
    if (!support.sources.includes('inline')) return degradedImage(label);

    const part: ContentPart = {
      type: 'image_url',
      imageUrl: { url: `data:${mimeType};base64,${source.bytes.toString('base64')}` },
    };
    if (source.bytes.length <= IMAGE_MEMO_MAX_BYTES) {
      this.memoizeImage(inlineKey, part, source.bytes.length, mimeType);
    }
    return part;
  }

  private async uploadImagePart(
    model: RequestModel,
    request: LlmRequest,
    source: { readonly bytes: Buffer; readonly filename: string },
    mimeType: string,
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
      if (await this.isUploadInlineOnly(upload.coords, signal)) return undefined;
      const llmFileId = mediaFileIdOf(uploaded) ?? msFileIdFromUrl(mediaUrlOf(uploaded));
      if (llmFileId !== undefined && upload.coords.persistent) {
        await this.writeCachedUpload(upload.coords.scope, upload.coords.cacheKey, llmFileId);
      }
      return this.trackUploadedMedia(upload.coords, uploaded);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isMediaUploadAuthError(error)) throw error;
      if (error instanceof ImageUploadUnsupportedError) {
        this.imageUploadUnsupported.add(model.providerType ?? model.protocol);
      } else if (error instanceof MediaUploadFailedError) {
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
    providerType: string | undefined,
    support: MediaKindSupport,
  ): ContentPart | undefined {
    const entry = this.imageMemo.get(cacheKey);
    if (entry === undefined) return undefined;
    if (!isModelAcceptedImageMime(entry.mimeType, providerType)) return undefined;
    if (!mediaAcceptsSource(support, entry.part)) return undefined;
    this.imageMemo.delete(cacheKey);
    this.imageMemo.set(cacheKey, entry);
    return entry.part;
  }

  private memoizeImage(
    cacheKey: string,
    part: ContentPart,
    bytes: number,
    mimeType: string,
  ): void {
    const previous = this.imageMemo.get(cacheKey);
    if (previous !== undefined) {
      this.imageMemo.delete(cacheKey);
      this.imageMemoBytes -= previous.bytes;
    }
    this.imageMemo.set(cacheKey, { part, bytes, mimeType });
    this.imageMemoBytes += bytes;
    for (const [key, entry] of this.imageMemo) {
      if (this.imageMemoBytes <= IMAGE_MEMO_MAX_TOTAL_BYTES) return;
      this.imageMemo.delete(key);
      this.imageMemoBytes -= entry.bytes;
    }
  }

  private async resolveVideoPart(
    ref: MediaSourceRef,
    request: LlmRequest,
    position: MediaPosition,
    label: MediaLabel,
    signal: AbortSignal | undefined,
  ): Promise<ContentPart> {
    const check = this.checkMediaSupport('video', request, position, label);
    if ('unsupported' in check) return check.unsupported;
    const { support, model, providerKey, uploadSupported } = check;
    const uploadable = uploadSupported && supportsLlmUpload(request, 'video');
    const accountScope = uploadable ? await uploadAccountScopeFor(model) : undefined;
    const coords: UploadCoords = {
      scope: VIDEO_CACHE_SCOPE,
      cacheKey: uploadable
        ? `${ref.fileId}\0${providerKey}\0${model.protocol}\0${model.endpoint.baseUrl ?? ''}\0${accountScope ?? randomUUID()}`
        : `${ref.fileId}\0${providerKey}\0${model.protocol}\0${support.sources.join(',')}`,
      modelKey: model.spec.name,
      persistent: uploadable && accountScope !== undefined,
      position,
    };
    const uploadCache = uploadable && !(await this.isUploadInlineOnly(coords, signal));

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
    ref: MediaSourceRef,
    label: MediaLabel,
    model: RequestModel,
    request: LlmRequest,
    coords: UploadCoords,
    support: MediaKindSupport,
    signal: AbortSignal | undefined,
    uploadCache: boolean,
  ): Promise<{ part: ContentPart; memoize: boolean }> {
    if (uploadCache && coords.persistent) {
      const cachedLlmFileId = await this.readCachedUpload(coords.scope, coords.cacheKey);
      if (cachedLlmFileId !== undefined) {
        const part: ContentPart = {
          type: 'video_url',
          videoUrl: { url: `ms://${cachedLlmFileId}`, id: cachedLlmFileId },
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
        part: inlineSupported ? inlineVideoPart(bytes, mimeType) : videoTag(label),
        memoize: inlineSupported,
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
          part: inlineSupported ? inlineVideoPart(bytes, mimeType) : videoTag(label),
          memoize: true,
        };
      }
      const llmFileId = mediaFileIdOf(uploaded) ?? msFileIdFromUrl(mediaUrlOf(uploaded));
      if (llmFileId !== undefined && coords.persistent) {
        await this.writeCachedUpload(coords.scope, coords.cacheKey, llmFileId);
      }
      return { part: this.trackUploadedMedia(coords, uploaded), memoize: true };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (isMediaUploadAuthError(error)) throw error;
      if (error instanceof MediaUploadFailedError) await this.markUploadInlineOnly(coords);
      this.telemetry.track2('media_resolve_fallback', {
        kind: 'video',
        reason: 'upload_failed',
        model: model.spec.name,
      });
      if (error instanceof MediaUploadFailedError || isVideoUploadUnsupportedError(error)) {
        return {
          part: inlineSupported ? inlineVideoPart(bytes, mimeType) : videoTag(label),
          memoize: true,
        };
      }
      return { part: videoTag(label), memoize: false };
    }
  }

  private async readMedia(
    ref: MediaSourceRef,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly bytes: Buffer; readonly filename: string }> {
    if (ref.source !== undefined) return ref.source;
    if (ref.load !== undefined) {
      signal?.throwIfAborted();
      const loaded = await ref.load(signal);
      if (loaded === undefined) throw new Error(`media ${ref.fileId} is unavailable`);
      return loaded;
    }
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

  private async readCachedUpload(scope: string, cacheKey: string): Promise<string | undefined> {
    const data = await this.blobs.get(scope, blobKey(cacheKey)).catch(() => undefined);
    if (data === undefined) return undefined;
    const llmFileId = textDecoder.decode(data);
    return PROVIDER_ID_RE.test(llmFileId) ? llmFileId : undefined;
  }

  private async writeCachedUpload(
    scope: string,
    cacheKey: string,
    llmFileId: string,
  ): Promise<void> {
    if (!PROVIDER_ID_RE.test(llmFileId)) return;
    await this.blobs.put(scope, blobKey(cacheKey), textEncoder.encode(llmFileId)).catch(
      () => undefined,
    );
  }
}

async function uploadAccountScopeFor(model: RequestModel): Promise<string | undefined> {
  let credential: LlmCredential | undefined;
  if (model.endpoint.credentials !== undefined) {
    try {
      credential = await model.endpoint.credentials.resolve();
    } catch {
      return undefined;
    }
  }
  const accountHash = accountHashOf(model, credential);
  const routingHash = routingHeadersHash(model.endpoint.headers, credential?.headers);
  return routingHash.length > 0 ? `${accountHash}\0${routingHash}` : accountHash;
}

function accountHashOf(model: RequestModel, credential: LlmCredential | undefined): string {
  let identity: string | undefined;
  const authorization =
    (credential?.headers !== undefined ? headerValue(credential.headers, 'authorization') : undefined) ??
    (model.endpoint.headers !== undefined ? headerValue(model.endpoint.headers, 'authorization') : undefined);
  if (authorization !== undefined) {
    identity = `authorization\0${authorization.trim()}`;
  } else if (credential?.apiKey !== undefined && credential.apiKey.length > 0) {
    identity = `api-key\0${stableJwtSubject(credential.apiKey) ?? credential.apiKey}`;
  }
  if (identity === undefined) return 'no-key';
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

function routingHeadersHash(
  endpointHeaders: Readonly<Record<string, string>> | undefined,
  credentialHeaders: Readonly<Record<string, string>> | undefined,
): string {
  const normalized = new Map<string, string>();
  for (const headers of [endpointHeaders, credentialHeaders]) {
    if (headers === undefined) continue;
    for (const [name, value] of Object.entries(headers)) {
      const lower = name.trim().toLowerCase();
      if (lower.length === 0 || lower === 'authorization') continue;
      normalized.set(lower, value.trim());
    }
  }
  if (normalized.size === 0) return '';
  const canonical = [...normalized.entries()].toSorted(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

async function mediaRejectionScopeFor(model: RequestModel): Promise<string | undefined> {
  let credential: LlmCredential | undefined;
  if (model.endpoint.credentials !== undefined) {
    try {
      credential = await model.endpoint.credentials.resolve();
    } catch {
      return undefined;
    }
  }
  return [
    model.providerType ?? model.protocol,
    model.protocol,
    model.spec.name,
    model.endpoint.baseUrl ?? '',
    accountHashOf(model, credential),
    routingHeadersHash(model.endpoint.headers, credential?.headers),
  ].join('\0');
}

function mediaPositionOfMessage(message: Message): MediaPosition {
  return message.role === 'tool' ? 'tool_result' : 'content';
}

function canonicalMediaKeyOf(part: MediaPart): string {
  const url = mediaUrlOf(part);
  const fileId = mediaFileIdOf(part) ?? '';
  if (url.startsWith(BLOBREF_PROTOCOL)) {
    const rest = url.slice(BLOBREF_PROTOCOL.length);
    const semi = rest.indexOf(';');
    if (semi > 0 && semi < rest.length - 1) {
      return `${part.type}\0${fileId}\0blob-content\0${rest}`;
    }
  }
  const inline = inlineMediaOf(part);
  if (inline !== undefined) {
    const hash = createHash('sha256').update(inline.data, 'utf8').digest('hex');
    return `${part.type}\0${fileId}\0blob-content\0${inline.mimeType};${hash}`;
  }
  return mediaKeyOf(part);
}

function rejectedLookupKey(part: MediaPart, position: MediaPosition): string {
  return `${position}\0${canonicalMediaKeyOf(part)}`;
}

function takeRejectedOccurrence(rejected: Map<string, number>, key: string): boolean {
  const count = rejected.get(key) ?? 0;
  if (count === 0) return false;
  rejected.set(key, count - 1);
  return true;
}

function mediaFingerprintOf(part: MediaPart, position: MediaPosition): string {
  return createHash('sha256').update(rejectedLookupKey(part, position)).digest('hex');
}

function rejectedScopePrefix(scope: string): string {
  return `${createHash('sha256').update(scope).digest('hex')}-`;
}

function rejectedCohortKey(scope: string, fingerprints: readonly string[]): string {
  const sorted = [...fingerprints].toSorted();
  const cohortHash = createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  return `${rejectedScopePrefix(scope)}${cohortHash}`;
}

function parseRejectedCohortFingerprints(bytes: Uint8Array | undefined): readonly string[] | undefined {
  if (bytes === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes));
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const fingerprints: string[] = [];
    for (const item of parsed as readonly unknown[]) {
      if (typeof item !== 'string' || item.length === 0) return undefined;
      fingerprints.push(item);
    }
    return fingerprints;
  } catch {
    return undefined;
  }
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

function withMediaTag(text: string, kind: BudgetMediaKind, label: MediaLabel): ContentPart {
  const tag = buildMediaTag(kind, label);
  return { type: 'text', text: tag === undefined ? text : `${text}\n${tag}` };
}

function pathTagOr(fallback: string, kind: BudgetMediaKind, label: MediaLabel): ContentPart {
  if (label.path === undefined) return withMediaTag(fallback, kind, label);
  return { type: 'text', text: `${buildMediaOpenTag(kind, label)}</${kind}>` };
}

function omittedMediaText(
  kind: BudgetMediaKind,
  reason: MediaPlaceholderReason,
  label: MediaLabel,
): ContentPart {
  return pathTagOr(mediaPlaceholderText(kind, reason), kind, label);
}

function inlineMediaBudgetEntry(
  part: ContentPart,
  kind: BudgetMediaKind,
  label: MediaLabel,
  messageIndex: number,
  slotIndex: number,
): MediaBudgetEntry | undefined {
  if (!isMediaPart(part)) return undefined;
  const url = mediaUrlOf(part);
  if (!isDataUrl(url)) return undefined;
  const hash = createHash('sha256').update(kind).update('\0').update(url).digest('hex');
  return { messageIndex, slotIndex, key: `inline\0${hash}`, kind, label, bytes: url.length };
}

function inlinePartBytes(part: ContentPart): number {
  if (!isMediaPart(part)) return 0;
  const url = mediaUrlOf(part);
  return isDataUrl(url) ? url.length : 0;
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

function msFileIdFromUrl(url: string): string | undefined {
  if (!url.startsWith('ms://')) return undefined;
  const id = url.slice('ms://'.length);
  return id.length > 0 ? id : undefined;
}

function blobKey(cacheKey: string): string {
  return createHash('sha256').update(cacheKey).digest('hex');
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

registerScopedService(
  LifecycleScope.Agent,
  IAgentMediaResolverService,
  AgentMediaResolverService,
  ScopeActivation.OnScopeCreated,
  'media',
);
