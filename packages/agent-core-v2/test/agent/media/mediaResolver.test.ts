import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { Jimp } from 'jimp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { AgentBlobServiceImpl } from '#/agent/blob/agentBlobServiceImpl';
import {
  ScopeActivation,
  _clearScopedRegistryForTests,
  registerScopedService,
} from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { createScopedTestHost, createServices, stubPair } from '#/_base/di/test';
import type { Event2 } from '#/app/event/event2';
import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import { registerAgentMediaPolicy, registerAgentMediaTools } from '#/agent/loop/mediaPolicy';
import { AgentLoopRequestObserver } from '#/agent/loop/requestObservation';
import type { ILogService } from '#/_base/log/log';
import { ISessionUsageService } from '#/session/usage/sessionUsage';
import { ISessionTokenCountingService } from '#/session/tokenCounting/sessionTokenCounting';
import { SessionRequestAttributionService } from '#/session/requestAttribution/requestAttributionService';
import { resolveEndpoint } from '@moonshot-ai/core/llm/endpoint';
import { emptyUsage } from '@moonshot-ai/core/llm/usage';
import { createStructureRecovery, createStructureResolver } from '#/agent/loop/projectionPolicy';
import { AgentLoopProjector } from '#/agent/loop/projector';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { createLoop } from '@moonshot-ai/core/loop/index';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';
import { buildKimiFileUrl } from '#/agent/media/kimiFileUrl';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { mcpResultToExecutableOutput } from '#/agent/mcp/output';
import type { ImageUploader, VideoUploader } from '#/provider-catalog/model/media';
import type { Model } from '#/provider-catalog/model/catalog';
import type { LlmFiles, LlmCredentialProvider, LlmRequest } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequester } from '@moonshot-ai/core/llm/requester';
import { streamLlmRequest } from '@moonshot-ai/core/llm/stream';
import { AgentMediaResolverService, drainMediaMarkerWrites } from '#/agent/media/mediaResolverService';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { SessionMediaStoreService } from '#/agent/media/sessionMediaStoreService';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Event } from '#/_base/event';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { type GetResult, IFileService } from '#/app/file/fileService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { mediaPlaceholderText, type ContentPart, type ImageURLPart, type Message, type VideoURLPart } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmRunEvent } from '@moonshot-ai/core/llm/response';
import type { Protocol } from '#/provider-catalog/protocol/protocol';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { makeSessionContext } from '#/session/sessionContext/sessionContext';

import { registerStateServices } from '../../state/stubs';
import { createStaticCredentialProvider } from '#human/credentials/credentials';
import { ImageUploadUnsupportedError } from '#/provider-catalog/errors';
import { ProviderCatalogService, resolveOutboundHeaders } from '#/provider-catalog/providerCatalogService';

const FILE_ID = 'file_abc';
const VIDEO_BYTES = Buffer.from('tiny fake mp4 bytes');
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const BMP_BYTES = Buffer.from([0x42, 0x4d, 0x46, 0x00, 0x00, 0x00, 0x00, 0x00]);
const TIFF_BYTES = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
const MP4_MAGIC_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
]);
const IMAGE_UNAVAILABLE_TEXT = '[image omitted: the uploaded file is no longer available]';
const VIDEO_UNAVAILABLE_TEXT = '[video omitted: the uploaded file is no longer available]';
const VIDEO_TAG = '<video path="/cache/file_abc.mp4"></video>';
const IMAGE_TAG = '<image path="/cache/file_abc.png"></image>';
const IMAGE_CAPABILITY_HINT =
  '[image omitted: the current model does not support image input; use a model with image input capability or convert the file to text]';
const VIDEO_CAPABILITY_HINT =
  '[video omitted: the current model does not support video input; use a model with video input capability or convert the file to text]';
const PNG_DATA_URL = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;

function videoMessage(url: string): Message {
  return { role: 'user', content: [{ type: 'video_url', videoUrl: { url } }] };
}

function imageMessage(url: string, ...before: ContentPart[]): Message {
  return {
    role: 'user',
    content: [...before, { type: 'image_url', imageUrl: { url } }],
  };
}

function firstPart(messages: readonly Message[]) {
  return messages[0]!.content[0]!;
}

function fileService(files: Map<string, { name: string; bytes: Buffer }>): IFileService {
  return {
    _serviceBrand: undefined,
    save: async () => {
      throw new Error('unused');
    },
    delete: async () => {},
    get: async (fileId): Promise<GetResult> => {
      const file = files.get(fileId);
      if (file === undefined) throw new Error(`file not found: ${fileId}`);
      return {
        meta: {
          id: fileId,
          name: file.name,
          media_type: 'video/mp4',
          size: file.bytes.length,
          created_at: new Date(0).toISOString(),
        },
        stream: () => Readable.from([file.bytes]),
      };
    },
  };
}

function countingFileService(files: Map<string, { name: string; bytes: Buffer }>): {
  service: IFileService;
  readonly gets: number;
} {
  const base = fileService(files);
  let gets = 0;
  return {
    service: {
      ...base,
      get: async (fileId) => {
        gets++;
        return base.get(fileId);
      },
    },
    get gets() {
      return gets;
    },
  };
}

function blobStore(): IBlobStore {
  const data = new Map<string, Uint8Array>();
  return {
    _serviceBrand: undefined,
    put: async (scope, key, bytes) => {
      data.set(`${scope}/${key}`, bytes);
    },
    putStream: async (scope, key, source) => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of source) chunks.push(chunk);
      data.set(`${scope}/${key}`, Buffer.concat(chunks));
    },
    get: async (scope, key) => data.get(`${scope}/${key}`),
    getStream: async function* (scope, key) {
      const bytes = data.get(`${scope}/${key}`);
      if (bytes !== undefined) yield bytes;
    },
    has: async (scope, key) => data.has(`${scope}/${key}`),
    delete: async (scope, key) => {
      data.delete(`${scope}/${key}`);
    },
    list: async (scope, prefix) => {
      const base = `${scope}/`;
      return [...data.keys()]
        .filter((key) => key.startsWith(base))
        .map((key) => key.slice(base.length))
        .filter((key) => prefix === undefined || key.startsWith(prefix));
    },
  };
}

const telemetry = { track2: () => {} } as unknown as ITelemetryService;

const stubDispatcher = {
  _serviceBrand: undefined,
  dispatch: async () => {},
} as unknown as IEventDispatcher;

const stubScopeContext = makeAgentScopeContext({ agentId: 'main', agentScope: '' });

function stubEnvironmentBinding(environmentId = LOCAL_ENVIRONMENT_ID): IAgentEnvironmentBindingService {
  return {
    _serviceBrand: undefined,
    current: { environmentId },
    onDidChange: Event.None as IAgentEnvironmentBindingService['onDidChange'],
    bind: () => {
      throw new Error('unused');
    },
    rebindLocalWorkDir: async () => {
      throw new Error('unused');
    },
  };
}

const localEnvironment = stubEnvironmentBinding();

function stubMediaStore(sessionDir = '/nonexistent-session'): ISessionMediaStore {
  return {
    _serviceBrand: undefined,
    put: async () => {
      throw new Error('unused');
    },
    get: async () => undefined,
    pathFor: (fileId, ext) => join(sessionDir, 'media', `${fileId}${ext}`),
    resolveDisplayPath: async (fileId) => {
      const dir = join(sessionDir, 'media');
      const keys: string[] = await readdir(dir).catch(() => []);
      const key = keys.find((name) => name === fileId || name.startsWith(`${fileId}.`));
      return key === undefined ? undefined : join(dir, key);
    },
    read: async () => undefined,
    open: async () => undefined,
    materialize: async () => {
      throw new Error('unused');
    },
  };
}

let sessionDir: string;

async function plantCanonical(fileId: string, ext: string, bytes: Buffer): Promise<string> {
  const canonical = join(sessionDir, 'media', `${fileId}${ext}`);
  await mkdir(join(sessionDir, 'media'), { recursive: true });
  await writeFile(canonical, bytes);
  return canonical;
}

interface TestMediaResolution {
  readonly model: Model;
  readonly requester: InitializedLlmRequester;
}

function requester(opts: {
  videoIn?: boolean;
  imageIn?: boolean;
  audioIn?: boolean;
  protocol?: Protocol;
  providerType?: string;
  modelName?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  uploadVideo?: VideoUploader;
  uploadImage?: ImageUploader;
  credentialProvider?: LlmCredentialProvider;
  hasFailed?: (id: string) => Promise<boolean>;
}): TestMediaResolution {
  const model: TestMediaResolution['model'] = {
    id: 'm',
    aliases: [],
    protocol: opts.protocol ?? 'openai',
    spec: {
      provider: opts.providerType ?? 'kimi',
      name: opts.modelName ?? 'stub',
      capability: {
        video_in: opts.videoIn ?? true,
        image_in: opts.imageIn ?? true,
        audio_in: opts.audioIn ?? false,
      },
      thinking: { alwaysThinking: false },
      maxContextSize: 1000,
    },
    endpoint: {
      baseUrl: opts.baseUrl,
      headers: opts.headers ?? {},
      credentials: opts.credentialProvider,
    },
    providerName: 'p',
    providerType: opts.providerType ?? 'kimi',
  };
  const hasFailed = opts.hasFailed;
  const files: LlmFiles = {
    kinds: new Set([
      ...(opts.uploadVideo === undefined ? [] : ['video' as const]),
      ...(opts.uploadImage === undefined ? [] : ['image' as const]),
    ]),
    upload: async (file, { signal }) => {
      if (file.kind === 'video' && opts.uploadVideo !== undefined) {
        const part = await opts.uploadVideo(
          { data: file.data, mimeType: file.mimeType, filename: file.filename },
          { signal },
        );
        return part.videoUrl;
      }
      if (file.kind === 'image' && opts.uploadImage !== undefined) {
        const part = await opts.uploadImage(
          { data: file.data, mimeType: file.mimeType, filename: file.filename },
          { signal },
        );
        return part.imageUrl;
      }
      throw new Error(`unexpected ${file.kind} upload`);
    },
    ...(hasFailed === undefined ? {} : { hasFailed: (id: string) => hasFailed(id) }),
  };
  const initial = new ProviderCatalogService().createRequester(model);
  return {
    model,
    requester: initial.with({ endpoint: { files } }),
  };
}

function resolveMedia(
  service: IAgentMediaResolverService,
  messages: readonly Message[],
  resolution: TestMediaResolution,
  signal?: AbortSignal,
): Promise<readonly Message[]> {
  return service.resolve(messages, resolution.requester.request({ content: { messages: [] } }), signal);
}

function fileOnlyRequest(resolution: TestMediaResolution): LlmRequest {
  const base = resolution.requester.request({ content: { messages: [] } });
  return {
    ...base,
    protocol: {
      ...base.protocol,
      base: {
        ...base.protocol.base,
        media: {
          kinds: {
            image: { mimes: 'any', sources: ['file'], inToolResult: 'native' },
            video: { mimes: 'any', sources: ['file'], inToolResult: 'native' },
          },
        },
      },
    },
  };
}

function msPart(id: string): VideoURLPart {
  return {
    type: 'video_url',
    videoUrl: { url: `ms://${id}`, id },
  };
}

function msImagePart(id: string): ImageURLPart {
  return {
    type: 'image_url',
    imageUrl: { url: `ms://${id}`, id },
  };
}

function createRequestObserver(service: IAgentMediaResolverService): AgentLoopRequestObserver {
  return new AgentLoopRequestObserver(
    { info: () => {}, warn: () => {}, error: () => {} } as unknown as ILogService,
    telemetry,
    stubDispatcher,
    { record: async () => {}, status: () => ({}) } as unknown as ISessionUsageService,
    { measured: () => {} } as unknown as ISessionTokenCountingService,
    stubScopeContext,
    new AgentStateService(),
    new SessionRequestAttributionService(),
    service,
  );
}

async function generateKimiMediaRequest(
  service: IAgentMediaResolverService,
  messages: readonly Message[],
  fetch: typeof globalThis.fetch,
  apiKey = 'YOUR_API_KEY',
  infiniteRetry = false,
  maxAttemptsPerStep = 10,
  modelName = 'stub',
  observer?: AgentLoopRequestObserver,
): Promise<LlmOutcome> {
  const { model } = requester({
    providerType: 'kimi',
    modelName,
    baseUrl: 'https://example.test/v1',
    credentialProvider: createStaticCredentialProvider(apiKey),
  });
  const routed = new ProviderCatalogService()
    .createRequester(model, { protocol: { stream: false } })
    .with({
      endpoint: {
        fetch: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
          input === 'data:,' ? Promise.resolve(new Response()) : fetch(input, init),
      },
    });
  const policy = createPolicyRegistry();
  registerAgentMediaTools(policy);
  registerAgentMediaPolicy(policy, service);
  const signal = new AbortController().signal;
  const request = routed.request({
    attributes: { modelAlias: 'stub' },
    profile: { systemPrompt: '' },
    content: { messages },
    policy: {
      ...policy.asPolicy(),
      retry: { infiniteRetry, maxAttemptsPerStep },
    },
  });
  const observation = observer?.start(request);
  const events: LlmRunEvent[] = [];
  for await (const event of streamLlmRequest(request, {
    signal,
    ...(observation === undefined ? {} : {
      onAttempt: (attemptRequest, info) => observation.attempt(attemptRequest, info),
      onEvent: (event) => observation.event(event),
    }),
  })) {
    events.push(event);
  }
  const ended = events.findLast((event) => event.type === 'llm.ended');
  if (ended === undefined || ended.type !== 'llm.ended') throw new Error('missing llm.ended');
  observation?.settle(ended.outcome, signal);
  return ended.outcome;
}

async function generateKimiMediaLoopSideRequest(
  service: IAgentMediaResolverService,
  messages: readonly Message[],
  fetch: typeof globalThis.fetch,
  observer: AgentLoopRequestObserver,
): Promise<LlmOutcome> {
  const { model } = requester({
    providerType: 'kimi',
    modelName: 'stub',
    baseUrl: 'https://example.test/v1',
    credentialProvider: createStaticCredentialProvider('YOUR_API_KEY'),
  });
  const routed = new ProviderCatalogService()
    .createRequester(model, { protocol: { stream: false } })
    .with({
      endpoint: {
        fetch: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
          input === 'data:,' ? Promise.resolve(new Response()) : fetch(input, init),
      },
      attributes: { modelAlias: 'stub' },
      profile: { systemPrompt: '' },
    });
  const loop = createLoop({
    requester: routed as FullLoopLlmRequester,
    llmObserver: observer,
    executor: {
      execute: () => {
        throw new Error('unexpected tool call');
      },
    },
  });
  registerAgentMediaTools(loop.policy);
  registerAgentMediaPolicy(loop.policy, service);
  try {
    return await loop.requester.with({
      content: { messages },
      attributes: { kind: 'prediction', turnId: 0 },
      policy: { retry: { maxAttemptsPerStep: 1 } },
    }).generate({}, { signal: new AbortController().signal });
  } finally {
    await loop.close();
  }
}

function mockCompletion(): Response {
  return Response.json({
    id: 'completion_1',
    model: 'stub',
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
  });
}

function multipartFilename(body: string): string {
  const name = /filename="([^"]+)"/.exec(body)?.[1];
  if (name === undefined) throw new Error('missing multipart filename');
  return name;
}

function fakeJwt(claims: Record<string, unknown>): string {
  const encode = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.${Buffer.from('sig').toString('base64url')}`;
}

let disposables: DisposableStore;

beforeEach(async () => {
  disposables = new DisposableStore();
  sessionDir = await mkdtemp(join(tmpdir(), 'media-resolver-'));
});

afterEach(async () => {
  disposables.dispose();
  await rm(sessionDir, { recursive: true, force: true });
});

function resolver(
  files: Map<string, { name: string; bytes: Buffer }>,
  sessionDir?: string,
  mediaStore: ISessionMediaStore = stubMediaStore(sessionDir),
  events: Event2[] = [],
  environmentId = LOCAL_ENVIRONMENT_ID,
): IAgentMediaResolverService {
  const ix = createServices(disposables, {
    base: [registerStateServices],
    additionalServices: (reg) => {
      reg.defineInstance(IFileService, fileService(files));
      reg.defineInstance(IBlobStore, blobStore());
      reg.defineInstance(ITelemetryService, telemetry);
      reg.defineInstance(ISessionMediaStore, mediaStore);
      reg.defineInstance(IEventDispatcher, {
        _serviceBrand: undefined,
        dispatch: async (event: Event2) => {
          events.push(event);
        },
      } as unknown as IEventDispatcher);
      reg.defineInstance(
        IAgentScopeContext,
        makeAgentScopeContext({ agentId: 'main', agentScope: '' }),
      );
      reg.defineInstance(IAgentEnvironmentBindingService, stubEnvironmentBinding(environmentId));
      reg.define(IAgentBlobService, AgentBlobServiceImpl);
      reg.define(IAgentMediaResolverService, AgentMediaResolverService);
    },
  });
  return ix.get(IAgentMediaResolverService);
}

describe('AgentMediaResolverService video strategy', () => {
  it('uploads a kimi-file video once and reuses the cached reference on later steps', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));
    const req = requester({ uploadVideo: upload });
    const message = videoMessage(buildKimiFileUrl(FILE_ID));

    const first = await resolveMedia(res, [message], req);
    const second = await resolveMedia(res, [message], req);

    expect(firstPart(first)).toEqual(msPart('prov-1'));
    expect(firstPart(second)).toEqual(msPart('prov-1'));
    expect(upload).toHaveBeenCalledTimes(1);

    const plain = [videoMessage('ms://already-uploaded')];
    expect(await resolveMedia(res, plain, req)).toBe(plain);
  });

  it('degrades to a capability hint when the current model cannot accept video, ignoring a memoized upload', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const canonical = await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES);
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]), sessionDir);
    const message = videoMessage(buildKimiFileUrl(FILE_ID));

    const capable = await resolveMedia(res, [message], requester({ uploadVideo: upload }));
    expect(capable[0]!.content).toEqual([
      { type: 'text', text: `<video path="${canonical}">` },
      msPart('prov-1'),
      { type: 'text', text: '</video>' },
    ]);

    const incapable = await resolveMedia(res, 
      [message],
      requester({ videoIn: false, uploadVideo: upload }),
    );
    expect(firstPart(incapable)).toEqual({
      type: 'text',
      text: `${VIDEO_CAPABILITY_HINT}\n<video path="${canonical}"></video>`,
    });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('reuses a persisted upload across resolver instances without re-uploading', async () => {
    const files = new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]);
    const blobs = blobStore();
    const message = videoMessage(buildKimiFileUrl(FILE_ID));

    const upload1 = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext)),
      [message],
      requester({ uploadVideo: upload1 }),
    );

    const upload2 = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-2'));
    const out = await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext)),
      [message],
      requester({ uploadVideo: upload2 }),
    );

    expect(firstPart(out)).toEqual(msPart('prov-1'));
    expect(upload1).toHaveBeenCalledTimes(1);
    expect(upload2).not.toHaveBeenCalled();
  });

  type TagCase = {
    name: string;
    files: Map<string, { name: string; bytes: Buffer }>;
    fileId: string;
    modelUnsupported?: boolean;
    req: (upload: VideoUploader | undefined) => TestMediaResolution;
  };

  it.each<TagCase>([
    {
      name: 'the model cannot ingest video',
      files: new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]),
      fileId: FILE_ID,
      modelUnsupported: true,
      req: (upload) => requester({ videoIn: false, uploadVideo: upload }),
    },
    {
      name: 'a no-upload provider whose wire drops inline video (openai family)',
      files: new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]),
      fileId: FILE_ID,
      req: () => requester({ protocol: 'openai', uploadVideo: undefined }),
    },
    {
      name: 'the bytes do not sniff as a video',
      files: new Map([[FILE_ID, { name: 'clip.mp4', bytes: PNG_BYTES }]]),
      fileId: FILE_ID,
      req: (upload) => requester({ uploadVideo: upload }),
    },
    {
      name: 'the reference is stale',
      files: new Map(),
      fileId: 'missing',
      req: (upload) => requester({ uploadVideo: upload }),
    },
  ])('degrades when $name', async ({ files, fileId, modelUnsupported, req }) => {
    const upload = vi.fn();
    const canonical =
      fileId === FILE_ID ? await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES) : undefined;
    const out = await resolveMedia(resolver(files, sessionDir), 
      [videoMessage(buildKimiFileUrl(fileId))],
      req(upload),
    );

    expect(firstPart(out)).toEqual({
      type: 'text',
      text:
        canonical === undefined
          ? VIDEO_UNAVAILABLE_TEXT
          : modelUnsupported === true
            ? `${VIDEO_CAPABILITY_HINT}\n<video path="${canonical}"></video>`
            : `<video path="${canonical}"></video>`,
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('rethrows an auth failure so it can drive credential refresh', async () => {
    const upload = vi.fn(async () => {
      throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
    });
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));

    await expect(
      resolveMedia(res, [videoMessage(buildKimiFileUrl(FILE_ID))], requester({ uploadVideo: upload })),
    ).rejects.toThrow('unauthorized');
  });

  it('invalidates recoverable credentials and retries the upload once on a 401', async () => {
    let invalidations = 0;
    const credentialProvider: LlmCredentialProvider = {
      resolve: () => ({ apiKey: 'tok' }),
      canRecover: (error) => (error as { statusCode?: number }).statusCode === 401,
      invalidate: () => {
        invalidations += 1;
      },
    };
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-9'));
    upload.mockRejectedValueOnce(Object.assign(new Error('unauthorized'), { statusCode: 401 }));
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));

    const out = await resolveMedia(res, 
      [videoMessage(buildKimiFileUrl(FILE_ID))],
      requester({ uploadVideo: upload, credentialProvider }),
    );

    expect(firstPart(out)).toEqual(msPart('prov-9'));
    expect(upload).toHaveBeenCalledTimes(2);
    expect(invalidations).toBe(1);
  });

  it('rethrows a cancelled upload without memoizing the fallback', async () => {
    const controller = new AbortController();
    const interrupted = vi.fn(async () => {
      controller.abort();
      throw new Error('socket closed');
    });
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));
    const message = videoMessage(buildKimiFileUrl(FILE_ID));

    await expect(
      resolveMedia(res, [message], requester({ uploadVideo: interrupted }), controller.signal),
    ).rejects.toThrow('socket closed');

    const retry = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const out = await resolveMedia(res, [message], requester({ uploadVideo: retry }));
    expect(firstPart(out)).toEqual(msPart('prov-1'));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('retries the upload on a later step after a transient failure instead of freezing the tag', async () => {
    let uploadCalls = 0;
    const upload = vi.fn(async (): Promise<VideoURLPart> => {
      uploadCalls += 1;
      if (uploadCalls === 1) throw new Error('files endpoint unavailable');
      return msPart('prov-1');
    });
    const canonical = await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES);
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]), sessionDir);
    const message = videoMessage(buildKimiFileUrl(FILE_ID));
    const req = requester({ uploadVideo: upload });

    const failed = await resolveMedia(res, [message], req);
    expect(firstPart(failed)).toEqual({
      type: 'text',
      text: `<video path="${canonical}"></video>`,
    });

    const retried = await resolveMedia(res, [message], req);
    expect(retried[0]!.content).toEqual([
      { type: 'text', text: `<video path="${canonical}">` },
      msPart('prov-1'),
      { type: 'text', text: '</video>' },
    ]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('emits an unavailable placeholder when a stale reference has no canonical copy', async () => {
    const out = await resolveMedia(resolver(new Map()), 
      [videoMessage(buildKimiFileUrl('missing'))],
      requester({ uploadVideo: vi.fn() }),
    );

    expect(firstPart(out)).toEqual({
      type: 'text',
      text: VIDEO_UNAVAILABLE_TEXT,
    });
  });

  it('re-uploads when the resolved account changes, reusing the upload while it stays the same', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));
    const message = videoMessage(buildKimiFileUrl(FILE_ID));
    const accountA = requester({ uploadVideo: upload, credentialProvider: createStaticCredentialProvider('key-a') });

    await resolveMedia(res, [message], accountA);
    await resolveMedia(res, [message], accountA);
    expect(upload).toHaveBeenCalledTimes(1);

    const accountB = requester({ uploadVideo: upload, credentialProvider: createStaticCredentialProvider('key-b') });
    const out = await resolveMedia(res, [message], accountB);

    expect(firstPart(out)).toEqual(msPart('prov-1'));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('reuses the cached upload across access-token rotation when the JWT subject is stable', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));
    const message = videoMessage(buildKimiFileUrl(FILE_ID));
    const base = {
      client_id: 'client-1',
      device_id: 'device-1',
      scope: 'kimi-code',
      iss: 'kimi-auth',
      type: 'access',
    };
    const tokenA = fakeJwt({ ...base, sub: 'user-1', token_id: 'tok-1', iat: 100, exp: 200 });
    const tokenB = fakeJwt({ ...base, sub: 'user-1', token_id: 'tok-2', iat: 300, exp: 400 });
    const tokenC = fakeJwt({ ...base, sub: 'user-2', token_id: 'tok-3', iat: 500, exp: 600 });

    await resolveMedia(res, [message], requester({ uploadVideo: upload, credentialProvider: createStaticCredentialProvider(tokenA) }));
    await resolveMedia(res, [message], requester({ uploadVideo: upload, credentialProvider: createStaticCredentialProvider(tokenB) }));
    expect(upload).toHaveBeenCalledTimes(1);

    await resolveMedia(res, [message], requester({ uploadVideo: upload, credentialProvider: createStaticCredentialProvider(tokenC) }));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('re-uploads when the endpoint changes for the same account', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]));
    const message = videoMessage(buildKimiFileUrl(FILE_ID));
    const endpointA = requester({
      uploadVideo: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      baseUrl: 'https://a.example.test/v1',
    });

    await resolveMedia(res, [message], endpointA);
    await resolveMedia(res, [message], endpointA);
    expect(upload).toHaveBeenCalledTimes(1);

    const endpointB = requester({
      uploadVideo: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      baseUrl: 'https://b.example.test/v1',
    });
    const out = await resolveMedia(res, [message], endpointB);

    expect(firstPart(out)).toEqual(msPart('prov-1'));
    expect(upload).toHaveBeenCalledTimes(2);
  });
});

describe('AgentMediaResolverService canonical session bytes', () => {
  it.each([
    {
      kind: 'video',
      bytes: VIDEO_BYTES,
      fileName: `${FILE_ID}.mp4`,
      message: videoMessage(buildKimiFileUrl(FILE_ID)),
      expected: msPart('prov-1'),
      uploads: 1,
    },
    {
      kind: 'image',
      bytes: PNG_BYTES,
      fileName: `${FILE_ID}.png`,
      message: imageMessage(buildKimiFileUrl(FILE_ID)),
      expected: { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      uploads: 0,
    },
  ])(
    'reads canonical session bytes for a $kind after the transient upload is released',
    async ({ bytes, fileName, message, expected, uploads }) => {
      const mediaStore = stubMediaStore();
      mediaStore.read = async () => ({ data: bytes, name: fileName });
      const res = resolver(new Map(), undefined, mediaStore);
      const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));

      const out = await resolveMedia(res, [message], requester({ uploadVideo: upload }));

      expect(upload).toHaveBeenCalledTimes(uploads);
      expect(firstPart(out)).toEqual(expected);
    },
  );
});

describe('AgentMediaResolverService image strategy', () => {
  it('inlines a daemon-ref image as a canonical base64 data url, leaving other parts untouched', async () => {
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const tagPart: ContentPart = { type: 'text', text: IMAGE_TAG };
    const remotePart: ContentPart = {
      type: 'image_url',
      imageUrl: { url: 'https://example.com/pic.png' },
    };
    const message = imageMessage(buildKimiFileUrl(FILE_ID), tagPart, remotePart);

    const out = await resolveMedia(res, [message], requester({}));

    expect(out[0]!.content).toEqual([
      tagPart,
      remotePart,
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
    ]);
  });

  it('rethrows a cancelled image read instead of degrading to a tag', async () => {
    const controller = new AbortController();
    const files: IFileService = {
      _serviceBrand: undefined,
      save: async () => {
        throw new Error('unused');
      },
      delete: async () => {},
      get: async (fileId): Promise<GetResult> => ({
        meta: {
          id: fileId,
          name: 'pic.png',
          media_type: 'image/png',
          size: PNG_BYTES.length,
          created_at: new Date(0).toISOString(),
        },
        stream: () =>
          Readable.from(
            (async function* () {
              yield PNG_BYTES;
              controller.abort();
              throw new Error('socket closed');
            })(),
          ),
      }),
    };
    const res = new AgentMediaResolverService(
      files,
      blobStore(),
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobStore(), stubScopeContext),
    );

    await expect(
      resolveMedia(res, 
        [imageMessage(buildKimiFileUrl(FILE_ID))],
        requester({}),
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it.each([
    {
      name: 'the model cannot ingest images',
      files: new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]),
      fileId: FILE_ID,
      imageIn: false,
    },
    {
      name: 'the reference is stale',
      files: new Map<string, { name: string; bytes: Buffer }>(),
      fileId: 'missing',
      imageIn: true,
    },
    {
      name: 'the bytes sniff as a non-image media type',
      files: new Map([[FILE_ID, { name: 'pic.png', bytes: MP4_MAGIC_BYTES }]]),
      fileId: FILE_ID,
      imageIn: true,
    },
    {
      name: 'the bytes sniff as an unaccepted image mime',
      files: new Map([[FILE_ID, { name: 'scan.tiff', bytes: TIFF_BYTES }]]),
      fileId: FILE_ID,
      imageIn: true,
    },
  ])('degrades when $name', async ({ files, fileId, imageIn }) => {
    const canonical =
      fileId === FILE_ID ? await plantCanonical(FILE_ID, '.png', PNG_BYTES) : undefined;
    const message = imageMessage(buildKimiFileUrl(fileId));

    const out = await resolveMedia(resolver(files, sessionDir), [message], requester({ imageIn }));

    expect(out[0]!.content).toEqual([
      {
        type: 'text',
        text:
          canonical === undefined
            ? IMAGE_UNAVAILABLE_TEXT
            : imageIn
              ? `<image path="${canonical}"></image>`
              : `${IMAGE_CAPABILITY_HINT}\n<image path="${canonical}"></image>`,
      },
    ]);
  });

  it('delivers a format inline only when the current model provider accepts it', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.bmp', bytes: BMP_BYTES }]]);
    const canonical = await plantCanonical(FILE_ID, '.bmp', BMP_BYTES);
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const kimi = await resolveMedia(resolver(files, sessionDir), [message], requester({}));
    const other = await resolveMedia(resolver(files, sessionDir), 
      [message],
      requester({ providerType: 'anthropic', protocol: 'anthropic' }),
    );

    expect(kimi[0]!.content).toEqual([
      { type: 'text', text: `<image path="${canonical}">` },
      {
        type: 'image_url',
        imageUrl: { url: `data:image/bmp;base64,${BMP_BYTES.toString('base64')}` },
      },
      { type: 'text', text: '</image>' },
    ]);
    expect(firstPart(other)).toEqual({ type: 'text', text: `<image path="${canonical}"></image>` });
  });

  it('never serves a memoized image to a provider that rejects its format', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.bmp', bytes: BMP_BYTES }]]);
    const canonical = await plantCanonical(FILE_ID, '.bmp', BMP_BYTES);
    const res = resolver(files, sessionDir);
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const inline = {
      type: 'image_url',
      imageUrl: { url: `data:image/bmp;base64,${BMP_BYTES.toString('base64')}` },
    };

    expect((await resolveMedia(res, [message], requester({})))[0]!.content).toEqual([
      { type: 'text', text: `<image path="${canonical}">` },
      inline,
      { type: 'text', text: '</image>' },
    ]);
    const other = requester({ providerType: 'anthropic', protocol: 'anthropic' });
    expect(firstPart(await resolveMedia(res, [message], other))).toEqual({
      type: 'text',
      text: `<image path="${canonical}"></image>`,
    });
    expect((await resolveMedia(res, [message], requester({})))[0]!.content).toEqual([
      { type: 'text', text: `<image path="${canonical}">` },
      inline,
      { type: 'text', text: '</image>' },
    ]);
  });

  it.each([
    {
      name: 'the model cannot ingest images and there is no canonical copy',
      files: new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]),
      url: buildKimiFileUrl(FILE_ID),
      imageIn: false,
      expected: IMAGE_CAPABILITY_HINT,
    },
    {
      name: 'a bare stale reference has no canonical copy',
      files: new Map<string, { name: string; bytes: Buffer }>(),
      url: buildKimiFileUrl('missing'),
      imageIn: true,
      expected: IMAGE_UNAVAILABLE_TEXT,
    },
  ])('emits the fallback text part when $name', async ({ files, url, imageIn, expected }) => {
    const out = await resolveMedia(resolver(files), [imageMessage(url)], requester({ imageIn }));

    expect(out[0]!.content).toEqual([{ type: 'text', text: expected }]);
  });

  it('memoizes an inlined image across resolves without re-reading the bytes', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]);
    const counting = countingFileService(files);
    const res = new AgentMediaResolverService(
      counting.service,
      blobStore(),
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobStore(), stubScopeContext),
    );
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const expected = { type: 'image_url', imageUrl: { url: PNG_DATA_URL } };

    const first = await resolveMedia(res, [message], requester({}));
    files.delete(FILE_ID);
    const second = await resolveMedia(res, 
      [message],
      requester({ providerType: 'other', protocol: 'anthropic' }),
    );

    expect(firstPart(first)).toEqual(expected);
    expect(firstPart(second)).toEqual(expected);
    expect(counting.gets).toBe(1);
  });

  it('re-reads an oversized image instead of memoizing its base64', async () => {
    const bigBytes = Buffer.concat([PNG_BYTES, Buffer.alloc(8 * 1024 * 1024)]);
    const files = new Map([[FILE_ID, { name: 'pic.png', bytes: bigBytes }]]);
    const counting = countingFileService(files);
    const res = new AgentMediaResolverService(
      counting.service,
      blobStore(),
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobStore(), stubScopeContext),
    );
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const first = await resolveMedia(res, [message], requester({}));
    const second = await resolveMedia(res, [message], requester({}));

    expect(firstPart(first)).toEqual(firstPart(second));
    expect(counting.gets).toBe(2);
  });

  it('evicts the least-recently-hit memo entry once the total byte budget is exceeded', async () => {
    const bigPng = (): Buffer =>
      Buffer.concat([PNG_BYTES, Buffer.alloc(8 * 1024 * 1024 - PNG_BYTES.length)]);
    const ids = Array.from({ length: 9 }, (_, i) => `file_${i}`);
    const files = new Map(ids.map((id) => [id, { name: 'pic.png', bytes: bigPng() }]));
    const counting = countingFileService(files);
    const res = new AgentMediaResolverService(
      counting.service,
      blobStore(),
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobStore(), stubScopeContext),
    );
    const req = requester({});

    for (const id of ids.slice(0, 8)) {
      await resolveMedia(res, [imageMessage(buildKimiFileUrl(id))], req);
    }
    await resolveMedia(res, [imageMessage(buildKimiFileUrl('file_0'))], req);
    await resolveMedia(res, [imageMessage(buildKimiFileUrl('file_8'))], req);
    expect(counting.gets).toBe(9);

    await resolveMedia(res, [imageMessage(buildKimiFileUrl('file_0'))], req);
    expect(counting.gets).toBe(9);
    await resolveMedia(res, [imageMessage(buildKimiFileUrl('file_1'))], req);
    expect(counting.gets).toBe(10);
  });

  it.each([
    {
      name: 'the model cannot ingest images',
      present: true,
      imageIn: false,
      reads: 1,
    },
    {
      name: 'the bytes are initially unreadable',
      present: false,
      imageIn: true,
      reads: 2,
    },
  ])(
    'does not memoize a degrade when $name, resolving inline once it can',
    async ({ present, imageIn, reads }) => {
      const files = new Map<string, { name: string; bytes: Buffer }>();
      if (present) files.set(FILE_ID, { name: 'pic.png', bytes: PNG_BYTES });
      const counting = countingFileService(files);
      const canonical = await plantCanonical(FILE_ID, '.png', PNG_BYTES);
      const res = new AgentMediaResolverService(
        counting.service,
        blobStore(),
        telemetry,
        new AgentStateService(),
        stubMediaStore(sessionDir),
        stubDispatcher,
        stubScopeContext,
        localEnvironment,
        new AgentBlobServiceImpl(blobStore(), stubScopeContext),
      );
      const message = imageMessage(buildKimiFileUrl(FILE_ID));

      const degraded = await resolveMedia(res, [message], requester({ imageIn }));
      if (!present) files.set(FILE_ID, { name: 'pic.png', bytes: PNG_BYTES });
      const out = await resolveMedia(res, [message], requester({}));

      expect(firstPart(degraded)).toEqual({
        type: 'text',
        text: imageIn
          ? `<image path="${canonical}"></image>`
          : `${IMAGE_CAPABILITY_HINT}\n<image path="${canonical}"></image>`,
      });
      expect(out[0]!.content).toEqual([
        { type: 'text', text: `<image path="${canonical}">` },
        { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
        { type: 'text', text: '</image>' },
      ]);
      expect(counting.gets).toBe(reads);
    },
  );
});

describe('AgentMediaResolverService image upload', () => {
  it('uploads an MCP screenshot once and sends its ms reference in both Kimi requests', async () => {
    const storage = new InMemoryStorageService();
    const mediaStore = new SessionMediaStoreService(
      makeSessionContext({ sessionId: 's1', workspaceId: 'w1', sessionDir, sessionScope: 's1', cwd: sessionDir }),
      storage,
      new JsonAtomicDocumentStore(storage),
    );
    const screenshot = await new Jimp({ width: 1600, height: 900, color: 0x3366ccff }).getBuffer('image/png');
    const toolName = 'mcp__example__screenshot';
    const result = await mcpResultToExecutableOutput({
      isError: false,
      content: [{ type: 'image', mimeType: 'image/png', data: screenshot.toString('base64') }],
    }, toolName, { attachmentStore: mediaStore, providerType: 'kimi' });
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Take a screenshot.' }] },
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: toolName, arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: renderToolResultForModel(result) },
    ];
    const urls: string[] = [];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const httpRequest = new Request(input, init);
      const path = new URL(httpRequest.url).pathname;
      expect(httpRequest.method).toBe('POST');
      urls.push(path);
      if (path === '/v1/files') {
        const form = await httpRequest.formData();
        const image = form.get('file');
        expect(form.get('purpose')).toBe('image');
        expect(image).toBeInstanceOf(File);
        if (!(image instanceof File)) throw new Error('Expected a multipart image file');
        expect(image.type).toBe('image/png');
        expect(Buffer.from(await image.arrayBuffer())).toEqual(screenshot);
        return Response.json({ id: 'uploaded-screenshot' });
      }
      expect(path).toBe('/v1/chat/completions');
      bodies.push(await httpRequest.text());
      return Response.json({
        id: 'completion_1',
        model: 'stub',
        object: 'chat.completion',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
      });
    };
    const { model } = requester({
      providerType: 'kimi',
      baseUrl: 'https://example.test/v1',
      credentialProvider: createStaticCredentialProvider('YOUR_API_KEY'),
    });
    const routed = new ProviderCatalogService()
      .createRequester(model, { protocol: { stream: false } })
      .with({ endpoint: { fetch: mockFetch } });
    const policy = createPolicyRegistry();
    registerAgentMediaTools(policy);
    registerAgentMediaPolicy(policy, resolver(new Map(), sessionDir, mediaStore));
    for (const history of [
      messages,
      [...messages, { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] }] satisfies Message[],
    ]) {
      const events = streamLlmRequest(
        routed.request({
          profile: { systemPrompt: '' },
          content: { messages: history },
          policy: policy.asPolicy(),
        }),
        { signal: new AbortController().signal },
      );
      const eventTypes: string[] = [];
      for await (const event of events) eventTypes.push(event.type);
      expect(eventTypes).toContain('llm.ended');
    }
    expect(urls).toEqual(['/v1/files', '/v1/chat/completions', '/v1/chat/completions']);
    for (const body of bodies) {
      const { messages: wireMessages } = JSON.parse(body) as { messages: unknown[] };
      expect(wireMessages).toContainEqual(expect.objectContaining({
        role: 'tool',
        tool_call_id: 'call_1',
        content: expect.arrayContaining([{
          type: 'image_url',
          image_url: { url: 'ms://uploaded-screenshot', id: 'uploaded-screenshot' },
        }]),
      }));
      expect(body).not.toContain('data:image/');
      expect(body).not.toContain(screenshot.toString('base64'));
    }
  });

  it('replaces rejected image uploads with local inline media and strips once when a repeated 400 persists', async () => {
    const badImageIds = ['status-error', 'extract-error'];
    const files = new Map(['ready', ...badImageIds].map((id) => [id, { name: `${id}.png`, bytes: PNG_BYTES }]));
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const service = newResolver();
    const messages = [
      ...['ready', ...badImageIds, 'status-error'].map((id) => imageMessage(buildKimiFileUrl(id))),
      imageMessage('ms://no-local-origin'),
    ];
    const uploads: string[] = [];
    const checks: string[] = [];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const id = multipartFilename(await request.text()).replace(/\.png$/, '');
        uploads.push(id);
        return Response.json({ id, status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        checks.push(id);
        if (id === 'status-error') return Response.json({ id, status: 'error' });
        if (id === 'extract-error') return Response.json({ id, status: 'ready', extract_status: 'error' });
        return Response.json({ id, status: 'ready' });
      }
      expect(pathname).toBe('/v1/chat/completions');
      bodies.push(await request.text());
      if (bodies.length >= 2 && bodies.length <= 4) {
        return Response.json(
          { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      return mockCompletion();
    };

    const first = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(first.type).toBe('done');
    expect(checks).toEqual([]);
    expect(uploads).toEqual(['ready', ...badImageIds]);
    for (const id of ['ready', ...badImageIds]) expect(bodies[0]).toContain(`ms://${id}`);

    const retried = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(service));
    expect(retried.type).toBe('done');
    expect(bodies).toHaveLength(5);
    expect(checks.toSorted()).toEqual(['extract-error', 'ready', 'ready', 'status-error']);
    expect(bodies[2]).toContain('ms://ready');
    expect(bodies[2]).toContain('ms://no-local-origin');
    expect(bodies[2]!.split(PNG_DATA_URL)).toHaveLength(4);
    for (const id of badImageIds) expect(bodies[2]).not.toContain(`ms://${id}`);
    expect(bodies[3]).toContain('ms://no-local-origin');
    expect(bodies[3]!.split(PNG_DATA_URL)).toHaveLength(5);
    expect(bodies[4]).not.toContain('ms://');
    expect(bodies[4]).not.toContain('data:image/');

    const recovered = await generateKimiMediaRequest(newResolver(), messages, mockFetch, 'YOUR_API_KEY', false, 10, 'other-model');
    expect(recovered.type).toBe('done');
    expect(bodies[5]).toContain('ms://no-local-origin');
    expect(bodies[5]).toContain('ms://ready');
    expect(bodies[5]!.split(PNG_DATA_URL)).toHaveLength(4);
    for (const id of badImageIds) expect(bodies[5]).not.toContain(`ms://${id}`);
    expect(uploads).toEqual(['ready', ...badImageIds]);
    expect(checks).toHaveLength(4);

    await generateKimiMediaRequest(service, messages, mockFetch, 'ANOTHER_API_KEY');
    expect(uploads).toEqual(['ready', ...badImageIds, 'ready', ...badImageIds]);
  });

  it('preserves the original error and upload cache when file checks are inconclusive', async () => {
    const ids = ['pending', 'unauthorized', 'connection-failed'];
    const files = new Map(ids.map((id) => [id, { name: `${id}.png`, bytes: PNG_BYTES }]));
    const service = resolver(files);
    const messages = ids.map((id) => imageMessage(buildKimiFileUrl(id)));
    const checks: string[] = [];
    const uploads: string[] = [];
    const bodies: string[] = [];
    const explicitImageError = 'Invalid request: failed to validate image_url content: blob ID example does not exist';
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const id = multipartFilename(await request.text()).replace(/\.png$/, '');
        uploads.push(id);
        return Response.json({ id });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        checks.push(id);
        if (id === 'unauthorized') return Response.json({ status: 'error' }, { status: 401 });
        if (id === 'connection-failed') throw new TypeError('Network error');
        return Response.json({ id, extract_status: 'pending' });
      }
      bodies.push(await request.text());
      if (bodies.length <= 5) {
        const message = bodies.length === 1 ? 'Unsupported sampling option' : explicitImageError;
        return Response.json({ error: { message, type: 'invalid_request_error' } }, { status: 400 });
      }
      return mockCompletion();
    };

    const unrelated = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(unrelated).toMatchObject({ type: 'failed', error: { message: 'Unsupported sampling option' } });
    expect(checks).toHaveLength(0);
    const inconclusive = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(inconclusive).toMatchObject({ type: 'failed', error: { message: explicitImageError } });
    expect(checks.toSorted()).toEqual(['connection-failed', 'pending', 'pending', 'unauthorized']);
    const retried = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', true);
    expect(retried.type).toBe('done');
    expect(uploads).toEqual(ids);
    expect(checks.toSorted()).toEqual(['connection-failed', 'pending', 'pending', 'unauthorized']);
    expect(bodies).toHaveLength(6);
    expect(bodies[2]).toContain('ms://pending');
    expect(bodies[2]).not.toContain('ms://unauthorized');
    expect(bodies[2]).not.toContain('ms://connection-failed');
    expect(bodies[2]!.split(PNG_DATA_URL)).toHaveLength(3);
    expect(bodies[3]).not.toContain('ms://');
    expect(bodies[3]!.split(PNG_DATA_URL)).toHaveLength(4);
    expect(bodies[4]).not.toContain('ms://');
    expect(bodies[4]).not.toContain('data:image/');
    expect(bodies[5]).toBe(bodies[0]);
  });

  it('does not upload an image again after its upload response reports a definitive failure', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const service = newResolver();
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      calls.push(`${request.method} ${pathname}`);
      if (pathname === '/v1/files') {
        return Response.json({ id: 'failed-image', status: 'error', extract_status: 'pending' });
      }
      expect(await request.text()).toContain(PNG_DATA_URL);
      return mockCompletion();
    };
    const messages = [imageMessage(buildKimiFileUrl(FILE_ID))];
    await generateKimiMediaRequest(service, messages, mockFetch);
    await generateKimiMediaRequest(service, messages, mockFetch);
    await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(calls).toEqual([
      'POST /v1/files',
      'POST /v1/chat/completions',
      'POST /v1/chat/completions',
      'POST /v1/chat/completions',
    ]);
  });

  it('recovers a failed uploaded video reference through the same mechanism', async () => {
    const files = new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const service = newResolver();
    const messages = [videoMessage(buildKimiFileUrl(FILE_ID))];
    const uploads: string[] = [];
    const checks: string[] = [];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        uploads.push(multipartFilename(await request.text()));
        return Response.json({ id: 'video-1', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        checks.push(id);
        return Response.json({ id, status: 'error' });
      }
      expect(pathname).toBe('/v1/chat/completions');
      bodies.push(await request.text());
      if (bodies.length === 1) {
        return Response.json(
          { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      return mockCompletion();
    };

    const recovered = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(recovered.type).toBe('done');
    expect(uploads).toEqual(['clip.mp4']);
    expect(checks).toEqual(['video-1']);
    expect(bodies[0]).toContain('ms://video-1');
    expect(bodies[1]).not.toContain('ms://video-1');
    expect(bodies[1]).toContain(VIDEO_UNAVAILABLE_TEXT);

    const persisted = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(persisted.type).toBe('done');
    expect(uploads).toEqual(['clip.mp4']);
    expect(checks).toEqual(['video-1']);
    expect(bodies[2]).not.toContain('ms://video-1');
    expect(bodies[2]).toContain(VIDEO_UNAVAILABLE_TEXT);
  });

  it('recovers uploaded image and video references when the file status check returns 404', async () => {
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: VIDEO_BYTES }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const service = newResolver();
    const messages = [
      imageMessage(buildKimiFileUrl('img')),
      videoMessage(buildKimiFileUrl('vid')),
    ];
    const uploads: string[] = [];
    const checks: string[] = [];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        uploads.push(name);
        return Response.json({ id: name === 'pic.png' ? 'missing-image' : 'missing-video', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        checks.push(id);
        return Response.json(
          { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } },
          { status: 404 },
        );
      }
      expect(pathname).toBe('/v1/chat/completions');
      bodies.push(await request.text());
      if (bodies.length === 1) {
        return Response.json(
          { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      return mockCompletion();
    };

    const recovered = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(recovered.type).toBe('done');
    expect(uploads).toEqual(['pic.png', 'clip.mp4']);
    expect(checks.toSorted()).toEqual(['missing-image', 'missing-video']);
    expect(bodies[0]).toContain('ms://missing-image');
    expect(bodies[0]).toContain('ms://missing-video');
    expect(bodies[1]).not.toContain('ms://missing-image');
    expect(bodies[1]).not.toContain('ms://missing-video');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[1]).toContain(VIDEO_UNAVAILABLE_TEXT);

    const persisted = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(persisted.type).toBe('done');
    expect(uploads).toEqual(['pic.png', 'clip.mp4']);
    expect(checks.toSorted()).toEqual(['missing-image', 'missing-video']);
    expect(bodies[2]).not.toContain('ms://missing-image');
    expect(bodies[2]).not.toContain('ms://missing-video');
    expect(bodies[2]).toContain(PNG_DATA_URL);
    expect(bodies[2]).toContain(VIDEO_UNAVAILABLE_TEXT);
  });

  it('falls back to local media and persists it when a generic 400 rejects ms:// references despite 200 probes', async () => {
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: MP4_MAGIC_BYTES }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [
      imageMessage(buildKimiFileUrl('img')),
      videoMessage(buildKimiFileUrl('vid')),
    ];
    const checks: string[] = [];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'pic.png' ? 'stale-image' : 'stale-video', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        checks.push(pathname.slice('/v1/files/'.length));
        return Response.json({ id: 'stale', status: 'ready' });
      }
      const body = await request.text();
      const sentMessages = JSON.stringify((JSON.parse(body) as { messages: unknown }).messages);
      if (sentMessages.includes('ms://') && !sentMessages.includes('omitted')) {
        return Response.json(
          { error: { message: 'unsupported video url', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      bodies.push(body);
      return mockCompletion();
    };

    const recoveredService = newResolver();
    const commitSpy = vi.spyOn(recoveredService, 'commitInlineOnlyUploads');
    const recovered = await generateKimiMediaRequest(recoveredService, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(recoveredService));
    expect(recovered.type).toBe('done');
    expect(commitSpy).toHaveBeenCalledTimes(1);
    await commitSpy.mock.results[0]!.value;
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain('ms://');
    expect(bodies[0]).toContain(PNG_DATA_URL);
    expect(bodies[0]).toContain(VIDEO_UNAVAILABLE_TEXT);
    expect(checks.toSorted()).toEqual(['stale-image', 'stale-video']);

    const persisted = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(persisted.type).toBe('done');
    expect(bodies).toHaveLength(2);
    expect(checks).toHaveLength(2);
    expect(bodies[1]).not.toContain('ms://');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[1]).toContain(VIDEO_UNAVAILABLE_TEXT);
  });

  it('scopes generic-400 inline-only markers to the rejecting model while keeping dead-upload markers shared', async () => {
    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [imageMessage(buildKimiFileUrl('img'))];
    const bodies: string[] = [];
    let rejectMs = true;
    let fileGone = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'img-1', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) {
        if (fileGone) {
          return Response.json({ error: { message: "File 'img-1' was not found.", type: 'resource_not_found_error' } }, { status: 404 });
        }
        return Response.json({ id: 'img-1', status: 'ready' });
      }
      const body = await request.text();
      if (rejectMs && body.includes('ms://img-1')) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      bodies.push(body);
      return mockCompletion();
    };

    const serviceA = newResolver();
    const commitSpy = vi.spyOn(serviceA, 'commitInlineOnlyUploads');
    const recovered = await generateKimiMediaRequest(serviceA, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'model-a', createRequestObserver(serviceA));
    expect(recovered.type).toBe('done');
    await commitSpy.mock.results[0]!.value;
    expect(bodies[0]).toContain(PNG_DATA_URL);

    rejectMs = false;
    const modelB = await generateKimiMediaRequest(newResolver(), messages, mockFetch, 'YOUR_API_KEY', false, 10, 'model-b');
    expect(modelB.type).toBe('done');
    expect(bodies[1]).toContain('ms://img-1');

    rejectMs = true;
    fileGone = true;
    const deadService = newResolver();
    const deadCommit = vi.spyOn(deadService, 'commitInlineOnlyUploads');
    const dead = await generateKimiMediaRequest(deadService, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'model-c', createRequestObserver(deadService));
    expect(dead.type).toBe('done');
    await deadCommit.mock.results[0]!.value;
    rejectMs = false;
    const afterDead = await generateKimiMediaRequest(newResolver(), messages, mockFetch, 'YOUR_API_KEY', false, 10, 'model-d');
    expect(afterDead.type).toBe('done');
    expect(bodies.at(-1)).toContain(PNG_DATA_URL);
    expect(bodies.at(-1)).not.toContain('ms://img-1');
  });

  it('keeps healthy upload siblings out of inline-only markers when another upload definitively failed', async () => {
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: MP4_MAGIC_BYTES }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [
      imageMessage(buildKimiFileUrl('img')),
      videoMessage(buildKimiFileUrl('vid')),
    ];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'pic.png' ? 'missing-image' : 'healthy-video', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        if (id === 'healthy-video') return Response.json({ id, status: 'ready' });
        return Response.json(
          { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } },
          { status: 404 },
        );
      }
      const body = await request.text();
      bodies.push(body);
      if (body.includes('ms://missing-image')) {
        return Response.json(
          { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      return mockCompletion();
    };

    const service = newResolver();
    const first = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(service));
    expect(first.type).toBe('done');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain('ms://missing-image');
    expect(bodies[1]).not.toContain('ms://missing-image');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[1]).toContain('ms://healthy-video');

    // A fresh request must inline only the definitively failed image and keep sending the healthy video as ms://.
    const followUp = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(followUp.type).toBe('done');
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).not.toContain('ms://missing-image');
    expect(bodies[2]).toContain(PNG_DATA_URL);
    expect(bodies[2]).toContain('ms://healthy-video');
  });

  it('recovers remaining healthy uploads inline when a mixed stale-upload retry is rejected again', async () => {
    const pngB = Buffer.concat([PNG_BYTES, Buffer.from([1, 2, 3])]);
    const pngBDataUrl = `data:image/png;base64,${pngB.toString('base64')}`;
    const files = new Map([
      ['img-a', { name: 'a.png', bytes: PNG_BYTES }],
      ['img-b', { name: 'b.png', bytes: pngB }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [
      imageMessage(buildKimiFileUrl('img-a')),
      imageMessage(buildKimiFileUrl('img-b')),
    ];
    const bodies: string[] = [];
    const probes: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'a.png' ? 'stale-a' : 'healthy-b', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        probes.push(id);
        if (id === 'healthy-b') return Response.json({ id, status: 'ready' });
        return Response.json(
          { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } },
          { status: 404 },
        );
      }
      const body = await request.text();
      bodies.push(body);
      if (body.includes('ms://')) {
        return Response.json(
          { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
          { status: 400 },
        );
      }
      return mockCompletion();
    };

    const service = newResolver();
    const persistSpy = vi.spyOn(service, 'persistRejectedMedia');
    const commitSpy = vi.spyOn(service, 'commitInlineOnlyUploads');
    const recovered = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(service));
    expect(recovered.type).toBe('done');
    expect(commitSpy).toHaveBeenCalledTimes(1);
    await commitSpy.mock.results[0]!.value;
    expect(persistSpy).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toContain('ms://stale-a');
    expect(bodies[0]).toContain('ms://healthy-b');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[1]).toContain('ms://healthy-b');
    expect(bodies[2]).toContain(PNG_DATA_URL);
    expect(bodies[2]).toContain(pngBDataUrl);
    expect(bodies[2]).not.toContain('ms://');
    expect(bodies[2]).not.toContain('omitted');
    expect(probes).toHaveLength(3);
    expect(probes.filter((id) => id === 'stale-a')).toHaveLength(1);
    expect(probes.filter((id) => id === 'healthy-b')).toHaveLength(2);
    expect(await blobs.list('media-rejected-cache')).toEqual([]);

    const followUp = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(followUp.type).toBe('done');
    expect(bodies).toHaveLength(4);
    expect(bodies[3]).toContain(PNG_DATA_URL);
    expect(bodies[3]).toContain(pngBDataUrl);
    expect(bodies[3]).not.toContain('ms://');
  });

  it('falls back to stripping without committing inline-only markers when mixed upload inline retries keep failing', async () => {
    const files = new Map([
      ['img-a', { name: 'a.png', bytes: PNG_BYTES }],
      ['img-b', { name: 'b.png', bytes: Buffer.concat([PNG_BYTES, Buffer.from([1])]) }],
    ]);
    const blobs = blobStore();
    const service = new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [
      imageMessage(buildKimiFileUrl('img-a')),
      imageMessage(buildKimiFileUrl('img-b')),
    ];
    const bodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'a.png' ? 'stale-a' : 'healthy-b', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        const id = pathname.slice('/v1/files/'.length);
        if (id === 'healthy-b') return Response.json({ id, status: 'ready' });
        return Response.json(
          { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } },
          { status: 404 },
        );
      }
      const body = await request.text();
      bodies.push(body);
      if (body.includes('[image omitted for provider compatibility')) return mockCompletion();
      return Response.json(
        { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
        { status: 400 },
      );
    };

    const persistSpy = vi.spyOn(service, 'persistRejectedMedia');
    const commitSpy = vi.spyOn(service, 'commitInlineOnlyUploads');
    const recovered = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(service));
    expect(recovered.type).toBe('done');
    expect(commitSpy).not.toHaveBeenCalled();
    expect(persistSpy).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(4);
    expect(bodies[0]).toContain('ms://stale-a');
    expect(bodies[0]).toContain('ms://healthy-b');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[1]).toContain('ms://healthy-b');
    expect(bodies[2]).not.toContain('ms://');
    expect(bodies[3]).toContain('[image omitted for provider compatibility');
  });

  it.each([
    { succeedingAttempt: 'none' },
    { succeedingAttempt: 'stripped' },
  ] as const)('does not persist inline-only upload markers when the generic-400 inline retry fails ($succeedingAttempt)', async ({ succeedingAttempt }) => {
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: MP4_MAGIC_BYTES }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [
      imageMessage(buildKimiFileUrl('img')),
      videoMessage(buildKimiFileUrl('vid')),
    ];
    const bodies: string[] = [];
    let fail = true;
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'pic.png' ? 'healthy-image' : 'healthy-video', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        return Response.json({ id: 'healthy', status: 'ready' });
      }
      const body = await request.text();
      bodies.push(body);
      if (!fail) return mockCompletion();
      if (succeedingAttempt === 'stripped' && body.includes('[image omitted for provider compatibility')) {
        return mockCompletion();
      }
      return Response.json(
        { error: { message: 'Invalid request Error', type: 'invalid_request_error' } },
        { status: 400 },
      );
    };

    const service = newResolver();
    const commitSpy = vi.spyOn(service, 'commitInlineOnlyUploads');
    const first = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', false, 1, 'stub', createRequestObserver(service));
    expect(first.type).toBe(succeedingAttempt === 'stripped' ? 'done' : 'failed');
    expect(commitSpy).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toContain('ms://healthy-image');
    expect(bodies[1]).not.toContain('ms://healthy-image');
    expect(bodies[1]).toContain(PNG_DATA_URL);

    fail = false;
    const followUp = await generateKimiMediaRequest(newResolver(), messages, mockFetch, 'YOUR_API_KEY', false, 10, 'other-model');
    expect(followUp.type).toBe('done');
    expect(bodies[3]).toContain('ms://healthy-image');
    expect(bodies[3]).toContain('ms://healthy-video');
  });

  it.each([
    { status: 401, message: 'Unauthorized' },
    { status: 403, message: 'Forbidden' },
    { status: 500, message: 'Internal Server Error' },
    { status: 400, message: 'max_tokens must be less than or equal to 8192' },
    { status: 400, message: "Invalid schema for function 'Bash': parameters are invalid" },
  ])('keeps healthy uploaded media cached after a $status $message failure', async ({ status, message }) => {
    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages = [imageMessage(buildKimiFileUrl('img'))];
    const bodies: string[] = [];
    let fail = true;
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'healthy-image', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) return Response.json({ id: 'healthy-image', status: 'ready' });
      const body = await request.text();
      bodies.push(body);
      if (fail) return Response.json({ error: { message, type: 'invalid_request_error' } }, { status });
      return mockCompletion();
    };

    const rejected = await generateKimiMediaRequest(newResolver(), messages, mockFetch, 'YOUR_API_KEY', false, 1);
    expect(rejected.type).toBe('failed');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('ms://healthy-image');

    fail = false;
    const healthy = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(healthy.type).toBe('done');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain('ms://healthy-image');
  });

  it('uploads an image once and serves later resolves from the cached reference', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const req = requester({ uploadImage: upload });
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const first = await resolveMedia(res, [message], req);
    const second = await resolveMedia(res, [message], req);

    expect(firstPart(first)).toEqual(msImagePart('img-1'));
    expect(firstPart(second)).toEqual(msImagePart('img-1'));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledWith(
      { data: PNG_BYTES, mimeType: 'image/png', filename: 'pic.png' },
      expect.anything(),
    );
  });

  it('reuses a persisted image upload across resolver instances without re-uploading', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]);
    const blobs = blobStore();
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const upload1 = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext)),
      [message],
      requester({ uploadImage: upload1 }),
    );

    const upload2 = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-2'));
    const out = await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext)),
      [message],
      requester({ uploadImage: upload2 }),
    );

    expect(firstPart(out)).toEqual(msImagePart('img-1'));
    expect(upload1).toHaveBeenCalledTimes(1);
    expect(upload2).not.toHaveBeenCalled();
  });

  it('falls back to the inline base64 part when the upload fails for a non-auth reason', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => {
      throw new Error('files endpoint unavailable');
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const out = await resolveMedia(res, 
      [imageMessage(buildKimiFileUrl(FILE_ID))],
      requester({ uploadImage: upload }),
    );

    expect(firstPart(out)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('rethrows an auth failure so it can drive credential refresh', async () => {
    const upload = vi.fn(async () => {
      throw Object.assign(new Error('unauthorized'), { statusCode: 401 });
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    await expect(
      resolveMedia(res, [imageMessage(buildKimiFileUrl(FILE_ID))], requester({ uploadImage: upload })),
    ).rejects.toThrow('unauthorized');
  });

  it('rethrows an auth failure exposed through the SDK status field', async () => {
    const upload = vi.fn(async () => {
      throw Object.assign(new Error('unauthorized'), { status: 401 });
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    await expect(
      resolveMedia(res, [imageMessage(buildKimiFileUrl(FILE_ID))], requester({ uploadImage: upload })),
    ).rejects.toThrow('unauthorized');
  });

  it('keeps the inline base64 part when the requester has no image uploader', async () => {
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const out = await resolveMedia(res, 
      [imageMessage(buildKimiFileUrl(FILE_ID))],
      requester({ uploadImage: undefined }),
    );

    expect(firstPart(out)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });

  it('re-uploads when the resolved account changes, reusing the upload while it stays the same', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const accountA = requester({ uploadImage: upload, credentialProvider: createStaticCredentialProvider('key-a') });

    await resolveMedia(res, [message], accountA);
    await resolveMedia(res, [message], accountA);
    expect(upload).toHaveBeenCalledTimes(1);

    const accountB = requester({ uploadImage: upload, credentialProvider: createStaticCredentialProvider('key-b') });
    const out = await resolveMedia(res, [message], accountB);

    expect(firstPart(out)).toEqual(msImagePart('img-1'));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('re-uploads when the endpoint changes for the same account', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const endpointA = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      baseUrl: 'https://a.example.test/v1',
    });

    await resolveMedia(res, [message], endpointA);
    await resolveMedia(res, [message], endpointA);
    expect(upload).toHaveBeenCalledTimes(1);

    const endpointB = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      baseUrl: 'https://b.example.test/v1',
    });
    const out = await resolveMedia(res, [message], endpointB);

    expect(firstPart(out)).toEqual(msImagePart('img-1'));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('re-uploads when the protocol changes the effective files endpoint', async () => {
    const ids = ['openai-image', 'anthropic-image'];
    let nextId = 0;
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart(ids[nextId++]!));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const openai = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      protocol: 'openai',
      baseUrl: 'https://api.example.test',
    });
    const anthropic = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('key-a'),
      protocol: 'anthropic',
      baseUrl: 'https://api.example.test',
    });

    await resolveMedia(res, [message], openai);
    const out = await resolveMedia(res, [message], anthropic);

    expect(firstPart(out)).toEqual(msImagePart('anthropic-image'));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('re-uploads when the effective authorization changes', async () => {
    const ids = ['account-a-image', 'account-b-image'];
    let nextId = 0;
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart(ids[nextId++]!));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildKimiFileUrl(FILE_ID));
    const accountA = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('catalog-key'),
      baseUrl: 'https://api.example.test/v1',
      headers: { Authorization: 'Bearer account-a' },
    });
    const accountB = requester({
      uploadImage: upload,
      credentialProvider: createStaticCredentialProvider('catalog-key'),
      baseUrl: 'https://api.example.test/v1',
      headers: { Authorization: 'Bearer account-b' },
    });

    await resolveMedia(res, [message], accountA);
    const out = await resolveMedia(res, [message], accountB);

    expect(firstPart(out)).toEqual(msImagePart('account-b-image'));
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('scopes upload caching by case-insensitive endpoint and credential authorization headers', async () => {
    const ids = ['lower-a', 'lower-b', 'cred-a', 'cred-b'];
    let nextId = 0;
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart(ids[nextId++]!));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const lowerA = await resolveMedia(res, [message], requester({ uploadImage: upload, headers: { authorization: 'Bearer lower-a' } }));
    expect(firstPart(lowerA)).toEqual(msImagePart('lower-a'));
    const lowerB = await resolveMedia(res, [message], requester({ uploadImage: upload, headers: { authorization: 'Bearer lower-b' } }));
    expect(firstPart(lowerB)).toEqual(msImagePart('lower-b'));

    const credA = requester({
      uploadImage: upload,
      credentialProvider: { resolve: async () => ({ headers: { Authorization: 'Bearer cred-a' } }) },
    });
    const credB = requester({
      uploadImage: upload,
      credentialProvider: { resolve: async () => ({ headers: { authorization: 'Bearer cred-b' } }) },
    });
    const firstCred = await resolveMedia(res, [message], credA);
    expect(firstPart(firstCred)).toEqual(msImagePart('cred-a'));
    const secondCred = await resolveMedia(res, [message], credB);
    expect(firstPart(secondCred)).toEqual(msImagePart('cred-b'));
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it('stops probing the upload endpoint after the requester declares image upload unsupported', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => {
      throw new ImageUploadUnsupportedError('no image upload');
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const req = requester({ uploadImage: upload });
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const first = await resolveMedia(res, [message], req);
    const second = await resolveMedia(res, [message], req);

    expect(firstPart(first)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(firstPart(second)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(upload).toHaveBeenCalledTimes(1);
  });
});

describe('AgentMediaResolverService session-canonical display path', () => {
  it.each([
    {
      name: 'synthesizes the capability hint and canonical path when it exists',
      canonical: true,
    },
    {
      name: 'emits only the capability hint when no canonical copy exists',
      canonical: false,
    },
  ])('$name', async ({ canonical: plant }) => {
    const canonical = plant ? await plantCanonical(FILE_ID, '.png', PNG_BYTES) : undefined;
    const message = imageMessage(buildKimiFileUrl(FILE_ID));

    const out = await resolveMedia(resolver(new Map(), sessionDir), [message], requester({ imageIn: false }));

    expect(out[0]!.content).toEqual([
      {
        type: 'text',
        text:
          canonical === undefined
            ? IMAGE_CAPABILITY_HINT
            : `${IMAGE_CAPABILITY_HINT}\n<image path="${canonical}"></image>`,
      },
    ]);
  });

  it('refreshes the capability hint when the canonical copy appears', async () => {
    const res = resolver(new Map(), sessionDir);
    const message = videoMessage(buildKimiFileUrl(FILE_ID));
    const req = requester({ videoIn: false });

    const first = await resolveMedia(res, [message], req);
    expect(firstPart(first)).toEqual({ type: 'text', text: VIDEO_CAPABILITY_HINT });

    const canonical = await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES);
    const second = await resolveMedia(res, [message], req);
    expect(firstPart(second)).toEqual({
      type: 'text',
      text: `${VIDEO_CAPABILITY_HINT}\n<video path="${canonical}"></video>`,
    });
  });

  it('keeps a legacy persisted tag as text and degrades the reference with a capability hint', async () => {
    const canonical = await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES);
    const message: Message = {
      role: 'user',
      content: [
        { type: 'text', text: VIDEO_TAG },
        { type: 'video_url', videoUrl: { url: buildKimiFileUrl(FILE_ID) } },
      ],
    };
    const out = await resolveMedia(resolver(new Map(), sessionDir), 
      [message],
      requester({ videoIn: false }),
    );
    expect(out[0]!.content).toEqual([
      { type: 'text', text: VIDEO_TAG },
      { type: 'text', text: `${VIDEO_CAPABILITY_HINT}\n<video path="${canonical}"></video>` },
    ]);
  });

  it('keeps a legacy persisted tag as text when the reference degrades to the capability hint', async () => {
    const res = resolver(new Map(), sessionDir);
    const req = requester({ videoIn: false });
    const bare: Message = {
      role: 'user',
      content: [
        { type: 'video_url', videoUrl: { url: buildKimiFileUrl(FILE_ID) } },
      ],
    };
    const first = await resolveMedia(res, [bare], req);
    expect(firstPart(first)).toEqual({ type: 'text', text: VIDEO_CAPABILITY_HINT });

    const withLegacyTag: Message = {
      role: 'user',
      content: [
        { type: 'text', text: VIDEO_TAG },
        { type: 'video_url', videoUrl: { url: buildKimiFileUrl(FILE_ID) } },
      ],
    };
    const second = await resolveMedia(res, [withLegacyTag], req);
    expect(second[0]!.content).toEqual([
      { type: 'text', text: VIDEO_TAG },
      { type: 'text', text: VIDEO_CAPABILITY_HINT },
    ]);
  });
});

describe('AgentMediaResolverService request media budget', () => {
  const EIGHT_MIB = 8 * 1024 * 1024;
  const SIX_MIB = 6 * 1024 * 1024;
  const ONE_MIB = 1024 * 1024;

  function bigPng(size: number): Buffer {
    return Buffer.concat([PNG_BYTES, Buffer.alloc(size - PNG_BYTES.length)]);
  }

  function imageFiles(entries: Array<[string, number]>): Map<string, { name: string; bytes: Buffer }> {
    return new Map(entries.map(([id, size]) => [id, { name: `${id}.png`, bytes: bigPng(size) }]));
  }

  function imageMessages(ids: readonly string[]): Message[] {
    return ids.map((id) => imageMessage(buildKimiFileUrl(id)));
  }

  function inlineImageMessages(ids: readonly string[]): Message[] {
    return ids.map((id) => imageMessage(`data:image/png;base64,${id}${'A'.repeat(EIGHT_MIB)}`));
  }

  function partTypes(messages: readonly Message[]): string[] {
    return messages.map((message) => message.content[0]!.type);
  }

  function warnings(events: readonly Event2[]): Event2[] {
    return events.filter((event) => event.type === 'warning');
  }

  it('omits the oldest inline media without daemon file references', async () => {
    const events: Event2[] = [];
    const res = resolver(new Map(), sessionDir, undefined, events);
    const messages = inlineImageMessages(['first', 'second', 'third']);

    const out = await resolveMedia(res, messages, requester({}));

    expect(partTypes(out)).toEqual(['text', 'text', 'image_url']);
    expect(out[2]!.content[0]).toBe(messages[2]!.content[0]);
    expect(warnings(events)).toEqual([
      expect.objectContaining({ type: 'warning', code: 'media-budget-exceeded' }),
    ]);
  });

  it('omits the oldest images in one batch when inline media exceed the budget', async () => {
    const files = imageFiles([
      ['f1', SIX_MIB],
      ['f2', SIX_MIB],
      ['f3', SIX_MIB],
    ]);
    const p1 = await plantCanonical('f1', '.png', files.get('f1')!.bytes);
    const p2 = await plantCanonical('f2', '.png', files.get('f2')!.bytes);
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);

    const out = await resolveMedia(res, imageMessages(['f1', 'f2', 'f3']), requester({}));

    expect(out[0]!.content).toEqual([{ type: 'text', text: `<image path="${p1}"></image>` }]);
    expect(out[1]!.content).toEqual([{ type: 'text', text: `<image path="${p2}"></image>` }]);
    expect(out[2]!.content[0]).toEqual({
      type: 'image_url',
      imageUrl: { url: `data:image/png;base64,${files.get('f3')!.bytes.toString('base64')}` },
    });
    expect(warnings(events)).toEqual([
      expect.objectContaining({ type: 'warning', code: 'media-budget-exceeded' }),
    ]);
  });

  it('omits every occurrence when the same image appears multiple times', async () => {
    const files = imageFiles([
      ['big', 12 * 1024 * 1024],
      ['small', SIX_MIB],
    ]);
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);

    const out = await resolveMedia(res, imageMessages(['big', 'big', 'small']), requester({}));

    expect(partTypes(out)).toEqual(['text', 'text', 'image_url']);
  });

  it('keeps the drop set stable while later requests stay under the high watermark', async () => {
    const files = imageFiles([
      ['f1', SIX_MIB],
      ['f2', SIX_MIB],
      ['f3', SIX_MIB],
      ['f4', ONE_MIB],
    ]);
    await plantCanonical('f1', '.png', files.get('f1')!.bytes);
    await plantCanonical('f2', '.png', files.get('f2')!.bytes);
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);
    const first3 = imageMessages(['f1', 'f2', 'f3']);

    const first = await resolveMedia(res, first3, requester({}));
    const second = await resolveMedia(res, 
      [...first3, ...imageMessages(['f4'])],
      requester({}),
    );

    expect(second.slice(0, 3)).toEqual(first);
    expect(second[3]!.content[0]).toEqual({
      type: 'image_url',
      imageUrl: { url: `data:image/png;base64,${files.get('f4')!.bytes.toString('base64')}` },
    });
    expect(warnings(events)).toHaveLength(1);
  });

  it('evicts the next batch only after the budget is exceeded again', async () => {
    const files = imageFiles([
      ['f1', SIX_MIB],
      ['f2', SIX_MIB],
      ['f3', SIX_MIB],
      ['f5', SIX_MIB],
      ['f6', SIX_MIB],
      ['f7', SIX_MIB],
    ]);
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);

    await resolveMedia(res, imageMessages(['f1', 'f2', 'f3']), requester({}));
    const messages = imageMessages(['f1', 'f2', 'f3', 'f5', 'f6', 'f7']);
    const out = await resolveMedia(res, messages, requester({}));

    expect(partTypes(out)).toEqual(['text', 'text', 'text', 'text', 'text', 'image_url']);
    expect(warnings(events)).toHaveLength(2);

    const again = await resolveMedia(res, messages, requester({}));
    expect(again).toEqual(out);
    expect(warnings(events)).toHaveLength(2);
  });

  it('does not count uploaded references toward the budget', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    const files = imageFiles([
      ['f1', SIX_MIB],
      ['f2', SIX_MIB],
      ['f3', SIX_MIB],
    ]);
    files.set('v1', { name: 'clip.mp4', bytes: VIDEO_BYTES });
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);
    const req = requester({ uploadVideo: upload });

    const out = await resolveMedia(res, 
      [videoMessage(buildKimiFileUrl('v1')), ...imageMessages(['f1', 'f2', 'f3'])],
      req,
    );

    expect(out[0]!.content[0]).toEqual(msPart('prov-1'));
    expect(partTypes(out)).toEqual(['video_url', 'text', 'text', 'image_url']);

    const again = await resolveMedia(res, [videoMessage(buildKimiFileUrl('v1'))], req);
    expect(again[0]!.content[0]).toEqual(msPart('prov-1'));
  });
});

describe('AgentMediaResolverService scoped registration', () => {
  let host: ReturnType<typeof createScopedTestHost>;

  beforeEach(() => {
    _clearScopedRegistryForTests();
    registerScopedService(
      LifecycleScope.Agent,
      IAgentMediaResolverService,
      AgentMediaResolverService,
      ScopeActivation.OnScopeCreated,
      'media',
    );
  });

  afterEach(() => {
    host.dispose();
  });

  function agentScope(files: Map<string, { name: string; bytes: Buffer }>) {
    host = createScopedTestHost([
      stubPair(IFileService, fileService(files)),
      stubPair(IBlobStore, blobStore()),
      stubPair(ITelemetryService, telemetry),
    ]);
    return host.child(LifecycleScope.Agent, 'main', [
      stubPair(IAgentStateService, new AgentStateService()),
      stubPair(ISessionMediaStore, stubMediaStore()),
      stubPair(IEventDispatcher, {
        _serviceBrand: undefined,
        dispatch: async () => {},
      } as unknown as IEventDispatcher),
      stubPair(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: '' })),
      stubPair(IAgentEnvironmentBindingService, localEnvironment),
      [IAgentBlobService, new SyncDescriptor(AgentBlobServiceImpl)],
    ]);
  }

  it('resolves the media resolver token to a working instance through the scope tree', async () => {
    const agent = agentScope(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const svc = agent.accessor.get(IAgentMediaResolverService);
    const out = await resolveMedia(svc, 
      [imageMessage(buildKimiFileUrl(FILE_ID))],
      requester({}),
    );

    expect(firstPart(out)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });
});

describe('AgentMediaResolverService media labels', () => {
  function namedImage(fileId: string, name: string): ContentPart {
    return { type: 'image_url', imageUrl: { url: buildKimiFileUrl(fileId), name } };
  }

  it.each([
    { environmentId: LOCAL_ENVIRONMENT_ID, includeUserPaths: true },
    { environmentId: 'ssh-host', includeUserPaths: false },
  ])('uses persisted file names in the $environmentId environment', async ({ environmentId, includeUserPaths }) => {
    const storage = new FileStorageService(sessionDir);
    const store = new SessionMediaStoreService(
      makeSessionContext({ sessionId: 's', workspaceId: 'w', sessionDir, sessionScope: 'session', cwd: sessionDir }),
      storage,
      new JsonAtomicDocumentStore(storage),
    );
    const url = await store.put({ bytes: PNG_BYTES, filename: 'pasted.png', mimeType: 'image/png' });
    const open = vi.spyOn(store, 'open');
    const fileId = url.slice('kimi-file://'.length);
    const service = resolver(
      new Map([[fileId, { name: 'pasted.png', bytes: PNG_BYTES }]]),
      sessionDir,
      store,
      [],
      environmentId,
    );
    const { requester: request } = requester({});
    const [message] = await service.resolve(
      [imageMessage(url, { type: 'image_url', imageUrl: { url, name: 'alias.png' } })],
      request.request({ content: { messages: [] } }),
    );
    const path = includeUserPaths ? ` path="${join(sessionDir, 'session', 'media', `${fileId}.png`)}"` : '';
    expect(message!.content).toEqual([
      { type: 'text', text: `<image name="alias.png"${path}>` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
      { type: 'text', text: `<image name="pasted.png"${path}>` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
    ]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  const degradedRetry = {
    types: ['text', 'text', 'image_url', 'text', 'text', 'image_url', 'text'],
    texts: (name: string, path: string) => [
      expect.stringContaining(`<image name="${name}"${path}></image>`),
      `<image name="second.png"${path}>`,
      '</image>',
      '<image name="inline.png">',
      '</image>',
    ],
  };
  const strippedRetry = {
    types: ['text', 'text', 'text'],
    texts: (name: string, path: string) => [
      expect.stringContaining(`<image name="${name}"${path}></image>`),
      expect.stringContaining(`<image name="second.png"${path}></image>`),
      expect.stringContaining('<image name="inline.png"></image>'),
    ],
  };

  it.each([
    { status: 413, environmentId: LOCAL_ENVIRONMENT_ID, includeUserPaths: true, expected: degradedRetry },
    { status: 400, environmentId: LOCAL_ENVIRONMENT_ID, includeUserPaths: true, expected: strippedRetry },
    { status: 400, environmentId: 'ssh-host', includeUserPaths: false, expected: strippedRetry },
  ])('keeps per-attachment labels on a $status retry in the $environmentId environment', async ({ status, environmentId, includeUserPaths, expected }) => {
    const localPath = await plantCanonical('f_img', '.png', PNG_BYTES);
    const service = resolver(
      new Map([['f_img', { name: 'saved.png', bytes: PNG_BYTES }]]),
      sessionDir,
      stubMediaStore(sessionDir),
      [],
      environmentId,
    );
    const { requester: base } = requester({ providerType: 'openai', baseUrl: 'https://example.test/v1' });
    const reject = Response.json({
      error: { message: status === 400 ? 'Unsupported image format' : 'Request Entity Too Large' },
    }, { status });
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(reject).mockImplementation(async () =>
      Response.json({
        id: 'completion', model: 'stub', object: 'chat.completion',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
      }),
    );
    const request = base.with({ protocol: { stream: false }, endpoint: { fetch: mockFetch } });
    const policy = createPolicyRegistry();
    registerAgentMediaTools(policy);
    registerAgentMediaPolicy(policy, service);
    const contents: (readonly ContentPart[])[] = [];
    const generate = (first: string) => request.generate({
      content: { messages: [{ role: 'user', content: [
        namedImage('f_img', first),
        namedImage('f_img', 'second.png'),
        { type: 'image_url', imageUrl: { url: PNG_DATA_URL, name: 'inline.png' } },
      ] }] },
      policy: policy.asPolicy(),
    }, {
      signal: new AbortController().signal,
      onAttempt: (attempt) => { contents.push(attempt.content.messages[0]!.content); },
    });
    expect((await generate('first.png')).type).toBe('done');
    expect(contents).toHaveLength(2);
    expect((await generate('renamed.png')).type).toBe('done');
    expect(contents).toHaveLength(3);
    const path = includeUserPaths ? ` path="${localPath}"` : '';
    for (const [index, name] of [[1, 'first.png'], [2, 'renamed.png']] as const) {
      const retry = contents[index]!;
      const texts = retry.flatMap((part) => part.type === 'text' ? [part.text] : []);
      expect(retry.map((part) => part.type)).toEqual(expected.types);
      expect(texts).toEqual(expected.texts(name, path));
      expect(texts.filter((text) => text.includes(' path='))).toHaveLength(includeUserPaths ? 2 : 0);
    }
  });

  it.each([
    { environmentId: LOCAL_ENVIRONMENT_ID, includeLocalPaths: true },
    { environmentId: 'ssh-host', includeLocalPaths: false },
  ])('renders an omitted tool-result image after structure projection in the $environmentId environment', async ({ environmentId, includeLocalPaths }) => {
    const toolPath = await plantCanonical('f_tool', '.png', PNG_BYTES);
    await plantCanonical('f_a', '.png', PNG_BYTES);
    await plantCanonical('f_b', '.png', PNG_BYTES);
    const service = resolver(
      new Map([
        ['f_tool', { name: 'tool.png', bytes: PNG_BYTES }],
        ['f_a', { name: 'a.png', bytes: PNG_BYTES }],
        ['f_b', { name: 'b.png', bytes: PNG_BYTES }],
      ]),
      sessionDir,
      stubMediaStore(sessionDir),
      [],
      environmentId,
    );
    const { requester: base } = requester({ providerType: 'openai', baseUrl: 'https://example.test/v1' });
    const mockFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { message: 'Request Entity Too Large' } }, { status: 413 }))
      .mockImplementation(async () =>
        Response.json({
          id: 'completion', model: 'stub', object: 'chat.completion',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Done.' } }],
        }),
      );
    const request = base.with({ protocol: { stream: false }, endpoint: { fetch: mockFetch } });
    const policy = createPolicyRegistry();
    registerAgentMediaTools(policy);
    policy.addResolver(createStructureResolver(new AgentLoopProjector(() => {})));
    registerAgentMediaPolicy(policy, service);
    const attempts: (readonly Message[])[] = [];
    const outcome = await request.generate({
      content: { messages: [
        { role: 'user', content: [{ type: 'text', text: 'read the screenshot' }] },
        {
          role: 'assistant',
          content: [],
          toolCalls: [{ type: 'function', id: 'call_1', name: 'ReadMediaFile', arguments: '{}' }],
        },
        { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: buildKimiFileUrl('f_tool') } }] },
        { role: 'user', content: [namedImage('f_a', 'a.png'), namedImage('f_b', 'b.png')] },
      ] },
      policy: policy.asPolicy(),
    }, {
      signal: new AbortController().signal,
      onAttempt: (attempt) => { attempts.push(attempt.content.messages); },
    });

    expect(outcome.type).toBe('done');
    expect(attempts).toHaveLength(2);
    const retriedTool = attempts[1]!.find((message) => message.role === 'tool')!;
    expect(retriedTool.content).toEqual([
      {
        type: 'text',
        text: includeLocalPaths
          ? `<image path="${toolPath}"></image>`
          : '[image omitted: dropped to fit the provider request size limit; re-read the file to view it]',
      },
    ]);
  });

  it('precedes each user image and video with a name and path label while leaving tool results untouched', async () => {
    const p1 = await plantCanonical('f1', '.png', PNG_BYTES);
    const p2 = await plantCanonical('f2', '.png', PNG_BYTES);
    const pTool = await plantCanonical('f_tool', '.png', PNG_BYTES);
    const files = new Map([
      ['f1', { name: 'a.png', bytes: PNG_BYTES }],
      ['f2', { name: 'b.png', bytes: PNG_BYTES }],
      ['f_tool', { name: 'tool.png', bytes: PNG_BYTES }],
    ]);
    const userMsg: Message = {
      role: 'user',
      content: [
        { type: 'text', text: 'compare these' },
        namedImage('f1', 'a.png'),
        namedImage('f2', 'b.png'),
      ],
    };
    const toolMsg: Message = {
      role: 'tool',
      toolCallId: 'call_1',
      content: [
        { type: 'text', text: `<image path="${pTool}"></image>` },
        { type: 'image_url', imageUrl: { url: buildKimiFileUrl('f_tool'), name: 'tool.png' } },
      ],
    };

    const out = await resolveMedia(resolver(files, sessionDir), [userMsg, toolMsg], requester({}));

    expect(out[0]!.content).toEqual([
      { type: 'text', text: 'compare these' },
      { type: 'text', text: `<image name="a.png" path="${p1}">` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
      { type: 'text', text: `<image name="b.png" path="${p2}">` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
    ]);
    expect(out[1]!.content).toEqual([
      { type: 'text', text: `<image path="${pTool}"></image>` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
    ]);
  });

  it('does not duplicate a legacy standalone path tag immediately preceding the media part', async () => {
    const canonical = await plantCanonical('f1', '.png', PNG_BYTES);
    const files = new Map([['f1', { name: 'a.png', bytes: PNG_BYTES }]]);
    const legacyTag: ContentPart = { type: 'text', text: `<image path="${canonical}"></image>` };
    const message: Message = {
      role: 'user',
      content: [legacyTag, namedImage('f1', 'a.png')],
    };

    const out = await resolveMedia(resolver(files, sessionDir), [message], requester({}));

    expect(out[0]!.content).toEqual([
      legacyTag,
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
    ]);
  });

  it('names the path tag when the model cannot accept the media or when canonical file is missing', async () => {
    const imagePath = await plantCanonical('f_img', '.png', PNG_BYTES);
    const videoPath = await plantCanonical('f_vid', '.mp4', VIDEO_BYTES);
    const message: Message = {
      role: 'user',
      content: [
        namedImage('f_img', 'shot.png'),
        { type: 'video_url', videoUrl: { url: buildKimiFileUrl('f_vid'), name: 'clip.mp4' } },
        namedImage('f_missing', 'gone.png'),
      ],
    };

    const out = await resolveMedia(
      resolver(new Map(), sessionDir),
      [message],
      requester({ imageIn: false, videoIn: false }),
    );

    expect(out[0]!.content).toEqual([
      {
        type: 'text',
        text: `${IMAGE_CAPABILITY_HINT}\n<image name="shot.png" path="${imagePath}"></image>`,
      },
      {
        type: 'text',
        text: `${VIDEO_CAPABILITY_HINT}\n<video name="clip.mp4" path="${videoPath}"></video>`,
      },
      {
        type: 'text',
        text: `${IMAGE_CAPABILITY_HINT}\n<image name="gone.png"></image>`,
      },
    ]);
  });

  it('keeps labels and names accurate across request media budget drops', async () => {
    const older = Buffer.concat([PNG_BYTES, Buffer.alloc(14 * 1024 * 1024)]);
    const newer = Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]);
    const oldPath = await plantCanonical('f_old', '.png', older);
    const newPath = await plantCanonical('f_new', '.png', newer);
    const files = new Map([
      ['f_old', { name: 'old.png', bytes: older }],
      ['f_new', { name: 'new.png', bytes: newer }],
    ]);

    const out = await resolveMedia(
      resolver(files, sessionDir),
      [{ role: 'user', content: [namedImage('f_old', 'old.png'), namedImage('f_new', 'new.png')] }],
      requester({}),
    );

    expect(out[0]!.content.slice(0, 2)).toEqual([
      { type: 'text', text: `<image name="old.png" path="${oldPath}"></image>` },
      { type: 'text', text: `<image name="new.png" path="${newPath}">` },
    ]);
    expect(out[0]!.content[2]!.type).toBe('image_url');
  });

  it('reports a budget omission rather than a missing file when a remote session hides saved paths', async () => {
    const older = Buffer.concat([PNG_BYTES, Buffer.alloc(14 * 1024 * 1024)]);
    const newer = Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]);
    await plantCanonical('f_old', '.png', older);
    await plantCanonical('f_new', '.png', newer);
    const files = new Map([
      ['f_old', { name: 'old.png', bytes: older }],
      ['f_new', { name: 'new.png', bytes: newer }],
    ]);

    const out = await resolveMedia(
      resolver(files, sessionDir, stubMediaStore(sessionDir), [], 'ssh-host'),
      [{ role: 'user', content: [namedImage('f_old', 'old.png'), namedImage('f_new', 'new.png')] }],
      requester({}),
    );

    expect(out[0]!.content.slice(0, 2)).toEqual([
      { type: 'text', text: '[image omitted: dropped to fit the request media budget]\n<image name="old.png"></image>' },
      { type: 'text', text: '<image name="new.png">' },
    ]);
    expect(out[0]!.content[2]!.type).toBe('image_url');
  });
});

describe('AgentMediaResolverService restored and rejected media', () => {
  async function plantBlob(blobs: IBlobStore, bytes: Buffer, mimeType: string): Promise<string> {
    const hash = createHash('sha256').update(bytes.toString('base64'), 'utf8').digest('hex');
    await blobs.put('blobs', hash, bytes);
    return `blobref:${mimeType};${hash}`;
  }

  function serviceWith(
    blobs: IBlobStore,
    files: Map<string, { name: string; bytes: Buffer }> = new Map(),
  ): AgentMediaResolverService {
    return new AgentMediaResolverService(
      fileService(files),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
  }

  it('hydrates a restored blobref image from the blob store instead of sending blobref:', async () => {
    const blobs = blobStore();
    const ref = await plantBlob(blobs, PNG_BYTES, 'image/png');
    const service = serviceWith(blobs);

    const inline = await resolveMedia(service, [imageMessage(ref)], requester({}));
    expect(firstPart(inline)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });

    const uploadImage = vi.fn(async (): Promise<ImageURLPart> => msImagePart('hydrated-1'));
    const uploaded = await resolveMedia(service, [imageMessage(ref)], requester({ uploadImage }));
    expect(firstPart(uploaded)).toEqual(msImagePart('hydrated-1'));
    expect(uploadImage).toHaveBeenCalledWith(
      { data: PNG_BYTES, mimeType: 'image/png', filename: 'blob.png' },
      expect.anything(),
    );
  });

  it('hydrates a restored blobref video when the protocol accepts inline video', async () => {
    const blobs = blobStore();
    const ref = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const out = await resolveMedia(
      serviceWith(blobs),
      [videoMessage(ref)],
      requester({ protocol: 'anthropic' }),
    );
    expect(firstPart(out)).toEqual({
      type: 'video_url',
      videoUrl: { url: `data:video/mp4;base64,${MP4_MAGIC_BYTES.toString('base64')}` },
    });
  });

  it('replaces a restored quicktime blobref video with a text placeholder when inline and upload are unavailable', async () => {
    const blobs = blobStore();
    const qt = Buffer.from([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]);
    const ref = await plantBlob(blobs, qt, 'video/quicktime');
    const out = await resolveMedia(serviceWith(blobs), [videoMessage(ref)], requester({}));
    expect(firstPart(out)).toEqual({ type: 'text', text: VIDEO_UNAVAILABLE_TEXT });
  });

  it('replaces missing blobref media with text placeholders instead of raw blobref or missing-media URLs', async () => {
    const out = await resolveMedia(
      serviceWith(blobStore()),
      [imageMessage('blobref:image/png;missing'), videoMessage('blobref:video/quicktime;missing')],
      requester({}),
    );
    expect(out[0]!.content[0]).toEqual({ type: 'text', text: IMAGE_UNAVAILABLE_TEXT });
    expect(out[1]!.content[0]).toEqual({ type: 'text', text: VIDEO_UNAVAILABLE_TEXT });
  });

  it.each([
    { outcome: 'done', persisted: true },
    { outcome: 'failed', persisted: false },
  ] as const)('persists stripped media after a generic-400 recovery only when the resend settles $outcome', async ({ outcome, persisted }) => {
    const blobs = blobStore();
    const service = serviceWith(blobs);
    const states = new AgentStateService();
    const observer = new AgentLoopRequestObserver(
      { info: () => {}, warn: () => {}, error: () => {} } as unknown as ILogService,
      telemetry,
      stubDispatcher,
      { record: async () => {}, status: () => ({}) } as unknown as ISessionUsageService,
      { measured: () => {} } as unknown as ISessionTokenCountingService,
      stubScopeContext,
      states,
      new SessionRequestAttributionService(),
      service,
    );
    const resolution = requester({});
    const messages = [imageMessage(PNG_DATA_URL)];
    const request = resolution.requester.request({
      attributes: { modelAlias: 'stub' },
      content: { messages },
    });
    const persistSpy = vi.spyOn(service, 'persistRejectedMedia');
    const observation = observer.start(request);
    observation.event({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'stripped',
      error: { kind: 'status', statusCode: 400, message: 'Invalid request Error', retryable: false, requestId: null, retryAfterMs: null, headers: null },
    });
    observation.settle(
      outcome === 'done'
        ? {
            type: 'done',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
            usage: emptyUsage(),
          }
        : {
            type: 'failed',
            error: { kind: 'status', statusCode: 400, message: 'Invalid request Error', retryable: false, requestId: null, retryAfterMs: null, headers: null },
          },
      new AbortController().signal,
    );
    expect(persistSpy).toHaveBeenCalledTimes(persisted ? 1 : 0);
    if (persisted) await persistSpy.mock.results[0]!.value;

    const fresh = serviceWith(blobs);
    const sameModel = await resolveMedia(fresh, messages, resolution);
    expect(firstPart(sameModel)).toEqual(
      persisted
        ? { type: 'text', text: '[image omitted for provider compatibility; re-read the file to view it or get conversion guidance]' }
        : { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
    );

    const otherResolution = requester({ modelName: 'other-model' });
    const other = await resolveMedia(fresh, messages, otherResolution);
    expect(firstPart(other)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });

  it('settles media markers for loop side requests through loop.requester.generate', async () => {
    const blobs = blobStore();
    const inlineService = serviceWith(blobs);
    const persistSpy = vi.spyOn(inlineService, 'persistRejectedMedia');
    const strippedBodies: string[] = [];
    let rejections = 0;
    const rejectInline: typeof fetch = async (input, init) => {
      const body = await new Request(input, init).text();
      if (body.includes('image_url')) {
        rejections += 1;
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      strippedBodies.push(body);
      return mockCompletion();
    };

    const sideOutcome = await generateKimiMediaLoopSideRequest(
      inlineService,
      [imageMessage(PNG_DATA_URL)],
      rejectInline,
      createRequestObserver(inlineService),
    );
    expect(sideOutcome.type).toBe('done');
    expect(persistSpy).toHaveBeenCalledTimes(1);
    await persistSpy.mock.results[0]!.value;
    expect(rejections).toBe(1);
    expect(strippedBodies).toHaveLength(1);

    const followUp = await generateKimiMediaRequest(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], rejectInline);
    expect(followUp.type).toBe('done');
    expect(rejections).toBe(1);
    expect(strippedBodies).toHaveLength(2);
    expect(strippedBodies[1]).not.toContain(PNG_DATA_URL);
    expect(strippedBodies[1]).toContain('[image omitted for provider compatibility');

    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const uploadBlobs = blobStore();
    const withFiles = () => new AgentMediaResolverService(
      fileService(files), uploadBlobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(uploadBlobs, stubScopeContext),
    );
    const uploadService = withFiles();
    const commitSpy = vi.spyOn(uploadService, 'commitInlineOnlyUploads');
    const inlineBodies: string[] = [];
    const rejectUpload: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'img-1', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) return Response.json({ id: 'img-1', status: 'ready' });
      const body = await request.text();
      if (body.includes('ms://img-1')) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      inlineBodies.push(body);
      return mockCompletion();
    };

    const uploadOutcome = await generateKimiMediaLoopSideRequest(
      uploadService,
      [imageMessage(buildKimiFileUrl('img'))],
      rejectUpload,
      createRequestObserver(uploadService),
    );
    expect(uploadOutcome.type).toBe('done');
    expect(commitSpy).toHaveBeenCalledTimes(1);
    await commitSpy.mock.results[0]!.value;
    expect(inlineBodies).toHaveLength(1);
    expect(inlineBodies[0]).toContain(PNG_DATA_URL);

    const nextTurn = await generateKimiMediaRequest(withFiles(), [imageMessage(buildKimiFileUrl('img'))], rejectUpload);
    expect(nextTurn.type).toBe('done');
    expect(inlineBodies).toHaveLength(2);
    expect(inlineBodies[1]).toContain(PNG_DATA_URL);
    expect(inlineBodies[1]).not.toContain('ms://img-1');
  });

  it('hydrates restored blobref audio and omits audio parts with persisted rejections', async () => {
    const blobs = blobStore();
    const audioBytes = Buffer.from('fake wav bytes');
    const audioUrl = `data:audio/wav;base64,${audioBytes.toString('base64')}`;
    const ref = await plantBlob(blobs, audioBytes, 'audio/wav');
    const resolution = requester({ audioIn: true });

    const hydrated = await resolveMedia(serviceWith(blobs), [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: ref } }] },
    ], resolution);
    expect(firstPart(hydrated)).toEqual({ type: 'audio_url', audioUrl: { url: audioUrl } });

    const missing = await resolveMedia(serviceWith(blobs), [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: 'blobref:audio/wav;missing' } }] },
    ], resolution);
    expect(firstPart(missing)).toEqual({ type: 'text', text: mediaPlaceholderText('audio', 'unavailable') });

    const messages: Message[] = [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: audioUrl } }] },
    ];
    await serviceWith(blobs).persistRejectedMedia(messages, resolution.model);
    const rejected = await resolveMedia(serviceWith(blobs), messages, resolution);
    expect(firstPart(rejected)).toEqual({ type: 'text', text: mediaPlaceholderText('audio', 'stripped') });
  });

  it('refuses to hydrate path-traversing blobref media outside the blob scope', async () => {
    const blobs = new BlobStoreService(new FileStorageService(sessionDir));
    await writeFile(join(sessionDir, 'secret.wav'), Buffer.from('RIFFsecret-audio-bytes'));
    const service = serviceWith(blobs);
    const resolution = requester({ audioIn: true, protocol: 'anthropic' });

    const audio = await resolveMedia(service, [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: 'blobref:audio/wav;../secret.wav' } }] },
    ], resolution);
    expect(firstPart(audio)).toEqual({ type: 'text', text: mediaPlaceholderText('audio', 'unavailable') });

    const visual = await resolveMedia(service, [
      imageMessage('blobref:image/png;../secret.wav'),
      videoMessage('blobref:video/mp4;../secret.wav'),
    ], resolution);
    expect(visual[0]!.content[0]).toEqual({ type: 'text', text: IMAGE_UNAVAILABLE_TEXT });
    expect(visual[1]!.content[0]).toEqual({ type: 'text', text: VIDEO_UNAVAILABLE_TEXT });
  });

  it('skips rejection marker reads and writes while credential resolution fails instead of using no-key', async () => {
    const blobs = blobStore();
    const failing = requester({
      credentialProvider: {
        resolve: async () => {
          throw new Error('token refresh temporarily unavailable');
        },
      },
    });
    const messages = [imageMessage(PNG_DATA_URL)];

    const putSpy = vi.spyOn(blobs, 'put');
    const hasSpy = vi.spyOn(blobs, 'has');
    await serviceWith(blobs).persistRejectedMedia(messages, failing.model);
    const duringOutage = await resolveMedia(serviceWith(blobs), messages, failing);
    expect(firstPart(duringOutage)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(putSpy).not.toHaveBeenCalled();
    expect(hasSpy).not.toHaveBeenCalled();

    const noKey = requester({});
    await serviceWith(blobs).persistRejectedMedia(messages, noKey.model);
    const stillUnscoped = await resolveMedia(serviceWith(blobs), messages, failing);
    expect(firstPart(stillUnscoped)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });

    const recovered = requester({
      credentialProvider: createStaticCredentialProvider('sk-account-a'),
    });
    await serviceWith(blobs).persistRejectedMedia(messages, recovered.model);
    const scoped = await resolveMedia(serviceWith(blobs), messages, recovered);
    expect(firstPart(scoped)).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });
  });

  it('disables persistent upload caches and cross-account reuse while credential resolution fails', async () => {
    const blobs = blobStore();
    const imageRef = await plantBlob(blobs, PNG_BYTES, 'image/png');
    const videoRef = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const flakyCredentials = (apiKey: string): LlmCredentialProvider => {
      let calls = 0;
      return {
        resolve: async () => {
          calls += 1;
          if (calls === 2) throw new Error('temporary credential outage');
          return { apiKey };
        },
      };
    };
    const uploadA = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-account-a'));
    const resA = requester({
      credentialProvider: flakyCredentials('sk-account-a'),
      uploadImage: uploadA,
    });
    const outA = await resolveMedia(serviceWith(blobs), [imageMessage(imageRef)], resA);
    expect(firstPart(outA)).toEqual(msImagePart('img-account-a'));
    expect(uploadA).toHaveBeenCalledTimes(1);
    expect(await blobs.list('image-upload-cache')).toEqual([]);

    const uploadB = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-account-b'));
    const resB = requester({
      credentialProvider: flakyCredentials('sk-account-b'),
      uploadImage: uploadB,
    });
    const outB = await resolveMedia(serviceWith(blobs), [imageMessage(imageRef)], resB);
    expect(firstPart(outB)).toEqual(msImagePart('img-account-b'));
    expect(uploadB).toHaveBeenCalledTimes(1);
    expect(await blobs.list('image-upload-cache')).toEqual([]);

    const videoUploadA = vi.fn(async (): Promise<VideoURLPart> => msPart('vid-account-a'));
    const videoA = requester({ credentialProvider: flakyCredentials('sk-account-a'), uploadVideo: videoUploadA });
    expect(firstPart(await resolveMedia(serviceWith(blobs), [videoMessage(videoRef)], videoA))).toEqual(msPart('vid-account-a'));
    const videoUploadB = vi.fn(async (): Promise<VideoURLPart> => msPart('vid-account-b'));
    const videoB = requester({ credentialProvider: flakyCredentials('sk-account-b'), uploadVideo: videoUploadB });
    expect(firstPart(await resolveMedia(serviceWith(blobs), [videoMessage(videoRef)], videoB))).toEqual(msPart('vid-account-b'));
    expect(videoUploadB).toHaveBeenCalledTimes(1);
    expect(await blobs.list('video-upload-cache')).toEqual([]);
  });

  it('does not reuse a non-inline video placeholder across models with inline video support', async () => {
    const blobs = blobStore();
    const ref = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const service = serviceWith(blobs);

    const noInline = await resolveMedia(service, [videoMessage(ref)], requester({ protocol: 'openai' }));
    expect(firstPart(noInline)).toEqual({ type: 'text', text: VIDEO_UNAVAILABLE_TEXT });

    const withInline = await resolveMedia(service, [videoMessage(ref)], requester({ protocol: 'anthropic' }));
    expect(firstPart(withInline)).toEqual({
      type: 'video_url',
      videoUrl: { url: `data:video/mp4;base64,${MP4_MAGIC_BYTES.toString('base64')}` },
    });
  });

  it('does not persist rejection markers when a gateway reports request-too-large as HTTP 400', async () => {
    const blobs = blobStore();
    const service = serviceWith(blobs);
    const observer = createRequestObserver(service);
    const resolution = requester({});
    const messages = [imageMessage(PNG_DATA_URL)];
    const request = resolution.requester.request({
      attributes: { modelAlias: 'stub' },
      content: { messages },
    });
    const persistSpy = vi.spyOn(service, 'persistRejectedMedia');
    const observation = observer.start(request);
    observation.event({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'stripped',
      error: { kind: 'status', statusCode: 400, message: 'request body too large', retryable: false, requestId: null, retryAfterMs: null, headers: null },
    });
    observation.settle(
      {
        type: 'done',
        message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
        usage: emptyUsage(),
      },
      new AbortController().signal,
    );
    expect(persistSpy).not.toHaveBeenCalled();
    const next = await resolveMedia(serviceWith(blobs), messages, resolution);
    expect(firstPart(next)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });

  it('scopes persisted media rejections by effective outbound routing headers', async () => {
    const blobs = blobStore();
    const messages = [imageMessage(PNG_DATA_URL)];
    const inlinePart = { type: 'image_url', imageUrl: { url: PNG_DATA_URL } };
    const strippedPart = { type: 'text', text: mediaPlaceholderText('image', 'stripped') };
    const routed = (
      headers: Record<string, string>,
      credentialProvider: LlmCredentialProvider = createStaticCredentialProvider('sk-shared'),
    ) => requester({ baseUrl: 'https://gateway.test/v1', headers, credentialProvider });

    await serviceWith(blobs).persistRejectedMedia(messages, routed({ 'X-Gateway-Cluster': 'cluster-a' }).model);
    const same = await resolveMedia(serviceWith(blobs), messages, routed({ 'x-gateway-cluster': ' cluster-a ' }));
    expect(firstPart(same)).toEqual(strippedPart);
    const other = await resolveMedia(serviceWith(blobs), messages, routed({ 'X-Gateway-Cluster': 'cluster-b' }));
    expect(firstPart(other)).toEqual(inlinePart);

    const overridden = await resolveMedia(serviceWith(blobs), messages, routed(
      { 'X-Gateway-Cluster': 'cluster-a' },
      { resolve: async () => ({ apiKey: 'sk-shared', headers: { 'x-gateway-cluster': 'cluster-b' } }) },
    ));
    expect(firstPart(overridden)).toEqual(inlinePart);

    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Gateway-Cluster: env-a');
    const envA = resolveOutboundHeaders('custom', undefined, { headers: {}, thirdPartyHeaders: {} });
    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Gateway-Cluster: env-b');
    const envB = resolveOutboundHeaders('custom', undefined, { headers: {}, thirdPartyHeaders: {} });
    vi.unstubAllEnvs();
    await serviceWith(blobs).persistRejectedMedia(messages, routed({ ...envA }).model);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, routed({ ...envA })))).toEqual(strippedPart);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, routed({ ...envB })))).toEqual(inlinePart);
  });

  it('scopes media rejections by the same canonical mixed-case headers sent on the wire', async () => {
    const blobs = blobStore();
    const messages = [imageMessage(PNG_DATA_URL)];
    const inlinePart = { type: 'image_url', imageUrl: { url: PNG_DATA_URL } };
    const strippedPart = { type: 'text', text: mediaPlaceholderText('image', 'stripped') };
    const routed = (
      headers: Record<string, string>,
      credentialHeaders: Record<string, string> = { 'x-tenant': 'credential' },
    ) => requester({
      baseUrl: 'https://gateway.test/v1',
      headers,
      credentialProvider: {
        resolve: async () => ({ apiKey: 'sk-shared', headers: credentialHeaders }),
      },
    });

    const overridden = routed({ 'X-Tenant': 'cluster-a' });
    const sameWire = routed({ 'x-tenant': ' credential ' }, {});
    const otherCredential = routed({ 'X-Tenant': 'cluster-a' }, { 'X-Tenant': 'other' });
    const unoverriddenB = routed({ 'X-Tenant': 'cluster-b' }, {});
    expect((await resolveEndpoint(overridden.model.endpoint)).headers).toEqual({ 'x-tenant': 'credential' });
    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Tenant: env-a');
    const outbound = resolveOutboundHeaders('custom', { 'x-tenant': 'credential' }, { headers: {}, thirdPartyHeaders: {} });
    vi.unstubAllEnvs();
    expect(outbound).toEqual({ 'x-tenant': 'credential' });

    await serviceWith(blobs).persistRejectedMedia(messages, overridden.model);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, sameWire))).toEqual(strippedPart);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, otherCredential))).toEqual(inlinePart);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, unoverriddenB))).toEqual(inlinePart);

    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Tenant: env-a');
    const envA = resolveOutboundHeaders('custom', undefined, { headers: {}, thirdPartyHeaders: {} });
    vi.stubEnv('KIMI_CODE_CUSTOM_HEADERS', 'X-Tenant: env-b');
    const envB = resolveOutboundHeaders('custom', undefined, { headers: {}, thirdPartyHeaders: {} });
    vi.unstubAllEnvs();
    await serviceWith(blobs).persistRejectedMedia(messages, requester({
      baseUrl: 'https://gateway.test/v1',
      headers: envA,
      credentialProvider: createStaticCredentialProvider('sk-shared'),
    }).model);
    expect(firstPart(await resolveMedia(serviceWith(blobs), messages, requester({
      baseUrl: 'https://gateway.test/v1',
      headers: envB,
      credentialProvider: createStaticCredentialProvider('sk-shared'),
    })))).toEqual(inlinePart);
  });

  it('scopes inline-only upload markers and cached uploads by effective outbound routing headers', async () => {
    const blobs = blobStore();
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: MP4_MAGIC_BYTES }],
    ]);
    const messages = [
      imageMessage(buildKimiFileUrl('img')),
      videoMessage(buildKimiFileUrl('vid')),
    ];
    const clusterA = requester({
      baseUrl: 'https://gateway.test/v1',
      headers: { 'X-Gateway-Cluster': 'cluster-a' },
      credentialProvider: createStaticCredentialProvider('sk-shared'),
      uploadImage: async () => msImagePart('img-a'),
      uploadVideo: async () => msPart('vid-a'),
      hasFailed: async () => false,
    });
    const reqA = fileOnlyRequest(clusterA);
    const signalA = new AbortController().signal;
    const serviceA = serviceWith(blobs, files);
    const resolvedA = await serviceA.resolve(messages, reqA, signalA);
    expect(resolvedA[0]!.content[0]).toEqual(msImagePart('img-a'));
    expect(resolvedA[1]!.content[0]).toEqual(msPart('vid-a'));
    expect(await serviceA.recoverFailedUploads(resolvedA, reqA, signalA, true)).toBe(true);
    await serviceA.commitInlineOnlyUploads(signalA);
    await drainMediaMarkerWrites();

    const uploadImageB = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-b'));
    const uploadVideoB = vi.fn(async (): Promise<VideoURLPart> => msPart('vid-b'));
    const clusterB = requester({
      baseUrl: 'https://gateway.test/v1',
      headers: { 'X-Gateway-Cluster': 'cluster-a' },
      credentialProvider: {
        resolve: async () => ({ apiKey: 'sk-shared', headers: { 'x-gateway-cluster': ' cluster-b ' } }),
      },
      uploadImage: uploadImageB,
      uploadVideo: uploadVideoB,
      hasFailed: async () => false,
    });
    const reqB = fileOnlyRequest(clusterB);
    const resolvedB = await serviceWith(blobs, files).resolve(messages, reqB, new AbortController().signal);
    expect(resolvedB[0]!.content[0]).toEqual(msImagePart('img-b'));
    expect(resolvedB[1]!.content[0]).toEqual(msPart('vid-b'));
    expect(uploadImageB).toHaveBeenCalledTimes(1);
    expect(uploadVideoB).toHaveBeenCalledTimes(1);

    const sameAsA = requester({
      baseUrl: 'https://gateway.test/v1',
      headers: { 'x-gateway-cluster': ' cluster-a ' },
      credentialProvider: createStaticCredentialProvider('sk-shared'),
      uploadImage: async () => msImagePart('img-a'),
      uploadVideo: async () => msPart('vid-a'),
    });
    const stillInlineA = await serviceWith(blobs, files).resolve(messages, fileOnlyRequest(sameAsA), new AbortController().signal);
    expect(stillInlineA[0]!.content[0]!.type).toBe('text');
    expect(stillInlineA[1]!.content[0]!.type).toBe('text');
  });

  it('scopes cached uploads and inline-only markers by canonical mixed-case routing headers', async () => {
    const blobs = blobStore();
    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const messages = [imageMessage(buildKimiFileUrl('img'))];
    const routed = (
      endpointHeaders: Record<string, string>,
      credentialHeaders: Record<string, string>,
      uploadImage: () => Promise<ImageURLPart>,
    ) => fileOnlyRequest(requester({
      baseUrl: 'https://gateway.test/v1',
      headers: endpointHeaders,
      credentialProvider: {
        resolve: async () => ({ apiKey: 'sk-shared', headers: credentialHeaders }),
      },
      uploadImage,
      hasFailed: async () => false,
    }));
    const reqA = routed({ 'X-Tenant': 'cluster-a' }, { 'x-tenant': 'credential' }, async () => msImagePart('img-a'));
    const serviceA = serviceWith(blobs, files);
    const signalA = new AbortController().signal;
    const resolvedA = await serviceA.resolve(messages, reqA, signalA);
    expect(resolvedA[0]!.content[0]).toEqual(msImagePart('img-a'));
    expect(await serviceA.recoverFailedUploads(resolvedA, reqA, signalA, true)).toBe(true);
    await serviceA.commitInlineOnlyUploads(signalA);
    await drainMediaMarkerWrites();

    const uploadB = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-b'));
    const reqB = routed({ 'X-Tenant': 'cluster-a' }, { 'X-Tenant': 'other' }, uploadB);
    const resolvedB = await serviceWith(blobs, files).resolve(messages, reqB, new AbortController().signal);
    expect(resolvedB[0]!.content[0]).toEqual(msImagePart('img-b'));
    expect(uploadB).toHaveBeenCalledTimes(1);

    const sameWireA = routed({ 'x-tenant': ' credential ' }, {}, async () => msImagePart('img-a'));
    const stillInlineA = await serviceWith(blobs, files).resolve(messages, sameWireA, new AbortController().signal);
    expect(stillInlineA[0]!.content[0]!.type).toBe('text');
  });

  it('scopes inline-only upload markers by content versus tool_result position', async () => {
    const blobs = blobStore();
    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const uploadImage = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const resolution = requester({
      credentialProvider: createStaticCredentialProvider('sk-shared'),
      uploadImage,
      hasFailed: async () => false,
    });
    const request = fileOnlyRequest(resolution);
    const toolMessages: Message[] = [
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: buildKimiFileUrl('img') } }] },
    ];
    const signal = new AbortController().signal;
    const service = serviceWith(blobs, files);
    const resolvedTool = await service.resolve(toolMessages, request, signal);
    expect(resolvedTool[0]!.content[0]).toEqual(msImagePart('img-1'));
    expect(await service.recoverFailedUploads(resolvedTool, request, signal, true)).toBe(true);
    await service.commitInlineOnlyUploads(signal);
    await drainMediaMarkerWrites();

    const userMessages = [imageMessage(buildKimiFileUrl('img'))];
    const resolvedUser = await serviceWith(blobs, files).resolve(userMessages, request, new AbortController().signal);
    expect(resolvedUser[0]!.content[0]).toEqual(msImagePart('img-1'));
    expect(uploadImage).toHaveBeenCalledTimes(1);

    const toolAgain = await serviceWith(blobs, files).resolve(toolMessages, request, new AbortController().signal);
    expect(toolAgain[0]!.content[0]!.type).toBe('text');
  });

  it('falls back to non-persistent inline media without persisting rejections when a stale-upload probe is inconclusive', async () => {
    const blobs = blobStore();
    const files = new Map([['img', { name: 'pic.png', bytes: PNG_BYTES }]]);
    const messages = [imageMessage(buildKimiFileUrl('img'))];
    const bodies: string[] = [];
    let probeHealthy = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'img-1', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) {
        if (!probeHealthy) return Response.json({ error: { message: 'Unauthorized' } }, { status: 401 });
        return Response.json({ id: 'img-1', status: 'ready' });
      }
      const body = await request.text();
      bodies.push(body);
      if (!probeHealthy && body.includes('ms://img-1')) {
        return Response.json({
          error: { message: 'Invalid request: failed to validate image_url content: blob ID img-1 does not exist', type: 'invalid_request_error' },
        }, { status: 400 });
      }
      return mockCompletion();
    };

    const firstService = serviceWith(blobs, files);
    const persistSpy = vi.spyOn(firstService, 'persistRejectedMedia');
    const first = await generateKimiMediaRequest(firstService, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(firstService));
    expect(first.type).toBe('done');
    expect(persistSpy).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain('ms://img-1');
    expect(bodies[1]).not.toContain('ms://img-1');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(await blobs.list('media-rejected-cache')).toEqual([]);
    expect(await blobs.list('image-upload-cache')).toHaveLength(1);

    probeHealthy = true;
    const secondService = serviceWith(blobs, files);
    const recovered = await generateKimiMediaRequest(secondService, messages, mockFetch, 'YOUR_API_KEY', false, 10, 'stub', createRequestObserver(secondService));
    expect(recovered.type).toBe('done');
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toContain('ms://img-1');
  });

  it('persists multi-media generic-400 rejections as a cohort without blacklisting individual siblings', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const otherUrl = `data:image/png;base64,${BMP_BYTES.toString('base64')}`;
    const pair = [imageMessage(PNG_DATA_URL), imageMessage(otherUrl)];
    const strippedText = mediaPlaceholderText('image', 'stripped');

    await serviceWith(blobs).persistRejectedMedia(pair, resolution.model);

    const alone = await resolveMedia(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(alone)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });

    const together = await resolveMedia(serviceWith(blobs), pair, resolution);
    expect(together[0]!.content[0]).toEqual({ type: 'text', text: strippedText });
    expect(together[1]!.content[0]).toEqual({ type: 'text', text: strippedText });

    await serviceWith(blobs).persistRejectedMedia([imageMessage(otherUrl)], resolution.model);
    const mixed = await resolveMedia(serviceWith(blobs), [
      { role: 'user', content: [
        { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
        { type: 'image_url', imageUrl: { url: otherUrl } },
      ] },
    ], resolution);
    expect(mixed[0]!.content).toEqual([
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: strippedText },
    ]);
  });

  it('retains generic-400 media persistence when a later structure recovery succeeds', async () => {
    const blobs = blobStore();
    const service = serviceWith(blobs);
    const observer = createRequestObserver(service);
    const resolution = requester({});
    const request = resolution.requester.request({
      attributes: { modelAlias: 'stub' },
      content: { messages: [imageMessage(PNG_DATA_URL)] },
    });
    const persistSpy = vi.spyOn(service, 'persistRejectedMedia');
    const observation = observer.start(request);
    const error = { kind: 'status' as const, statusCode: 400, message: 'Invalid request Error', retryable: false, requestId: null, retryAfterMs: null, headers: null };
    observation.event({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'stripped',
      error,
    });
    observation.event({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: 'structure',
      action: 'strict',
      error: { kind: 'request_structure', message: 'bad structure', retryable: false, requestId: null, retryAfterMs: null, headers: null },
    });
    observation.settle(
      {
        type: 'done',
        message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
        usage: emptyUsage(),
      },
      new AbortController().signal,
    );
    expect(persistSpy).toHaveBeenCalledTimes(1);
    await drainMediaMarkerWrites();

    const out = await resolveMedia(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(out)).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });
  });

  it('commits tentative inline-only markers when a structure recovery follows generic-400 upload fallback', async () => {
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(new Map([['a', { name: 'a.png', bytes: PNG_BYTES }]])),
      blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const { model } = requester({
      providerType: 'kimi',
      modelName: 'stub',
      baseUrl: 'https://example.test/v1',
      credentialProvider: createStaticCredentialProvider('YOUR_API_KEY'),
    });
    const bodies: string[] = [];
    const fetchStub: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'file-a', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) return Response.json({ id: 'file-a', status: 'ready' });
      const body = await request.text();
      bodies.push(body);
      if (bodies.length === 1) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      if (bodies.length === 2) {
        return Response.json({ error: { message: 'messages: text content blocks must be non-empty', type: 'invalid_request_error' } }, { status: 400 });
      }
      return mockCompletion();
    };
    const policy = createPolicyRegistry();
    const projector = new AgentLoopProjector(() => {});
    policy.addResolver(createStructureResolver(projector));
    policy.addRecovery(createStructureRecovery(projector));
    registerAgentMediaTools(policy);
    const firstService = newResolver();
    const removeMedia = registerAgentMediaPolicy(policy, firstService);
    const routed = new ProviderCatalogService()
      .createRequester(model, { protocol: { stream: false } })
      .with({ endpoint: { fetch: (input, init) => input === 'data:,' ? Promise.resolve(new Response()) : fetchStub(input, init) } });
    const signal = new AbortController().signal;
    const request = routed.request({
      attributes: { modelAlias: 'stub' },
      profile: { systemPrompt: '' },
      content: { messages: [imageMessage(buildKimiFileUrl('a'))] },
      policy: { ...policy.asPolicy(), retry: { infiniteRetry: false, maxAttemptsPerStep: 10 } },
    });
    const observation = createRequestObserver(firstService).start(request);
    let ended: Extract<LlmRunEvent, { type: 'llm.ended' }> | undefined;
    for await (const event of streamLlmRequest(request, {
      signal,
      onAttempt: (attemptRequest, info) => observation.attempt(attemptRequest, info),
      onEvent: (event) => observation.event(event),
    })) {
      if (event.type === 'llm.ended') ended = event;
    }
    removeMedia();
    expect(ended?.outcome.type).toBe('done');
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toContain('ms://file-a');
    expect(bodies[1]).toContain(PNG_DATA_URL);
    expect(bodies[2]).toContain(PNG_DATA_URL);
    observation.settle(ended!.outcome, signal);
    await drainMediaMarkerWrites();

    const secondBodies: string[] = [];
    const secondService = newResolver();
    const second = await generateKimiMediaRequest(
      secondService,
      [imageMessage(buildKimiFileUrl('a'))],
      async (input, init) => {
        const req = new Request(input, init);
        if (new URL(req.url).pathname.startsWith('/v1/files')) {
          throw new Error(`unexpected upload/probe: ${req.url}`);
        }
        secondBodies.push(await req.text());
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(secondService),
    );
    expect(second.type).toBe('done');
    expect(secondBodies).toHaveLength(1);
    expect(secondBodies[0]).toContain(PNG_DATA_URL);
    expect(secondBodies[0]).not.toContain('ms://');
  });

  it('checks model capability and position support before loading restored blobref media', async () => {
    const blobs = blobStore();
    const imageRef = await plantBlob(blobs, PNG_BYTES, 'image/png');
    const videoRef = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const blobService = new AgentBlobServiceImpl(blobs, stubScopeContext);
    const loadSpy = vi.spyOn(blobService, 'loadParts');
    const service = new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      blobService,
    );

    const unsupportedModel = await resolveMedia(
      service,
      [imageMessage(imageRef), videoMessage(videoRef)],
      requester({ imageIn: false, videoIn: false }),
    );
    expect(unsupportedModel[0]!.content[0]).toEqual({ type: 'text', text: IMAGE_CAPABILITY_HINT });
    expect(unsupportedModel[1]!.content[0]).toEqual({ type: 'text', text: VIDEO_CAPABILITY_HINT });
    expect(loadSpy).not.toHaveBeenCalled();

    const baseRequest = requester({}).requester.request({ content: { messages: [] } });
    const noToolImageRequest: LlmRequest = {
      ...baseRequest,
      protocol: {
        ...baseRequest.protocol,
        base: {
          ...baseRequest.protocol.base,
          media: { kinds: { image: { mimes: 'any', sources: ['inline'], inToolResult: 'unsupported' } } },
        },
      },
    };
    const unsupportedPosition = await service.resolve(
      [{ role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: imageRef } }] }],
      noToolImageRequest,
    );
    expect(unsupportedPosition[0]!.content[0]).toEqual({ type: 'text', text: IMAGE_UNAVAILABLE_TEXT });
    expect(loadSpy).not.toHaveBeenCalled();

    const audioRef = await plantBlob(blobs, Buffer.from('fake wav bytes'), 'audio/wav');
    const audioMessages: Message[] = [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: audioRef } }] },
    ];
    const noAudioModel = await resolveMedia(service, audioMessages, requester({ audioIn: false }));
    expect(firstPart(noAudioModel)).toEqual({ type: 'text', text: mediaPlaceholderText('audio', 'unsupported') });

    const audioBaseRequest = requester({ audioIn: true }).requester.request({ content: { messages: [] } });
    const noToolAudioRequest: LlmRequest = {
      ...audioBaseRequest,
      protocol: {
        ...audioBaseRequest.protocol,
        base: {
          ...audioBaseRequest.protocol.base,
          media: { kinds: { audio: { mimes: 'any', sources: ['inline'], inToolResult: 'unsupported' } } },
        },
      },
    };
    const noToolAudio = await service.resolve(
      [{ role: 'tool', toolCallId: 'call_1', content: [{ type: 'audio_url', audioUrl: { url: audioRef } }] }],
      noToolAudioRequest,
    );
    expect(firstPart(noToolAudio)).toEqual({ type: 'text', text: mediaPlaceholderText('audio', 'protocol_unsupported') });
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it('scopes persisted media rejections by content versus tool_result position', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const toolMessages: Message[] = [
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: PNG_DATA_URL } }] },
    ];
    await serviceWith(blobs).persistRejectedMedia(toolMessages, resolution.model);

    const inTool = await resolveMedia(serviceWith(blobs), toolMessages, resolution);
    expect(inTool[0]!.content[0]).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });

    const inContent = await resolveMedia(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(inContent)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });

  it('matches persisted rejection cohorts across data URL and blobref representations', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const largeBytes = Buffer.concat([PNG_BYTES, Buffer.alloc(5000, 7)]);
    const dataUrl = `data:image/png;base64,${largeBytes.toString('base64')}`;
    const [offloaded] = await new AgentBlobServiceImpl(blobs, stubScopeContext).offloadParts([
      { type: 'image_url', imageUrl: { url: dataUrl } },
    ]);
    expect(offloaded).toBeDefined();
    expect(offloaded!.type === 'image_url' && offloaded!.imageUrl.url.startsWith('blobref:')).toBe(true);

    await serviceWith(blobs).persistRejectedMedia([imageMessage(dataUrl)], resolution.model);

    const restored = await resolveMedia(serviceWith(blobs), [
      { role: 'user', content: [offloaded!] },
    ], resolution);
    expect(firstPart(restored)).toEqual({
      type: 'text',
      text: '[image omitted for provider compatibility; re-read the file to view it or get conversion guidance]',
    });
  });

  it('preserves duplicate occurrences in persisted rejection cohorts', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const stripped = { type: 'text', text: mediaPlaceholderText('image', 'stripped') };

    await serviceWith(blobs).persistRejectedMedia(
      [imageMessage(PNG_DATA_URL), imageMessage(PNG_DATA_URL)],
      resolution.model,
    );

    const single = await resolveMedia(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(single)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });

    const duplicated = await resolveMedia(
      serviceWith(blobs),
      [imageMessage(PNG_DATA_URL), imageMessage(PNG_DATA_URL)],
      resolution,
    );
    expect(duplicated[0]!.content[0]).toEqual(stripped);
    expect(duplicated[1]!.content[0]).toEqual(stripped);

    await serviceWith(blobs).persistRejectedMedia([imageMessage(PNG_DATA_URL)], resolution.model);
    const singleAfter = await resolveMedia(serviceWith(blobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(singleAfter)).toEqual(stripped);
  });

  it('tracks durable marker writes from observation settlement through lifecycle drain and dispose', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    let releasePut!: () => void;
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    const pendingPuts: Promise<void>[] = [];
    const gatedBlobs: IBlobStore = {
      ...blobs,
      put: async (scope, key, bytes) => {
        const wait = putGate.then(() => blobs.put(scope, key, bytes));
        pendingPuts.push(wait);
        await wait;
      },
    };
    const gatedService = serviceWith(gatedBlobs);
    const observer = createRequestObserver(gatedService);
    const messages = [imageMessage(PNG_DATA_URL)];
    const request = resolution.requester.request({
      attributes: { modelAlias: 'stub' },
      content: { messages },
    });
    const observation = observer.start(request);
    observation.event({
      type: 'llm.retry',
      reason: 'recovery',
      strategy: 'media-degrade',
      action: 'stripped',
      error: { kind: 'status', statusCode: 400, message: 'Invalid request Error', retryable: false, requestId: null, retryAfterMs: null, headers: null },
    });

    // runLoopRequest resolves on llm.ended before settle runs; settle starts the tracked write synchronously.
    observation.settle(
      {
        type: 'done',
        message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], toolCalls: [] },
        usage: emptyUsage(),
      },
      new AbortController().signal,
    );
    await vi.waitFor(() => {
      expect(pendingPuts).toHaveLength(1);
    });

    let drained = false;
    const draining = drainMediaMarkerWrites().then(() => {
      drained = true;
    });
    let disposed = false;
    const disposing = gatedService.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(disposed).toBe(false);

    releasePut();
    await draining;
    await disposing;
    expect(drained).toBe(true);
    expect(disposed).toBe(true);

    const fresh = await resolveMedia(serviceWith(blobs), messages, resolution);
    expect(firstPart(fresh)).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });
  });

  it('persists only the sent media cohort when a singleton-rejected sibling was already omitted', async () => {
    const aBytes = PNG_BYTES;
    const bBytes = Buffer.concat([PNG_BYTES, Buffer.from([1, 2, 3, 4])]);
    const bDataUrl = `data:image/png;base64,${bBytes.toString('base64')}`;
    const files = new Map([
      ['a', { name: 'a.png', bytes: aBytes }],
      ['b', { name: 'b.png', bytes: bBytes }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    let uploads = 0;
    const rejectAllMedia: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        uploads++;
        const name = multipartFilename(await request.text());
        return Response.json({ id: name === 'a.png' ? 'file-a' : 'file-b', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        return Response.json({ id: pathname.slice('/v1/files/'.length), status: 'ready' });
      }
      const body = await request.text();
      if (!body.includes('omitted')) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      return mockCompletion();
    };

    const firstService = newResolver();
    const first = await generateKimiMediaRequest(
      firstService,
      [imageMessage(buildKimiFileUrl('a'))],
      rejectAllMedia,
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(firstService),
    );
    expect(first.type).toBe('done');
    await drainMediaMarkerWrites();

    const secondBodies: string[] = [];
    const rejectB: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files' || pathname.startsWith('/v1/files/')) return rejectAllMedia(input, init);
      const body = await request.text();
      secondBodies.push(body);
      if (body.includes('file-b') || body.includes(bDataUrl)) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      return mockCompletion();
    };
    const secondService = newResolver();
    const pair = [imageMessage(buildKimiFileUrl('a')), imageMessage(buildKimiFileUrl('b'))];
    const second = await generateKimiMediaRequest(
      secondService,
      pair,
      rejectB,
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(secondService),
    );
    expect(second.type).toBe('done');
    await drainMediaMarkerWrites();
    expect(secondBodies.length).toBeGreaterThan(1);
    expect(secondBodies[0]).not.toContain('file-a');

    const thirdBodies: string[] = [];
    const uploadsBeforeThird = uploads;
    const thirdService = newResolver();
    const third = await generateKimiMediaRequest(
      thirdService,
      pair,
      async (input, init) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname.startsWith('/v1/files')) return rejectAllMedia(input, init);
        thirdBodies.push(await request.text());
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(thirdService),
    );
    expect(third.type).toBe('done');
    expect(thirdBodies).toHaveLength(1);
    expect(uploads).toBe(uploadsBeforeThird);
    expect(thirdBodies[0]).not.toContain('file-b');
    expect(thirdBodies[0]).not.toContain(bDataUrl);
  });

  it('applies the request media budget to restored blobref audio without re-reading dropped blobs', async () => {
    const blobs = blobStore();
    const firstRef = await plantBlob(blobs, Buffer.alloc(12 * 1024 * 1024, 1), 'audio/wav');
    const secondRef = await plantBlob(blobs, Buffer.alloc(6 * 1024 * 1024, 2), 'audio/wav');
    const oversizedRef = await plantBlob(blobs, Buffer.alloc(16 * 1024 * 1024, 3), 'audio/wav');
    const blobService = new AgentBlobServiceImpl(blobs, stubScopeContext);
    const loadSpy = vi.spyOn(blobService, 'loadParts');
    const events: Event2[] = [];
    const service = new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      {
        _serviceBrand: undefined,
        dispatch: async (event: Event2) => {
          events.push(event);
        },
      } as unknown as IEventDispatcher,
      stubScopeContext,
      localEnvironment,
      blobService,
    );
    const resolution = requester({ audioIn: true });
    const budgetText = { type: 'text', text: mediaPlaceholderText('audio', 'budget') };

    const pair = await resolveMedia(service, [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: firstRef } }] },
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: secondRef } }] },
    ], resolution);
    expect(pair[0]!.content).toEqual([budgetText]);
    expect(pair[1]!.content[0]!.type).toBe('audio_url');
    expect(events.filter((event) => event.type === 'warning')).toEqual([
      expect.objectContaining({ type: 'warning', code: 'media-budget-exceeded' }),
    ]);

    const loadsAfterFirst = loadSpy.mock.calls.length;
    const again = await resolveMedia(service, [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: firstRef } }] },
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: secondRef } }] },
    ], resolution);
    expect(again[0]!.content).toEqual([budgetText]);
    expect(loadSpy).toHaveBeenCalledTimes(loadsAfterFirst + 1);
    expect(loadSpy.mock.calls.at(-1)![0]).toEqual([{ type: 'audio_url', audioUrl: { url: secondRef } }]);

    const oversized = await resolveMedia(service, [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: oversizedRef } }] },
    ], resolution);
    expect(oversized[0]!.content).toEqual([budgetText]);
  });

  it('persists distinct content and tool_result fingerprints when both share a cached uploaded image', async () => {
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(new Map([['shared', { name: 'shared.png', bytes: PNG_BYTES }]])),
      blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const messages: Message[] = [
      imageMessage(buildKimiFileUrl('shared')),
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: 'ReadMediaFile', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: buildKimiFileUrl('shared') } }] },
    ];
    let uploads = 0;
    const firstBodies: string[] = [];
    const rejectWithMedia: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        uploads++;
        return Response.json({ id: 'file-shared', status: 'ready' });
      }
      if (pathname.startsWith('/v1/files/')) {
        return Response.json({ id: 'file-shared', status: 'ready' });
      }
      const body = await request.text();
      firstBodies.push(body);
      if (body.includes('file-shared') || body.includes(PNG_DATA_URL)) {
        return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
      }
      return mockCompletion();
    };

    const firstService = newResolver();
    const first = await generateKimiMediaRequest(
      firstService,
      messages,
      rejectWithMedia,
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(firstService),
    );
    expect(first.type).toBe('done');
    await drainMediaMarkerWrites();
    expect(uploads).toBe(1);
    expect(firstBodies.some((body) => body.includes(PNG_DATA_URL))).toBe(true);

    const secondBodies: string[] = [];
    const secondService = newResolver();
    const second = await generateKimiMediaRequest(
      secondService,
      messages,
      async (input, init) => {
        const req = new Request(input, init);
        if (new URL(req.url).pathname.startsWith('/v1/files')) {
          throw new Error(`unexpected upload/probe: ${req.url}`);
        }
        secondBodies.push(await req.text());
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(secondService),
    );
    expect(second.type).toBe('done');
    expect(secondBodies).toHaveLength(1);
    expect(secondBodies[0]).not.toContain('file-shared');
    expect(secondBodies[0]).not.toContain(PNG_DATA_URL);
  });

  it('checks abort before reading restored blobref media and cancels an in-flight blob read', async () => {
    const blobs = blobStore();
    const audioRef = await plantBlob(blobs, Buffer.alloc(8000, 1), 'audio/wav');
    const imageRef = await plantBlob(blobs, Buffer.concat([PNG_BYTES, Buffer.alloc(8000, 2)]), 'image/png');
    const resolution = requester({ audioIn: true });
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'audio_url', audioUrl: { url: audioRef } }] },
      imageMessage(imageRef),
    ];
    const service = serviceWith(blobs);
    const getSpy = vi.spyOn(blobs, 'get');
    const streamSpy = vi.spyOn(blobs, 'getStream');

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(resolveMedia(service, messages, resolution, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(getSpy).not.toHaveBeenCalled();
    expect(streamSpy).not.toHaveBeenCalled();

    let streamStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      streamStarted = resolve;
    });
    let releaseStream!: () => void;
    const holdStream = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    let streamClosed = false;
    const gatedBlobs: IBlobStore = {
      ...blobs,
      getStream: async function* (scope, key) {
        const bytes = await blobs.get(scope, key);
        if (bytes === undefined) return;
        try {
          yield bytes.subarray(0, 4);
          streamStarted();
          await holdStream;
          yield bytes.subarray(4);
        } finally {
          streamClosed = true;
        }
      },
    };
    const controller = new AbortController();
    const pending = resolveMedia(serviceWith(gatedBlobs), messages, resolution, controller.signal);
    const rejection = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await started;
    controller.abort();
    await rejection;
    releaseStream();
    await vi.waitFor(() => {
      expect(streamClosed).toBe(true);
    });
  });

  it('applies persisted rejection sub-cohorts when later requests add media while keeping occurrence counts', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const aBytes = PNG_BYTES;
    const bBytes = Buffer.concat([PNG_BYTES, Buffer.from([1])]);
    const cBytes = Buffer.concat([PNG_BYTES, Buffer.from([2])]);
    const aUrl = `data:image/png;base64,${aBytes.toString('base64')}`;
    const bUrl = `data:image/png;base64,${bBytes.toString('base64')}`;
    const cUrl = `data:image/png;base64,${cBytes.toString('base64')}`;
    const stripped = { type: 'text', text: mediaPlaceholderText('image', 'stripped') };

    await serviceWith(blobs).persistRejectedMedia([imageMessage(aUrl), imageMessage(bUrl)], resolution.model);
    const expanded = await resolveMedia(
      serviceWith(blobs),
      [imageMessage(aUrl), imageMessage(bUrl), imageMessage(cUrl)],
      resolution,
    );
    expect(expanded[0]!.content[0]).toEqual(stripped);
    expect(expanded[1]!.content[0]).toEqual(stripped);
    expect(expanded[2]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: cUrl } });

    const duplicateBlobs = blobStore();
    await serviceWith(duplicateBlobs).persistRejectedMedia([imageMessage(aUrl), imageMessage(aUrl)], resolution.model);
    const fewerOccurrences = await resolveMedia(
      serviceWith(duplicateBlobs),
      [imageMessage(aUrl), imageMessage(bUrl)],
      resolution,
    );
    expect(fewerOccurrences[0]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: aUrl } });
    expect(fewerOccurrences[1]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: bUrl } });

    const supersetOccurrences = await resolveMedia(
      serviceWith(duplicateBlobs),
      [imageMessage(aUrl), imageMessage(bUrl), imageMessage(aUrl)],
      resolution,
    );
    expect(supersetOccurrences[0]!.content[0]).toEqual(stripped);
    expect(supersetOccurrences[1]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: bUrl } });
    expect(supersetOccurrences[2]!.content[0]).toEqual(stripped);

    const extraDuplicate = await resolveMedia(
      serviceWith(duplicateBlobs),
      [imageMessage(aUrl), imageMessage(aUrl), imageMessage(cUrl), imageMessage(aUrl)],
      resolution,
    );
    expect(extraDuplicate[0]!.content[0]).toEqual(stripped);
    expect(extraDuplicate[1]!.content[0]).toEqual(stripped);
    expect(extraDuplicate[2]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: cUrl } });
    expect(extraDuplicate[3]!.content[0]).toEqual({ type: 'image_url', imageUrl: { url: aUrl } });
  });

  it('merges overlapping rejection sub-cohorts by fingerprint occurrence union instead of summing', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const aUrl = PNG_DATA_URL;
    const bUrl = `data:image/png;base64,${Buffer.concat([PNG_BYTES, Buffer.from([1])]).toString('base64')}`;
    const cUrl = `data:image/png;base64,${Buffer.concat([PNG_BYTES, Buffer.from([2])]).toString('base64')}`;
    const stripped = { type: 'text', text: mediaPlaceholderText('image', 'stripped') };
    const writer = serviceWith(blobs);
    await writer.persistRejectedMedia([imageMessage(aUrl), imageMessage(bUrl)], resolution.model);
    await writer.persistRejectedMedia([imageMessage(aUrl), imageMessage(cUrl)], resolution.model);

    const out = await resolveMedia(
      serviceWith(blobs),
      [imageMessage(aUrl), imageMessage(aUrl), imageMessage(bUrl), imageMessage(cUrl)],
      resolution,
    );
    expect(out.flatMap((message) => message.content)).toEqual([
      stripped,
      { type: 'image_url', imageUrl: { url: aUrl } },
      stripped,
      stripped,
    ]);
  });

  it('omits a known rejected pair on the first attempt after a third image is added', async () => {
    const blobs = blobStore();
    const bBytes = Buffer.concat([PNG_BYTES, Buffer.from([1])]);
    const cBytes = Buffer.concat([PNG_BYTES, Buffer.from([2])]);
    const bDataUrl = `data:image/png;base64,${bBytes.toString('base64')}`;
    const cDataUrl = `data:image/png;base64,${cBytes.toString('base64')}`;
    const files = new Map([
      ['a', { name: 'a.png', bytes: PNG_BYTES }],
      ['b', { name: 'b.png', bytes: bBytes }],
      ['c', { name: 'c.png', bytes: cBytes }],
    ]);
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const isFileRoute = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      new URL(new Request(input, init).url).pathname.startsWith('/v1/files');
    const answerUploadOrProbe = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') {
        const name = multipartFilename(await request.text());
        return Response.json({ id: `file-${name}`, status: 'ready' });
      }
      return Response.json({ id: pathname.slice('/v1/files/'.length), status: 'ready' });
    };

    const firstService = newResolver();
    const first = await generateKimiMediaRequest(
      firstService,
      [imageMessage(buildKimiFileUrl('a')), imageMessage(buildKimiFileUrl('b'))],
      async (input, init) => {
        if (isFileRoute(input, init)) return answerUploadOrProbe(input, init);
        const body = await new Request(input, init).text();
        if (body.includes('file-a.png') || body.includes(PNG_DATA_URL) || body.includes(bDataUrl)) {
          return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
        }
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(firstService),
    );
    expect(first.type).toBe('done');
    await drainMediaMarkerWrites();

    const secondBodies: string[] = [];
    const secondService = newResolver();
    const second = await generateKimiMediaRequest(
      secondService,
      [imageMessage(buildKimiFileUrl('a')), imageMessage(buildKimiFileUrl('b')), imageMessage(buildKimiFileUrl('c'))],
      async (input, init) => {
        if (isFileRoute(input, init)) return answerUploadOrProbe(input, init);
        const body = await new Request(input, init).text();
        secondBodies.push(body);
        if (body.includes('file-a.png') || body.includes(PNG_DATA_URL) || body.includes(bDataUrl)) {
          return Response.json({ error: { message: 'Invalid request Error', type: 'invalid_request_error' } }, { status: 400 });
        }
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(secondService),
    );
    expect(second.type).toBe('done');
    expect(secondBodies).toHaveLength(1);
    expect(secondBodies[0]).toContain('file-c.png');
    expect(secondBodies[0]).not.toContain(cDataUrl);
  });

  it('persists rejections when only the raw provider param identifies the rejected media field', async () => {
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(new Map([['a', { name: 'a.png', bytes: PNG_BYTES }]])),
      blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext),
    );
    const rejectRawParam: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/v1/files') return Response.json({ id: 'file-a', status: 'ready' });
      if (pathname.startsWith('/v1/files/')) return Response.json({ id: 'file-a', status: 'ready' });
      const body = await request.text();
      if (body.includes('file-a') || body.includes(PNG_DATA_URL)) {
        return Response.json({
          error: {
            message: 'Unsupported parameter',
            type: 'invalid_request_error',
            param: 'messages[0].content[0].image_url',
          },
        }, { status: 400 });
      }
      return mockCompletion();
    };

    const firstService = newResolver();
    const first = await generateKimiMediaRequest(
      firstService,
      [imageMessage(buildKimiFileUrl('a'))],
      rejectRawParam,
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(firstService),
    );
    expect(first.type).toBe('done');
    await drainMediaMarkerWrites();

    const secondBodies: string[] = [];
    const secondService = newResolver();
    const second = await generateKimiMediaRequest(
      secondService,
      [imageMessage(buildKimiFileUrl('a'))],
      async (input, init) => {
        const req = new Request(input, init);
        if (new URL(req.url).pathname.startsWith('/v1/files')) {
          throw new Error(`unexpected upload/probe: ${req.url}`);
        }
        secondBodies.push(await req.text());
        return mockCompletion();
      },
      'YOUR_API_KEY',
      false,
      10,
      'stub',
      createRequestObserver(secondService),
    );
    expect(second.type).toBe('done');
    expect(secondBodies).toHaveLength(1);
    expect(secondBodies[0]).not.toContain('file-a');
    expect(secondBodies[0]).not.toContain(PNG_DATA_URL);
    expect(secondBodies[0]).toContain(mediaPlaceholderText('image', 'stripped'));
  });

  it('drains only the owning resolver marker writes from drainMarkerWrites', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    let releasePut!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    const gatedBlobs: IBlobStore = {
      ...blobs,
      put: async (scope, key, bytes) => {
        if (scope === 'media-rejected-cache') {
          markStarted();
          await gate;
        }
        await blobs.put(scope, key, bytes);
      },
    };
    const slow = serviceWith(gatedBlobs);
    const idle = serviceWith(blobs);
    const pending = slow.persistRejectedMedia([imageMessage(PNG_DATA_URL)], resolution.model);
    await started;

    await idle.drainMarkerWrites();
    let globalDrained = false;
    const globalDrain = drainMediaMarkerWrites().then(() => {
      globalDrained = true;
    });
    await Promise.resolve();
    expect(globalDrained).toBe(false);

    releasePut();
    await pending;
    await slow.drainMarkerWrites();
    await globalDrain;
    expect(globalDrained).toBe(true);
  });

  it('picks up rejection markers written by another resolver after an earlier miss', async () => {
    const blobs = blobStore();
    const resolution = requester({});
    const live = serviceWith(blobs);
    const before = await resolveMedia(live, [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(before)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });

    await serviceWith(blobs).persistRejectedMedia([imageMessage(PNG_DATA_URL)], resolution.model);

    const after = await resolveMedia(live, [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(after)).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });
  });

  it('persists rejection markers under cross-platform filename-safe keys', async () => {
    const blobs = blobStore();
    const windowsSafeBlobs: IBlobStore = {
      ...blobs,
      put: async (scope, key, bytes) => {
        if (/[<>:"/\\|?*]/.test(key)) throw new Error(`illegal filename key: ${key}`);
        await blobs.put(scope, key, bytes);
      },
    };
    const resolution = requester({});
    await serviceWith(windowsSafeBlobs).persistRejectedMedia([imageMessage(PNG_DATA_URL)], resolution.model);
    const keys = await blobs.list('media-rejected-cache');
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]+$/);

    const restored = await resolveMedia(serviceWith(windowsSafeBlobs), [imageMessage(PNG_DATA_URL)], resolution);
    expect(firstPart(restored)).toEqual({ type: 'text', text: mediaPlaceholderText('image', 'stripped') });
  });

  it('skips hydrating restored blobref images already dropped by the request media budget', async () => {
    const blobs = blobStore();
    const firstRef = await plantBlob(blobs, Buffer.concat([PNG_BYTES, Buffer.alloc(12 * 1024 * 1024, 1)]), 'image/png');
    const secondRef = await plantBlob(blobs, Buffer.concat([PNG_BYTES, Buffer.alloc(6 * 1024 * 1024, 2)]), 'image/png');
    const blobService = new AgentBlobServiceImpl(blobs, stubScopeContext);
    const loadSpy = vi.spyOn(blobService, 'loadParts');
    const service = new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      blobService,
    );
    const resolution = requester({});
    const budgetText = { type: 'text', text: mediaPlaceholderText('image', 'budget') };

    const first = await resolveMedia(service, [imageMessage(firstRef), imageMessage(secondRef)], resolution);
    expect(firstPart(first)).toEqual(budgetText);
    const loadsAfterFirst = loadSpy.mock.calls.length;

    const second = await resolveMedia(service, [imageMessage(firstRef), imageMessage(secondRef)], resolution);
    expect(firstPart(second)).toEqual(budgetText);
    expect(second[1]!.content[0]!.type).toBe('image_url');
    expect(loadSpy.mock.calls.slice(loadsAfterFirst)).toEqual([]);
  });

  it('reuses persisted upload ids for restored blobref media without re-hydrating blobs', async () => {
    const blobs = blobStore();
    const imageRef = await plantBlob(blobs, PNG_BYTES, 'image/png');
    const videoRef = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const uploadImage = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-cached'));
    const uploadVideo = vi.fn(async (): Promise<VideoURLPart> => msPart('vid-cached'));
    const first = serviceWith(blobs);
    expect(firstPart(await resolveMedia(first, [imageMessage(imageRef)], requester({ uploadImage })))).toEqual(msImagePart('img-cached'));
    expect(firstPart(await resolveMedia(first, [videoMessage(videoRef)], requester({ uploadVideo })))).toEqual(msPart('vid-cached'));

    await blobs.delete('blobs', imageRef.slice('blobref:image/png;'.length));
    await blobs.delete('blobs', videoRef.slice('blobref:video/mp4;'.length));
    const blobService = new AgentBlobServiceImpl(blobs, stubScopeContext);
    const loadSpy = vi.spyOn(blobService, 'loadParts');
    const cold = new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      blobService,
    );
    const failImage = vi.fn(async (): Promise<ImageURLPart> => {
      throw new Error('unexpected image upload');
    });
    const failVideo = vi.fn(async (): Promise<VideoURLPart> => {
      throw new Error('unexpected video upload');
    });
    expect(firstPart(await resolveMedia(cold, [imageMessage(imageRef)], requester({ uploadImage: failImage })))).toEqual(msImagePart('img-cached'));
    expect(firstPart(await resolveMedia(cold, [videoMessage(videoRef)], requester({ uploadVideo: failVideo })))).toEqual(msPart('vid-cached'));
    expect(loadSpy).not.toHaveBeenCalled();
  });

  it('skips re-hydrating restored blobref media already cached by the live resolver', async () => {
    const blobs = blobStore();
    const imageRef = await plantBlob(blobs, PNG_BYTES, 'image/png');
    const videoRef = await plantBlob(blobs, MP4_MAGIC_BYTES, 'video/mp4');
    const blobService = new AgentBlobServiceImpl(blobs, stubScopeContext);
    const loadSpy = vi.spyOn(blobService, 'loadParts');
    const service = new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      telemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      blobService,
    );
    const inlineVideo = { type: 'video_url', videoUrl: { url: `data:video/mp4;base64,${MP4_MAGIC_BYTES.toString('base64')}` } };
    const uploadImage = vi.fn(async (): Promise<ImageURLPart> => msImagePart('live-img'));
    const inlineImageReq = requester({});
    const inlineVideoReq = requester({ protocol: 'anthropic' });
    const uploadImageReq = requester({ uploadImage });

    expect(firstPart(await resolveMedia(service, [imageMessage(imageRef)], inlineImageReq))).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(firstPart(await resolveMedia(service, [videoMessage(videoRef)], inlineVideoReq))).toEqual(inlineVideo);
    expect(firstPart(await resolveMedia(service, [imageMessage(imageRef)], uploadImageReq))).toEqual(msImagePart('live-img'));
    expect(loadSpy).toHaveBeenCalledTimes(3);

    expect(firstPart(await resolveMedia(service, [imageMessage(imageRef)], inlineImageReq))).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
    expect(firstPart(await resolveMedia(service, [videoMessage(videoRef)], inlineVideoReq))).toEqual(inlineVideo);
    expect(firstPart(await resolveMedia(service, [imageMessage(imageRef)], uploadImageReq))).toEqual(msImagePart('live-img'));
    expect(loadSpy).toHaveBeenCalledTimes(3);
    expect(uploadImage).toHaveBeenCalledTimes(1);
  });
});

describe('registerAgentMediaTools', () => {
  const tools = [
    { name: 'Read', description: 'read', parameters: {} },
    { name: 'ReadMediaFile', description: 'read media', parameters: {} },
  ];

  async function resolveTools(
    capability: { image_in: boolean; video_in: boolean },
    messages: readonly Message[],
  ): Promise<LlmRequest> {
    const policy = createPolicyRegistry();
    registerAgentMediaTools(policy);
    const request = {
      model: { spec: { capability } },
      profile: { systemPrompt: '', tools },
      content: { messages },
    } as unknown as LlmRequest;
    return policy.resolvers[0]!.resolve(request, {
      signal: new AbortController().signal,
      report: vi.fn(),
      appliedRecoveries: [],
    });
  }

  it('leaves the tool baseline untouched for vision models', async () => {
    const out = await resolveTools({ image_in: true, video_in: true }, []);
    expect(out.profile?.tools).toBe(tools);
  });

  it('hides Read and ReadMediaFile media results for non-vision models while keeping text Read results', async () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'reading files' }],
        toolCalls: [
          { type: 'function', id: 'call_img', name: 'Read', arguments: '{"path":"/tmp/a.png"}' },
          { type: 'function', id: 'call_txt', name: 'Read', arguments: '{"path":"/tmp/b.md"}' },
          { type: 'function', id: 'call_vid', name: 'ReadMediaFile', arguments: '{"path":"/tmp/c.mp4"}' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_img',
        content: [
          { type: 'text', text: '<image path="/tmp/a.png">' },
          { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
          { type: 'text', text: '</image>' },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_txt',
        content: [{ type: 'text', text: '1\t<image path="/tmp/not-media.png">' }],
      },
      {
        role: 'tool',
        toolCallId: 'call_vid',
        content: [
          { type: 'text', text: '<video path="/tmp/c.mp4">' },
          { type: 'video_url', videoUrl: { url: 'data:video/mp4;base64,AAAA' } },
          { type: 'text', text: '</video>' },
        ],
      },
    ];
    const out = await resolveTools({ image_in: false, video_in: false }, messages);
    expect(out.profile?.tools).toEqual([tools[0]]);
    expect(out.profile?.tools?.[0]).toBe(tools[0]);
    expect(out.content.messages).toEqual([
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'reading files' }],
        toolCalls: [
          { type: 'function', id: 'call_txt', name: 'Read', arguments: '{"path":"/tmp/b.md"}' },
        ],
      },
      {
        role: 'user',
        content: [{
          type: 'text',
          text:
            '[image omitted: a Read tool result was hidden because the current model does not support image input; ' +
            'use a model with image input capability to view it]\n<image path="/tmp/a.png"></image>',
        }],
      },
      messages[2],
      {
        role: 'user',
        content: [{
          type: 'text',
          text:
            '[video omitted: a ReadMediaFile tool result was hidden because the current model does not support video input; ' +
            'use a model with video input capability to view it]\n<video path="/tmp/c.mp4"></video>',
        }],
      },
    ]);
  });
});
