import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createFakeModel, httpError, say, type FileHandlers, type Step } from '@moonshot-ai/testkit/model';
import { slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { Jimp } from 'jimp';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { ScopeActivation } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';
import { createScopedTestHost, createServices, stubPair, type ScopedTestServices } from '#/_base/di/test';
import type { Event2 } from '#/app/event/event2';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { AgentBlobServiceImpl } from '#/agent/blob/agentBlobServiceImpl';
import { renderToolResultForModel, shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import { registerAgentMediaPolicy, registerAgentMediaTools } from '#/agent/loop/mediaPolicy';
import { createStructureResolver } from '@moonshot-ai/core/llm/policy/structure';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { buildDaemonFileUrl, parseDaemonFileUrl } from '#/features/media/mediaRef';
import { sniffImageDimensions } from '#/features/media/file-type';
import { IAgentMediaResolverService } from '#/features/media/mediaResolver';
import { IImageLimitsService } from '#/features/media/imageLimits';
import { mcpResultToToolResultData } from '#/features/mcp/agent/output';
import type { ImageUploader, VideoUploader } from '#/features/providerCatalog/catalog/model/media';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { MediaUploadFailedError, type LlmFiles, type LlmCredentialProvider, type LlmRequest, type LlmRequestAttributes } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequester } from '@moonshot-ai/core/llm/requester';
import { streamLlmRequest } from '@moonshot-ai/core/llm/stream';
import { AgentMediaResolverService, mediaResolvedKey } from '#/features/media/mediaResolverService';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { SessionMediaStoreService } from '#/features/media/sessionMediaStoreService';
import { IAgentScopeContext, makeAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { Event } from '#/_base/event';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { type GetResult, IFileService } from '#/features/files/app/fileService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { ContentPart, ImageURLPart, Message, VideoURLPart } from '@moonshot-ai/core/llm/message';
import type { LlmOutcome, LlmRunEvent } from '@moonshot-ai/core/llm/response';
import type { Protocol } from '#/features/providerCatalog/catalog/protocol/protocol';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';

import { registerStateServices } from '../../state/stubs';
import { mp4WithDuration, stubImageLimits } from './stubs';
import { createStaticCredentialProvider } from '#human/credentials/credentials';
import { ImageUploadUnsupportedError } from '#/features/providerCatalog/catalog/errors';
import { ProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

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
    getStream: async function* () {},
    has: async (scope, key) => data.has(`${scope}/${key}`),
    delete: async (scope, key) => {
      data.delete(`${scope}/${key}`);
    },
    list: async () => [],
  };
}

const telemetry = { track2: () => {} } as unknown as ITelemetryService;

const stubDispatcher = {
  _serviceBrand: undefined,
  dispatch: async () => {},
} as unknown as IEventDispatcher;

const stubScopeContext = makeAgentScopeContext({ agentId: 'main', agentScope: '' });

const stubSessionContext = makeSessionContext({
  sessionId: 's',
  workspaceId: 'w',
  sessionDir: '/nonexistent-session',
  sessionScope: 'sessions/w/s',
  cwd: '/workspace',
});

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
      name: 'stub',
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

async function generateKimiMediaRequest(
  service: IAgentMediaResolverService,
  messages: readonly Message[],
  fetch: typeof globalThis.fetch,
  apiKey = 'YOUR_API_KEY',
  infiniteRetry = false,
): Promise<LlmOutcome> {
  const { model } = requester({
    providerType: 'kimi',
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
  const events: LlmRunEvent[] = [];
  for await (const event of streamLlmRequest(
    routed.request({
      profile: { systemPrompt: '' },
      content: { messages },
      policy: {
        ...policy.asPolicy(),
        retry: { infiniteRetry },
      },
    }),
    { signal: new AbortController().signal },
  )) {
    events.push(event);
  }
  const ended = events.findLast((event) => event.type === 'llm.ended');
  if (ended === undefined || ended.type !== 'llm.ended') throw new Error('missing llm.ended');
  return ended.outcome;
}

function mediaModel(steps: Step[], files?: FileHandlers) {
  const model = createFakeModel({ roleOf: () => 'main', files });
  model.script(...steps);
  onTestFinished(async () => {
    try {
      model.verify();
      for (const request of model.requests()) expect(request.path).toBe('/v1/chat/completions');
    } finally {
      await model.close();
    }
  });
  return model;
}

const done = say('Done.');
const imageError = (message = 'Invalid request Error') => httpError(400, { type: 'invalid_request_error', message });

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
  blobs: IBlobStore = blobStore(),
  imageLimits: IImageLimitsService = stubImageLimits(),
  sessionContext: ISessionContext = stubSessionContext,
): IAgentMediaResolverService {
  const ix = createServices(disposables, {
    base: [registerStateServices],
    additionalServices: (reg) => {
      reg.defineInstance(IFileService, fileService(files));
      reg.defineInstance(IBlobStore, blobs);
      reg.define(IAgentBlobService, AgentBlobServiceImpl);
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
      reg.defineInstance(IImageLimitsService, imageLimits);
      reg.defineInstance(ISessionContext, sessionContext);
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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));

    const upload1 = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-1'));
    await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext), stubImageLimits(), stubSessionContext),
      [message],
      requester({ uploadVideo: upload1 }),
    );

    const upload2 = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-2'));
    const out = await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext), stubImageLimits(), stubSessionContext),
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
      [videoMessage(buildDaemonFileUrl(fileId))],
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
      resolveMedia(res, [videoMessage(buildDaemonFileUrl(FILE_ID))], requester({ uploadVideo: upload })),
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
      [videoMessage(buildDaemonFileUrl(FILE_ID))],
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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
    const req = requester({ uploadVideo: upload });

    const failed = await resolveMedia(res, [message], req);
    expect(firstPart(failed)).toEqual({
      type: 'text',
      text: `[video omitted: uploading it to the model service failed, so you cannot see the video.]\n<video path="${canonical}"></video>`,
    });

    const retried = await resolveMedia(res, [message], req);
    expect(retried[0]!.content).toEqual([
      { type: 'text', text: `<video path="${canonical}">` },
      msPart('prov-1'),
      { type: 'text', text: '</video>' },
    ]);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  describe('when the upload does not go through', () => {
    const FAILURES = {
      'the service cannot read the file': new MediaUploadFailedError('Kimi file upload failed: parsing failed'),
      'the file is empty': Object.assign(new Error('Empty files cannot be uploaded.'), { status: 400 }),
      'the file is too large': Object.assign(new Error('Request Entity Too Large'), { status: 413 }),
      'the account holds too many files': Object.assign(new Error('400 Too many uploaded files'), { status: 400 }),
      'the service is out of order': Object.assign(new Error('Internal error'), { status: 500 }),
      'too many requests were sent': Object.assign(new Error('Rate limited'), { status: 429 }),
      'the connection is lost': new Error('socket closed'),
    };
    const files = new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]);
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
    const failing = (error: Error) =>
      vi.fn(async (): Promise<VideoURLPart> => {
        throw error;
      });
    const resolveIn = (res: IAgentMediaResolverService, req: TestMediaResolution, attributes: LlmRequestAttributes) =>
      res.resolve([message], req.requester.request({ content: { messages: [] }, attributes }));

    it.each(['the service cannot read the file', 'the file is empty', 'the file is too large'] as const)(
      'tells the user and the model once that a video was refused, and sends it again only in another session, when %s',
      async (reason) => {
        const canonical = await plantCanonical(FILE_ID, '.mp4', VIDEO_BYTES);
        const blobs = blobStore();
        const events: Event2[] = [];
        const upload = failing(FAILURES[reason]);
        const req = requester({ uploadVideo: upload });
        const open = (session = stubSessionContext) =>
          resolver(files, sessionDir, undefined, events, LOCAL_ENVIRONMENT_ID, blobs, undefined, session);

        const res = open();
        const first = await resolveIn(res, req, { kind: 'loop', turnId: 0 });
        const next = await resolveIn(res, req, { kind: 'loop', turnId: 1 });
        const reopened = await resolveIn(open(), req, { kind: 'loop', turnId: 2 });

        expect(firstPart(first)).toEqual({
          type: 'text',
          text: expect.stringMatching(/^\[video omitted: the model service did not accept this file, so you cannot see the video\./),
        });
        expect(firstPart(first)).toMatchObject({ text: expect.stringContaining(`<video path="${canonical}"></video>`) });
        expect(next).toEqual(first);
        expect(reopened).toEqual(first);
        expect(upload).toHaveBeenCalledTimes(1);
        const warning = expect.objectContaining({ type: 'warning', code: 'media-upload-refused', message: expect.stringContaining('clip.mp4') });
        expect(events).toEqual([warning]);

        const elsewhere = await resolveIn(open({ ...stubSessionContext, scope: () => 'another-session' }), req, { kind: 'loop', turnId: 0 });
        expect(elsewhere).toEqual(first);
        expect(upload).toHaveBeenCalledTimes(2);
        expect(events).toEqual([warning, warning]);
      },
    );

    it.each(['the account holds too many files', 'the service is out of order', 'too many requests were sent', 'the connection is lost'] as const)(
      'warns once in each turn and sends the video again with the next request when %s',
      async (reason) => {
        const events: Event2[] = [];
        const upload = failing(FAILURES[reason]);
        const req = requester({ uploadVideo: upload });
        const res = resolver(files, sessionDir, undefined, events);

        await resolveIn(res, req, { kind: 'loop', turnId: 0, step: 0 });
        await resolveIn(res, req, { kind: 'loop', turnId: 0, step: 1 });
        expect(events).toEqual([
          expect.objectContaining({ type: 'warning', code: 'media-upload-failed', message: expect.stringContaining('clip.mp4') }),
        ]);
        await resolveIn(res, req, { kind: 'loop', turnId: 1, step: 0 });
        expect(events).toHaveLength(2);

        upload.mockResolvedValue(msPart('prov-1'));
        const out = await resolveIn(res, req, { kind: 'loop', turnId: 1, step: 1 });
        expect(out[0]!.content).toContainEqual(msPart('prov-1'));
        expect(upload).toHaveBeenCalledTimes(4);
        expect(events).toHaveLength(2);
      },
    );

    it('uploads a video that an older version had marked as impossible to upload, since that version sent a .mov under its own name', async () => {
      const blobs = blobStore();
      const cacheKey = [FILE_ID, 'kimi', 'openai', '', 'no-key'].join('\0');
      await blobs.put('video-upload-cache', createHash('sha256').update(`inline-only\0${cacheKey}`).digest('hex'), new Uint8Array([1]));
      const upload = vi.fn(async () => msPart('prov-1'));

      const out = await resolveMedia(
        resolver(files, sessionDir, undefined, [], LOCAL_ENVIRONMENT_ID, blobs),
        [message],
        requester({ uploadVideo: upload }),
      );

      expect(out[0]!.content).toContainEqual(msPart('prov-1'));
      expect(upload).toHaveBeenCalledTimes(1);
    });

    it('sends the bytes in the request when the service cannot read the upload and the protocol takes them, but not a file that is too large', async () => {
      const events: Event2[] = [];
      const inline = await resolveMedia(
        resolver(files, sessionDir, undefined, events),
        [message],
        requester({ protocol: 'anthropic', uploadVideo: failing(FAILURES['the service cannot read the file']) }),
      );
      expect(firstPart(inline)).toMatchObject({ type: 'video_url', videoUrl: { url: expect.stringMatching(/^data:video\/mp4;base64,/) } });
      expect(events).toEqual([]);

      const large = await resolveMedia(
        resolver(files, sessionDir, undefined, events),
        [message],
        requester({ protocol: 'anthropic', uploadVideo: failing(FAILURES['the file is too large']) }),
      );
      expect(firstPart(large)).toMatchObject({ type: 'text', text: expect.stringContaining('did not accept this file') });
      expect(events).toHaveLength(1);
    });
  });

  it('emits an unavailable placeholder when a stale reference has no canonical copy', async () => {
    const out = await resolveMedia(resolver(new Map()), 
      [videoMessage(buildDaemonFileUrl('missing'))],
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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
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
      message: videoMessage(buildDaemonFileUrl(FILE_ID)),
      expected: msPart('prov-1'),
      uploads: 1,
    },
    {
      kind: 'image',
      bytes: PNG_BYTES,
      fileName: `${FILE_ID}.png`,
      message: imageMessage(buildDaemonFileUrl(FILE_ID)),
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
      imageUrl: { url: 'ms://provider-blob', id: 'provider-blob' },
    };
    const message = imageMessage(buildDaemonFileUrl(FILE_ID), tagPart, remotePart);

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
      stubImageLimits(),
      stubSessionContext,
    );

    await expect(
      resolveMedia(res, 
        [imageMessage(buildDaemonFileUrl(FILE_ID))],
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
    const message = imageMessage(buildDaemonFileUrl(fileId));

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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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
      url: buildDaemonFileUrl(FILE_ID),
      imageIn: false,
      expected: IMAGE_CAPABILITY_HINT,
    },
    {
      name: 'a bare stale reference has no canonical copy',
      files: new Map<string, { name: string; bytes: Buffer }>(),
      url: buildDaemonFileUrl('missing'),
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
      stubImageLimits(),
      stubSessionContext,
    );
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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
      stubImageLimits(),
      stubSessionContext,
    );
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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
      stubImageLimits({ readByteBudget: 16 * 1024 * 1024 }),
      stubSessionContext,
    );
    const req = requester({});

    const originalImage = (id: string): Message =>
      imageMessage(buildDaemonFileUrl(id, { budget: 'original' }));
    for (const id of ids.slice(0, 8)) {
      await resolveMedia(res, [originalImage(id)], req);
    }
    await resolveMedia(res, [originalImage('file_0')], req);
    await resolveMedia(res, [originalImage('file_8')], req);
    expect(counting.gets).toBe(9);

    await resolveMedia(res, [originalImage('file_0')], req);
    expect(counting.gets).toBe(9);
    await resolveMedia(res, [originalImage('file_1')], req);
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
        stubImageLimits(),
        stubSessionContext,
      );
      const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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

describe('AgentMediaResolverService remote image localization', () => {
  function diskStore(): SessionMediaStoreService {
    const storage = new FileStorageService(sessionDir);
    return new SessionMediaStoreService(
      makeSessionContext({ sessionId: 's', workspaceId: 'w', sessionDir, sessionScope: 'session', cwd: sessionDir }),
      storage,
      new JsonAtomicDocumentStore(storage),
    );
  }

  it('downloads an http(s) image once into SessionMediaStore and reuses the upload across turns', async () => {
    const remoteUrl = 'https://media.example.test/generated/pet.png';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'application/octet-stream' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const store = diskStore();
    const put = vi.spyOn(store, 'put');
    const res = resolver(new Map(), sessionDir, store);
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('remote-pet'));
    const req = requester({ uploadImage: upload });
    const message = imageMessage(remoteUrl);

    const [first, concurrent] = await Promise.all([
      resolveMedia(res, [message], req),
      resolveMedia(res, [message], req),
    ]);
    const second = await resolveMedia(res, [message], req);

    expect(first).toEqual(concurrent);
    expect(second).toEqual(first);
    expect(first[0]!.content).toEqual([
      { type: 'text', text: expect.stringMatching(/^<image name="pet\.png" path=".*\.png">$/) },
      msImagePart('remote-pet'),
      { type: 'text', text: '</image>' },
    ]);
    expect(JSON.stringify(first)).not.toContain(remoteUrl);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(2);
  });

  it('inlines a localized remote image when the provider has no upload endpoint', async () => {
    const remoteUrl = 'https://media.example.test/generated/pet.png';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(PNG_BYTES, { status: 200 })));
    const res = resolver(new Map(), sessionDir, diskStore());

    const out = await resolveMedia(res, [imageMessage(remoteUrl)], requester({}));

    expect(out[0]!.content).toEqual([
      { type: 'text', text: expect.stringMatching(/^<image name="pet\.png" path=".*\.png">$/) },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
    ]);
  });

  it('delivers an MCP resource_link image as an uploaded reference instead of a remote URL', async () => {
    const remoteUrl = 'https://media.example.test/canva/pet.png';
    const remoteFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(PNG_BYTES, { status: 200 }));
    vi.stubGlobal('fetch', remoteFetch);
    const store = diskStore();
    const res = resolver(new Map(), sessionDir, store);
    const toolName = 'mcp__canva__generate_image';
    const result = await mcpResultToToolResultData({
      isError: false,
      content: [{ type: 'resource_link', uri: remoteUrl, name: 'pet.png', mimeType: 'image/png' }],
    }, toolName, { attachmentStore: store, providerType: 'kimi' });
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Generate a pet photo.' }] },
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: toolName, arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: renderToolResultForModel(result) },
    ];
    const bodies: string[] = [];
    const model = mediaModel([done, done], {
      upload: () => ({ status: 200, body: { id: 'canva-pet' } }),
    });
    const providerFetch = model.fetch;

    const first = await generateKimiMediaRequest(res, messages, providerFetch);
    const second = await generateKimiMediaRequest(res, [...messages, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Done.' }],
      toolCalls: [],
    }], providerFetch);

    expect(first.type).toBe('done');
    expect(second.type).toBe('done');
    expect(remoteFetch).toHaveBeenCalledTimes(1);
    bodies.push(...model.requests().map((request) => request.rawBody));
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).toContain('ms://canva-pet');
      expect(body).not.toContain(remoteUrl);
    }
  });

  it.each([
    { name: 'HTTP 403', response: () => new Response('forbidden', { status: 403 }), reason: 'HTTP 403' },
    {
      name: 'an HTML viewer page',
      response: () => new Response('<!DOCTYPE html><html>viewer</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      reason: 'not an image',
    },
  ])('degrades $name to a text reference carrying the URL and keeps the request usable', async ({ response, reason }) => {
    const remoteUrl = 'https://media.example.test/canva/pet.png';
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => response()));
    const res = resolver(new Map(), sessionDir, diskStore());
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Get the image.' }] },
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: 'get_image', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: remoteUrl } }] },
    ];
    const rejectsRemoteImage: Step = ({ rawBody }) => rawBody.includes(remoteUrl) && rawBody.includes('image_url')
      ? httpError(422, { message: 'media could not be downloaded' })
      : done;
    const model = mediaModel([rejectsRemoteImage, rejectsRemoteImage]);
    const first = await generateKimiMediaRequest(res, messages, model.fetch);
    const second = await generateKimiMediaRequest(res, messages, model.fetch);
    const bodies = model.requests().map((request) => request.rawBody);

    expect(first.type).toBe('done');
    expect(second.type).toBe('done');
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body).not.toContain('image_url');
      expect(body).toContain('remote image could not be downloaded');
      expect(body).toContain(reason);
      expect(body).toContain('https://media.example.test/canva/pet.png');
    }
  });

  it('skips downloading entirely when the model has no image_in capability', async () => {
    const remoteUrl = 'https://media.example.test/canva/pet.png';
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const res = resolver(new Map(), sessionDir, diskStore());

    const out = await resolveMedia(res, [imageMessage(remoteUrl)], requester({ imageIn: false }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(firstPart(out)).toEqual({
      type: 'text',
      text: `[image omitted: the current model does not support image input; use a model with image input capability or convert the file to text; source: "${remoteUrl}"]`,
    });
  });

  it('propagates caller cancellation without poisoning the shared download cache', async () => {
    const remoteUrl = 'https://media.example.test/canva/pet.png';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      await gate;
      return new Response(PNG_BYTES, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const res = resolver(new Map(), sessionDir, diskStore());
    const controller = new AbortController();
    const req = requester({});
    const cancelled = resolveMedia(res, [imageMessage(remoteUrl)], req, controller.signal);
    controller.abort();

    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    release();
    const retried = await resolveMedia(res, [imageMessage(remoteUrl)], req);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(retried[0]!.content[1]).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });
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
    const result = await mcpResultToToolResultData({
      isError: false,
      content: [{ type: 'image', mimeType: 'image/png', data: screenshot.toString('base64') }],
    }, toolName, { attachmentStore: mediaStore, providerType: 'kimi' });
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'Take a screenshot.' }] },
      { role: 'assistant', content: [], toolCalls: [{ type: 'function', id: 'call_1', name: toolName, arguments: '{}' }] },
      { role: 'tool', toolCallId: 'call_1', content: renderToolResultForModel(result) },
    ];
    const requests: Request[] = [];
    const provider = mediaModel([done, done], {
      upload: () => ({ status: 200, body: { id: 'uploaded-screenshot' } }),
    });
    const mockFetch: typeof fetch = async (input, init) => {
      const httpRequest = new Request(input, init);
      expect(httpRequest.method).toBe('POST');
      requests.push(httpRequest.clone());
      return provider.fetch(httpRequest);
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
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(['/v1/files', '/v1/chat/completions', '/v1/chat/completions']);
    const form = await requests[0]!.formData();
    const image = form.get('file');
    expect(form.get('purpose')).toBe('image');
    expect(image).toBeInstanceOf(File);
    if (!(image instanceof File)) throw new Error('Expected a multipart image file');
    expect(image.type).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(screenshot);
    for (const { rawBody: body } of provider.requests()) {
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

  it('replaces only confirmed failed image uploads and retries a repeated 400 once', async () => {
    const badImageIds = ['status-error', 'extract-error'];
    const files = new Map(['ready', ...badImageIds].map((id) => [id, { name: `${id}.png`, bytes: PNG_BYTES }]));
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits(),
      stubSessionContext,
    );
    const service = newResolver();
    const messages = [
      ...['ready', ...badImageIds, 'status-error'].map((id) => imageMessage(buildDaemonFileUrl(id))),
      imageMessage('ms://no-local-origin'),
    ];
    const uploads: string[] = [];
    const checks: string[] = [];
    const model = mediaModel([done, imageError(), imageError(), done, done], {
      upload({ filename }) {
        const id = filename.replace(/\.png$/, '');
        uploads.push(id);
        return { status: 200, body: { id, status: 'ready' } };
      },
      read(id) {
        checks.push(id);
        if (id === 'status-error') return { status: 200, body: { id, status: 'error' } };
        if (id === 'extract-error') return { status: 200, body: { id, status: 'ready', extract_status: 'error' } };
        return { status: 200, body: { id, status: 'ready' } };
      },
    });
    const mockFetch = model.fetch;

    const first = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(first.type).toBe('done');
    expect(checks).toEqual([]);
    expect(uploads).toEqual(['ready', ...badImageIds]);
    for (const id of ['ready', ...badImageIds]) expect(model.request(0).rawBody).toContain(`ms://${id}`);

    const failed = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(failed).toMatchObject({ type: 'failed', error: { message: 'Invalid request Error' } });
    expect(model.requests()).toHaveLength(3);
    expect(checks.toSorted()).toEqual(['extract-error', 'ready', 'status-error']);
    expect(model.request(2).rawBody).toContain('ms://ready');
    expect(model.request(2).rawBody.split(PNG_DATA_URL)).toHaveLength(4);
    for (const id of badImageIds) expect(model.request(2).rawBody).not.toContain(`ms://${id}`);

    model.expectCacheBreak('Recovered image references are sent inline', { at: 'history', keepsBefore: 'ms://ready' });
    const recovered = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(recovered.type).toBe('done');
    expect(model.request(3).rawBody).toContain('ms://no-local-origin');
    expect(model.request(3).rawBody).toContain('ms://ready');
    expect(model.request(3).rawBody.split(PNG_DATA_URL)).toHaveLength(4);
    for (const id of badImageIds) expect(model.request(3).rawBody).not.toContain(`ms://${id}`);
    expect(uploads).toEqual(['ready', ...badImageIds]);
    expect(checks).toHaveLength(3);

    model.expectCacheBreak('A different account uploads the images again', { at: 'history' });
    await generateKimiMediaRequest(service, messages, mockFetch, 'ANOTHER_API_KEY');
    expect(uploads).toEqual(['ready', ...badImageIds, 'ready', ...badImageIds]);
  });

  it('preserves the original error and upload cache when file checks are inconclusive', async () => {
    const ids = ['pending', 'unauthorized', 'connection-failed'];
    const files = new Map(ids.map((id) => [id, { name: `${id}.png`, bytes: PNG_BYTES }]));
    const service = resolver(files);
    const messages = ids.map((id) => imageMessage(buildDaemonFileUrl(id)));
    const checks: string[] = [];
    const uploads: string[] = [];
    const explicitImageError = 'Invalid request: failed to validate image_url content: blob ID example does not exist';
    const rejected = imageError(explicitImageError);
    const model = mediaModel([imageError('Unsupported sampling option'), rejected, rejected, rejected, done], {
      upload({ filename }) {
        const id = filename.replace(/\.png$/, '');
        uploads.push(id);
        return { status: 200, body: { id } };
      },
      read(id) {
        checks.push(id);
        if (id === 'unauthorized') return { status: 401, body: { status: 'error' } };
        if (id === 'connection-failed') return { disconnect: true };
        return { status: 200, body: { id, extract_status: 'pending' } };
      },
    });
    const mockFetch = model.fetch;

    const unrelated = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(unrelated).toMatchObject({ type: 'failed', error: { message: 'Unsupported sampling option' } });
    expect(checks).toHaveLength(0);
    const inconclusive = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(inconclusive).toMatchObject({ type: 'failed', error: { message: explicitImageError } });
    expect(checks.toSorted()).toEqual([...ids].toSorted());
    const retried = await generateKimiMediaRequest(service, messages, mockFetch, 'YOUR_API_KEY', true);
    expect(retried.type).toBe('done');
    expect(uploads).toEqual(ids);
    expect(checks.toSorted()).toEqual([...ids, ...ids].toSorted());
    expect(model.requests().map((request) => request.rawBody)).toEqual(Array.from({ length: 5 }, () => model.request(0).rawBody));
    for (const id of ids) expect(model.request(2).rawBody).toContain(`ms://${id}`);
  });

  it('does not upload an image again after its upload response reports a definitive failure', async () => {
    const files = new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits(),
      stubSessionContext,
    );
    const service = newResolver();
    const calls: string[] = [];
    const model = mediaModel([done, done, done], {
      upload: () => ({ status: 200, body: { id: 'failed-image', status: 'error', extract_status: 'pending' } }),
    });
    const mockFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      calls.push(`${request.method} ${pathname}`);
      return model.fetch(request);
    };
    const messages = [imageMessage(buildDaemonFileUrl(FILE_ID))];
    await generateKimiMediaRequest(service, messages, mockFetch);
    await generateKimiMediaRequest(service, messages, mockFetch);
    await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    for (const request of model.requests()) expect(request.rawBody).toContain(PNG_DATA_URL);
    expect(calls).toEqual([
      'POST /v1/files',
      'POST /v1/chat/completions',
      'POST /v1/chat/completions',
      'POST /v1/chat/completions',
    ]);
  });

  it('uploads each image at most once when the files endpoint returns 404', async () => {
    const ids = ['shot_1', 'shot_2'];
    const service = resolver(new Map(ids.map((id) => [id, { name: `${id}.png`, bytes: PNG_BYTES }])));
    const uploads: number[] = [];
    let uploadCount = 0;
    const model = mediaModel([done, done, done], {
      upload() {
        uploadCount++;
        return { status: 404, body: { error: 'url.not_found' } };
      },
    });
    const mockFetch = model.fetch;
    const messages: Message[] = [];
    for (const id of [...ids, undefined]) {
      if (id !== undefined) {
        const url = buildDaemonFileUrl(id);
        messages.push({
          role: 'user',
          content: [{ type: 'image_url', imageUrl: { url } }, { type: 'image_url', imageUrl: { url } }],
        });
      }
      const before = uploadCount;
      expect((await generateKimiMediaRequest(service, messages, mockFetch)).type).toBe('done');
      uploads.push(uploadCount - before);
    }
    for (const request of model.requests()) expect(request.rawBody).toContain(PNG_DATA_URL);
    expect(uploads).toEqual([1, 1, 0]);
  });

  it('recovers a failed uploaded video reference through the same mechanism', async () => {
    const files = new Map([[FILE_ID, { name: 'clip.mp4', bytes: VIDEO_BYTES }]]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits(),
      stubSessionContext,
    );
    const service = newResolver();
    const messages = [videoMessage(buildDaemonFileUrl(FILE_ID))];
    const uploads: string[] = [];
    const checks: string[] = [];
    const model = mediaModel([imageError(), done, done], {
      upload({ filename }) {
        uploads.push(filename);
        return { status: 200, body: { id: 'video-1', status: 'ready' } };
      },
      read(id) {
        checks.push(id);
        return { status: 200, body: { id, status: 'error' } };
      },
    });
    const mockFetch = model.fetch;

    const recovered = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(recovered.type).toBe('done');
    expect(uploads).toEqual(['clip.mp4']);
    expect(checks).toEqual(['video-1']);
    expect(model.request(0).rawBody).toContain('ms://video-1');
    expect(model.request(1).rawBody).not.toContain('ms://video-1');
    expect(model.request(1).rawBody).toContain(VIDEO_UNAVAILABLE_TEXT);

    const persisted = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(persisted.type).toBe('done');
    expect(uploads).toEqual(['clip.mp4']);
    expect(checks).toEqual(['video-1']);
    expect(model.request(2).rawBody).not.toContain('ms://video-1');
    expect(model.request(2).rawBody).toContain(VIDEO_UNAVAILABLE_TEXT);
  });

  it('recovers uploaded image and video references when the file status check returns 404', async () => {
    const files = new Map([
      ['img', { name: 'pic.png', bytes: PNG_BYTES }],
      ['vid', { name: 'clip.mp4', bytes: VIDEO_BYTES }],
    ]);
    const blobs = blobStore();
    const newResolver = () => new AgentMediaResolverService(
      fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits(),
      stubSessionContext,
    );
    const service = newResolver();
    const messages = [
      imageMessage(buildDaemonFileUrl('img')),
      videoMessage(buildDaemonFileUrl('vid')),
    ];
    const uploads: string[] = [];
    const checks: string[] = [];
    const model = mediaModel([imageError(), done, done], {
      upload({ filename }) {
        uploads.push(filename);
        return { status: 200, body: { id: filename === 'pic.png' ? 'missing-image' : 'missing-video', status: 'ready' } };
      },
      read(id) {
        checks.push(id);
        return { status: 404, body: { error: { message: `File '${id}' was not found.`, type: 'resource_not_found_error' } } };
      },
    });
    const mockFetch = model.fetch;

    const recovered = await generateKimiMediaRequest(service, messages, mockFetch);
    expect(recovered.type).toBe('done');
    expect(uploads).toEqual(['pic.png', 'clip.mp4']);
    expect(checks.toSorted()).toEqual(['missing-image', 'missing-video']);
    expect(model.request(0).rawBody).toContain('ms://missing-image');
    expect(model.request(0).rawBody).toContain('ms://missing-video');
    expect(model.request(1).rawBody).not.toContain('ms://missing-image');
    expect(model.request(1).rawBody).not.toContain('ms://missing-video');
    expect(model.request(1).rawBody).toContain(PNG_DATA_URL);
    expect(model.request(1).rawBody).toContain(VIDEO_UNAVAILABLE_TEXT);

    const persisted = await generateKimiMediaRequest(newResolver(), messages, mockFetch);
    expect(persisted.type).toBe('done');
    expect(uploads).toEqual(['pic.png', 'clip.mp4']);
    expect(checks.toSorted()).toEqual(['missing-image', 'missing-video']);
    expect(model.request(2).rawBody).not.toContain('ms://missing-image');
    expect(model.request(2).rawBody).not.toContain('ms://missing-video');
    expect(model.request(2).rawBody).toContain(PNG_DATA_URL);
    expect(model.request(2).rawBody).toContain(VIDEO_UNAVAILABLE_TEXT);
  });

  it('uploads an image once and serves later resolves from the cached reference', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const req = requester({ uploadImage: upload });
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

    const upload1 = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext), stubImageLimits(), stubSessionContext),
      [message],
      requester({ uploadImage: upload1 }),
    );

    const upload2 = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-2'));
    const out = await resolveMedia(new AgentMediaResolverService(fileService(files), blobs, telemetry, new AgentStateService(), stubMediaStore(), stubDispatcher, stubScopeContext, localEnvironment, new AgentBlobServiceImpl(blobs, stubScopeContext), stubImageLimits(), stubSessionContext),
      [message],
      requester({ uploadImage: upload2 }),
    );

    expect(firstPart(out)).toEqual(msImagePart('img-1'));
    expect(upload1).toHaveBeenCalledTimes(1);
    expect(upload2).not.toHaveBeenCalled();
  });

  it('reports file_uploaded with basename hash and provider file id only on actual uploads', async () => {
    const track2 = vi.fn();
    const mockTelemetry = { track2 } as unknown as ITelemetryService;
    const files = new Map([
      ['f_img', { name: 'shots\\login screen.png', bytes: PNG_BYTES }],
      ['f_vid', { name: 'videos/demo.mp4', bytes: VIDEO_BYTES }],
      ['f_fail', { name: 'fail.png', bytes: PNG_BYTES }],
    ]);
    const blobs = blobStore();
    const res = new AgentMediaResolverService(
      fileService(files),
      blobs,
      mockTelemetry,
      new AgentStateService(),
      stubMediaStore(),
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits(),
      stubSessionContext,
    );
    const req = requester({
      uploadImage: vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1')),
      uploadVideo: vi.fn(async (): Promise<VideoURLPart> => msPart('vid-1')),
    });
    const messages = [
      imageMessage(buildDaemonFileUrl('f_img')),
      videoMessage(buildDaemonFileUrl('f_vid')),
    ];

    await resolveMedia(res, messages, req);
    await resolveMedia(res, messages, req);

    const sha256 = (name: string) => createHash('sha256').update(name).digest('hex');
    const uploads = track2.mock.calls.filter(([event]) => event === 'file_uploaded');
    expect(uploads).toEqual([
      [
        'file_uploaded',
        {
          file_id: 'img-1',
          file_name_hash: sha256('login screen.png'),
          media_kind: 'image',
          mime_type: 'image/png',
          size_bytes: PNG_BYTES.length,
        },
      ],
      [
        'file_uploaded',
        {
          file_id: 'vid-1',
          file_name_hash: sha256('demo.mp4'),
          media_kind: 'video',
          mime_type: 'video/mp4',
          size_bytes: VIDEO_BYTES.length,
        },
      ],
    ]);
    expect(JSON.stringify(uploads)).not.toContain('shots');
    expect(JSON.stringify(uploads)).not.toContain('videos');

    await resolveMedia(
      res,
      [imageMessage(buildDaemonFileUrl('f_fail'))],
      requester({
        uploadImage: vi.fn(async (): Promise<ImageURLPart> => {
          throw new Error('files endpoint unavailable');
        }),
      }),
    );
    expect(track2.mock.calls.filter(([event]) => event === 'file_uploaded')).toHaveLength(2);
  });

  it('falls back to the inline base64 part when the upload fails for a non-auth reason', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => {
      throw new Error('files endpoint unavailable');
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const out = await resolveMedia(res, 
      [imageMessage(buildDaemonFileUrl(FILE_ID))],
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
      resolveMedia(res, [imageMessage(buildDaemonFileUrl(FILE_ID))], requester({ uploadImage: upload })),
    ).rejects.toThrow('unauthorized');
  });

  it('rethrows an auth failure exposed through the SDK status field', async () => {
    const upload = vi.fn(async () => {
      throw Object.assign(new Error('unauthorized'), { status: 401 });
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    await expect(
      resolveMedia(res, [imageMessage(buildDaemonFileUrl(FILE_ID))], requester({ uploadImage: upload })),
    ).rejects.toThrow('unauthorized');
  });

  it('keeps the inline base64 part when the requester has no image uploader', async () => {
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const out = await resolveMedia(res, 
      [imageMessage(buildDaemonFileUrl(FILE_ID))],
      requester({ uploadImage: undefined }),
    );

    expect(firstPart(out)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });

  it('re-uploads when the resolved account changes, reusing the upload while it stays the same', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => msImagePart('img-1'));
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));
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

  it('stops probing the upload endpoint after the requester declares image upload unsupported', async () => {
    const upload = vi.fn(async (): Promise<ImageURLPart> => {
      throw new ImageUploadUnsupportedError('no image upload');
    });
    const res = resolver(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));
    const req = requester({ uploadImage: upload });
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = imageMessage(buildDaemonFileUrl(FILE_ID));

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
    const message = videoMessage(buildDaemonFileUrl(FILE_ID));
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
        { type: 'video_url', videoUrl: { url: buildDaemonFileUrl(FILE_ID) } },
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
        { type: 'video_url', videoUrl: { url: buildDaemonFileUrl(FILE_ID) } },
      ],
    };
    const first = await resolveMedia(res, [bare], req);
    expect(firstPart(first)).toEqual({ type: 'text', text: VIDEO_CAPABILITY_HINT });

    const withLegacyTag: Message = {
      role: 'user',
      content: [
        { type: 'text', text: VIDEO_TAG },
        { type: 'video_url', videoUrl: { url: buildDaemonFileUrl(FILE_ID) } },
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

  function budgetResolver(
    files: Map<string, { name: string; bytes: Buffer }>,
    events: Event2[] = [],
  ): IAgentMediaResolverService {
    return resolver(
      files,
      sessionDir,
      undefined,
      events,
      LOCAL_ENVIRONMENT_ID,
      blobStore(),
      stubImageLimits({ readByteBudget: 16 * 1024 * 1024 }),
    );
  }

  function bigPng(size: number): Buffer {
    return Buffer.concat([PNG_BYTES, Buffer.alloc(size - PNG_BYTES.length)]);
  }

  function imageFiles(entries: Array<[string, number]>): Map<string, { name: string; bytes: Buffer }> {
    return new Map(entries.map(([id, size]) => [id, { name: `${id}.png`, bytes: bigPng(size) }]));
  }

  function imageMessages(ids: readonly string[]): Message[] {
    return ids.map((id) => imageMessage(buildDaemonFileUrl(id, { budget: 'original' })));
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
    expect(warnings(events)).toEqual([]);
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
    const res = budgetResolver(files, events);

    const out = await resolveMedia(res, imageMessages(['f1', 'f2', 'f3']), requester({}));

    expect(out[0]!.content).toEqual([{ type: 'text', text: `<image path="${p1}"></image>` }]);
    expect(out[1]!.content).toEqual([{ type: 'text', text: `<image path="${p2}"></image>` }]);
    expect(out[2]!.content[0]).toEqual({
      type: 'image_url',
      imageUrl: { url: `data:image/png;base64,${files.get('f3')!.bytes.toString('base64')}` },
    });
    expect(warnings(events)).toEqual([]);
  });

  it('omits every occurrence when the same image appears multiple times', async () => {
    const files = imageFiles([
      ['big', 12 * 1024 * 1024],
      ['small', SIX_MIB],
    ]);
    const events: Event2[] = [];
    const res = budgetResolver(files, events);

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
    const res = budgetResolver(files, events);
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
    expect(warnings(events)).toEqual([]);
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
    const res = budgetResolver(files, events);

    await resolveMedia(res, imageMessages(['f1', 'f2', 'f3']), requester({}));
    const messages = imageMessages(['f1', 'f2', 'f3', 'f5', 'f6', 'f7']);
    const out = await resolveMedia(res, messages, requester({}));

    expect(partTypes(out)).toEqual(['text', 'text', 'text', 'text', 'text', 'image_url']);
    expect(warnings(events)).toEqual([]);

    const again = await resolveMedia(res, messages, requester({}));
    expect(again).toEqual(out);
    expect(warnings(events)).toEqual([]);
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
    const res = budgetResolver(files, events);
    const req = requester({ uploadVideo: upload });

    const out = await resolveMedia(res, 
      [videoMessage(buildDaemonFileUrl('v1')), ...imageMessages(['f1', 'f2', 'f3'])],
      req,
    );

    expect(out[0]!.content[0]).toEqual(msPart('prov-1'));
    expect(partTypes(out)).toEqual(['video_url', 'text', 'text', 'image_url']);

    const again = await resolveMedia(res, [videoMessage(buildDaemonFileUrl('v1'))], req);
    expect(again[0]!.content[0]).toEqual(msPart('prov-1'));
  });
});

describe('AgentMediaResolverService video duration budget', () => {
  async function videoFiles(entries: Array<[string, number]>): Promise<Map<string, { name: string; bytes: Buffer }>> {
    const files = new Map(entries.map(([id, seconds]) => [id, { name: `${id}.mp4`, bytes: mp4WithDuration(seconds) }]));
    for (const [id, file] of files) await plantCanonical(id, '.mp4', file.bytes);
    return files;
  }

  function videoWarnings(events: readonly Event2[]): Event2[] {
    return events.filter((event) => event.type === 'warning');
  }

  it('allows 500 seconds exactly and omits a single longer video with split guidance', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart(`prov-${String(upload.mock.calls.length)}`));
    const files = await videoFiles([['exact', 500], ['long', 561]]);
    const longPath = join(sessionDir, 'media', 'long.mp4');
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);
    const req = requester({ uploadVideo: upload });

    const exact = await resolveMedia(res, [videoMessage(buildDaemonFileUrl('exact'))], req);
    expect(exact[0]!.content.map((part) => part.type)).toEqual(['text', 'video_url', 'text']);
    expect(videoWarnings(events)).toEqual([]);

    const over = await resolveMedia(res, [videoMessage(buildDaemonFileUrl('long'))], req);
    expect(over[0]!.content).toEqual([
      {
        type: 'text',
        text:
          '[video omitted: total video duration per request exceeds the 500s limit. ' +
          `The video is saved at "${longPath}". ` +
          'Trim or split the video into shorter clips (e.g. with ffmpeg -ss <start> -t <duration>) before reading.]',
      },
    ]);
    expect(videoWarnings(events)).toEqual([
      expect.objectContaining({
        type: 'warning',
        code: 'media-budget-exceeded',
        message: expect.stringContaining('500s per-request total duration limit; 1 video(s) were omitted'),
      }),
    ]);
  });

  it('omits the oldest videos over 500 seconds and restores durations from the persistent upload cache', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart(`prov-${String(upload.mock.calls.length)}`));
    const files = await videoFiles([['a', 250], ['b', 250], ['old', 300], ['recent', 100]]);
    const blobs = blobStore();
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events, LOCAL_ENVIRONMENT_ID, blobs);
    const req = requester({ uploadVideo: upload });
    const msg = (id: string) => videoMessage(buildDaemonFileUrl(id));

    const fit = await resolveMedia(res, [msg('a'), msg('b')], req);
    expect(fit.flatMap((m) => m.content).filter((part) => part.type === 'video_url')).toHaveLength(2);
    expect(videoWarnings(events)).toEqual([]);

    const history = [msg('old'), msg('a'), msg('recent')];
    const over = await resolveMedia(res, history, req);
    expect(over[0]!.content).toHaveLength(1);
    expect(over[0]!.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('[video omitted: total video duration per request exceeds the 500s limit.'),
    });
    expect(over[1]!.content.map((part) => part.type)).toEqual(['text', 'video_url', 'text']);
    expect(over[2]!.content.map((part) => part.type)).toEqual(['text', 'video_url', 'text']);
    expect(videoWarnings(events)).toHaveLength(1);

    const nextTurn = await resolveMedia(
      res,
      [...history, { role: 'user', content: [{ type: 'text', text: 'follow up' }] }],
      req,
    );
    expect(nextTurn.slice(0, 3)).toEqual(over);
    expect(videoWarnings(events)).toHaveLength(1);

    const uploadCalls = upload.mock.calls.length;
    const resumedEvents: Event2[] = [];
    const resumed = resolver(files, sessionDir, undefined, resumedEvents, LOCAL_ENVIRONMENT_ID, blobs);
    const afterResume = await resolveMedia(resumed, history, req);
    expect(afterResume).toEqual(over);
    expect(upload.mock.calls.length).toBe(uploadCalls);
    expect(videoWarnings(resumedEvents)).toHaveLength(1);
  });

  it('replaces the media slot inside a ReadMediaFile tool result without nesting video tags', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-long'));
    const files = await videoFiles([['long', 600]]);
    const res = resolver(files, sessionDir);
    const toolMessage: Message = {
      role: 'tool',
      toolCallId: 'call-1',
      content: [
        { type: 'text', text: '<video path="/workspace/long.mp4">' },
        { type: 'video_url', videoUrl: { url: buildDaemonFileUrl('long') } },
        { type: 'text', text: '</video>' },
      ],
    };

    const out = await resolveMedia(res, [toolMessage], requester({ uploadVideo: upload }));
    expect(out[0]!.content.map((part) => part.type)).toEqual(['text', 'text', 'text']);
    expect(out[0]!.content[1]).toMatchObject({
      text: expect.stringContaining('exceeds the 500s limit'),
    });
  });

  it('counts inline data-URL videos toward the duration limit', async () => {
    const events: Event2[] = [];
    const res = resolver(new Map(), sessionDir, undefined, events);
    const inline = (seconds: number): Message =>
      videoMessage(`data:video/mp4;base64,${mp4WithDuration(seconds).toString('base64')}`);

    const out = await resolveMedia(res, [inline(300), inline(300)], requester({ protocol: 'anthropic' }));
    expect(out[0]!.content[0]).toMatchObject({
      type: 'text',
      text: '[video omitted: total video duration per request exceeds the 500s limit. Trim or split the video into shorter clips (e.g. with ffmpeg -ss <start> -t <duration>) before reading.]',
    });
    expect(out[1]!.content.map((part) => part.type)).toEqual(['video_url']);
    expect(videoWarnings(events)).toHaveLength(1);
  });

  it('leaves other providers and videos without sniffable durations untouched', async () => {
    const events: Event2[] = [];
    const files = new Map([['raw', { name: 'raw.mp4', bytes: VIDEO_BYTES }]]);
    await plantCanonical('raw', '.mp4', VIDEO_BYTES);
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('prov-raw'));
    const res = resolver(files, sessionDir, undefined, events);
    const inline = (seconds: number): Message => ({
      role: 'user',
      content: [
        {
          type: 'video_url',
          videoUrl: { url: `data:video/mp4;base64,${mp4WithDuration(seconds).toString('base64')}` },
          media: { durationSeconds: seconds },
        },
      ],
    });

    const other = await resolveMedia(
      res,
      [inline(300), inline(300)],
      requester({ protocol: 'anthropic', providerType: 'anthropic' }),
    );
    expect(other.flatMap((m) => m.content).filter((part) => part.type === 'video_url')).toHaveLength(2);

    const unsniffed = await resolveMedia(
      res,
      [videoMessage(buildDaemonFileUrl('raw'))],
      requester({ uploadVideo: upload }),
    );
    expect(unsniffed[0]!.content.map((part) => part.type)).toEqual(['text', 'video_url', 'text']);
    expect(videoWarnings(events)).toEqual([]);
  });

  it('suppresses video duration warnings on compaction requests without consuming future turn warnings', async () => {
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart(`prov-${String(upload.mock.calls.length)}`));
    const files = await videoFiles([['long', 561]]);
    const events: Event2[] = [];
    const res = resolver(files, sessionDir, undefined, events);
    const req = requester({ uploadVideo: upload });
    const messages = [videoMessage(buildDaemonFileUrl('long'))];

    const compacted = await res.resolve(
      messages,
      req.requester.request({ content: { messages: [] }, attributes: { kind: 'compaction' } }),
    );
    expect(compacted[0]!.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('exceeds the 500s limit'),
    });
    expect(videoWarnings(events)).toEqual([]);

    await resolveMedia(res, messages, req);
    expect(videoWarnings(events)).toHaveLength(1);
  });
});

const scopedTestServices: ScopedTestServices = {
  agent: (add) => add(IAgentMediaResolverService, AgentMediaResolverService, ScopeActivation.OnScopeCreated, 'media'),
};

describe('AgentMediaResolverService scoped registration', () => {
  let host: ReturnType<typeof createScopedTestHost>;

  afterEach(() => {
    host.dispose();
  });

  function agentScope(files: Map<string, { name: string; bytes: Buffer }>) {
    host = createScopedTestHost([
      stubPair(IFileService, fileService(files)),
      stubPair(IBlobStore, blobStore()),
      stubPair(ITelemetryService, telemetry),
      stubPair(IImageLimitsService, stubImageLimits()),
    ], scopedTestServices);
    return host.child(LifecycleScope.Agent, 'main', [
      stubPair(IAgentStateService, new AgentStateService()),
      stubPair(ISessionMediaStore, stubMediaStore()),
      stubPair(IEventDispatcher, {
        _serviceBrand: undefined,
        dispatch: async () => {},
      } as unknown as IEventDispatcher),
      stubPair(IAgentScopeContext, makeAgentScopeContext({ agentId: 'main', agentScope: '' })),
      stubPair(IAgentEnvironmentBindingService, localEnvironment),
      stubPair(IAgentBlobService, new AgentBlobServiceImpl(blobStore(), stubScopeContext)),
      stubPair(ISessionContext, stubSessionContext),
    ]);
  }

  it('resolves the media resolver token to a working instance through the scope tree', async () => {
    const agent = agentScope(new Map([[FILE_ID, { name: 'pic.png', bytes: PNG_BYTES }]]));

    const svc = agent.accessor.get(IAgentMediaResolverService);
    const out = await resolveMedia(svc, 
      [imageMessage(buildDaemonFileUrl(FILE_ID))],
      requester({}),
    );

    expect(firstPart(out)).toEqual({ type: 'image_url', imageUrl: { url: PNG_DATA_URL } });
  });
});

describe('AgentMediaResolverService media labels', () => {
  function namedImage(fileId: string, name: string): ContentPart {
    return { type: 'image_url', imageUrl: { url: buildDaemonFileUrl(fileId), name } };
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
    const path = includeUserPaths ? ` path="${slashPathOf(join(sessionDir, 'session', 'media', `${fileId}.png`))}"` : '';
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
    const message = status === 400 ? 'Unsupported image format' : 'Request Entity Too Large';
    const model = mediaModel([httpError(status, { body: { error: { message } } }), done, done]);
    const mockFetch = model.fetch;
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
    model.expectCacheBreak('The user resubmits the attachment with a different name', { at: 'history', keepsBefore: 'first.png' });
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
    const mockFetch = mediaModel([httpError(413, { body: { error: { message: 'Request Entity Too Large' } } }), done]).fetch;
    const request = base.with({ protocol: { stream: false }, endpoint: { fetch: mockFetch } });
    const policy = createPolicyRegistry();
    registerAgentMediaTools(policy);
    policy.addResolver(createStructureResolver({ renderWallTime: shouldRenderWallTime }));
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
        { role: 'tool', toolCallId: 'call_1', content: [{ type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_tool') } }] },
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
        { type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_tool'), name: 'tool.png' } },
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
        { type: 'video_url', videoUrl: { url: buildDaemonFileUrl('f_vid'), name: 'clip.mp4' } },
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
      resolver(files, sessionDir, stubMediaStore(sessionDir), [], LOCAL_ENVIRONMENT_ID, blobStore(), stubImageLimits({ readByteBudget: 16 * 1024 * 1024 })),
      [{
        role: 'user',
        content: [
          { type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_old', { budget: 'original' }), name: 'old.png' } },
          { type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_new', { budget: 'original' }), name: 'new.png' } },
        ],
      }],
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
      resolver(files, sessionDir, stubMediaStore(sessionDir), [], 'ssh-host', blobStore(), stubImageLimits({ readByteBudget: 16 * 1024 * 1024 })),
      [{
        role: 'user',
        content: [
          { type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_old', { budget: 'original' }), name: 'old.png' } },
          { type: 'image_url', imageUrl: { url: buildDaemonFileUrl('f_new', { budget: 'original' }), name: 'new.png' } },
        ],
      }],
      requester({}),
    );

    expect(out[0]!.content.slice(0, 2)).toEqual([
      { type: 'text', text: '[image omitted: dropped to fit the request media budget]\n<image name="old.png"></image>' },
      { type: 'text', text: '<image name="new.png">' },
    ]);
    expect(out[0]!.content[2]!.type).toBe('image_url');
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

describe('AgentMediaResolverService blobref hydration', () => {
  const WAV_BYTES = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]);

  function blobRefFor(mimeType: string, bytes: Buffer): { url: string; hash: string } {
    const hash = createHash('sha256').update(bytes.toString('base64'), 'utf8').digest('hex');
    return { url: `blobref:${mimeType};${hash}`, hash };
  }

  function diskMediaStore(dir: string): SessionMediaStoreService {
    const storage = new FileStorageService(dir);
    return new SessionMediaStoreService(
      makeSessionContext({ sessionId: 's', workspaceId: 'w', sessionDir: dir, sessionScope: 'session', cwd: dir }),
      storage,
      new JsonAtomicDocumentStore(storage),
    );
  }

  async function countingBlobs(entries: ReadonlyMap<string, Buffer>) {
    const store = blobStore();
    for (const [key, bytes] of entries) await store.put('blobs', key, bytes);
    const get = vi.spyOn(store, 'get');
    return { store, get };
  }

  it('hydrates a spilled tool image with its session media path and reads the blob once', async () => {
    const store = diskMediaStore(sessionDir);
    const { url, hash } = blobRefFor('image/png', PNG_BYTES);
    const blobs = await countingBlobs(new Map([[hash, PNG_BYTES]]));
    const service = resolver(new Map(), sessionDir, store, [], LOCAL_ENVIRONMENT_ID, blobs.store);
    const message: Message = {
      role: 'tool',
      toolCallId: 'call_1',
      content: [{ type: 'image_url', imageUrl: { url } }],
    };
    const fileId = `f_${createHash('sha256').update('image/png').update('\0').update(PNG_BYTES).digest('hex')}`;
    const expectedPath = store.pathFor(fileId, '.png');

    const req = requester({});
    const first = await resolveMedia(service, [message], req);
    const second = await resolveMedia(service, [message], req);

    const expected: ContentPart[] = [
      { type: 'text', text: `<image path="${expectedPath}">` },
      { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      { type: 'text', text: '</image>' },
    ];
    expect(first[0]!.content).toEqual(expected);
    expect(second[0]!.content).toEqual(expected);
    expect(blobs.get.mock.calls.filter(([scope]) => scope === 'blobs')).toHaveLength(1);
  });

  it('uploads a hydrated blobref video with its session media path', async () => {
    const store = diskMediaStore(sessionDir);
    const upload = vi.fn(async (): Promise<VideoURLPart> => msPart('vid-1'));
    const { url, hash } = blobRefFor('video/mp4', MP4_MAGIC_BYTES);
    const blobs = await countingBlobs(new Map([[hash, MP4_MAGIC_BYTES]]));
    const service = resolver(new Map(), sessionDir, store, [], LOCAL_ENVIRONMENT_ID, blobs.store);
    const message: Message = {
      role: 'tool',
      toolCallId: 'call_v',
      content: [{ type: 'video_url', videoUrl: { url } }],
    };

    const out = await resolveMedia(service, [message], requester({ uploadVideo: upload }));
    const fileId = `f_${createHash('sha256').update('video/mp4').update('\0').update(MP4_MAGIC_BYTES).digest('hex')}`;

    expect(out[0]!.content).toEqual([
      { type: 'text', text: `<video path="${store.pathFor(fileId, '.mp4')}">` },
      msPart('vid-1'),
      { type: 'text', text: '</video>' },
    ]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('hydrates blobref audio inline for audio-capable models and degrades with a path otherwise', async () => {
    const store = diskMediaStore(sessionDir);
    const { url, hash } = blobRefFor('audio/wav', WAV_BYTES);
    const blobs = await countingBlobs(new Map([[hash, WAV_BYTES]]));
    const service = resolver(new Map(), sessionDir, store, [], LOCAL_ENVIRONMENT_ID, blobs.store);
    const message: Message = {
      role: 'tool',
      toolCallId: 'call_a',
      content: [{ type: 'audio_url', audioUrl: { url } }],
    };
    const fileId = `f_${createHash('sha256').update('audio/wav').update('\0').update(WAV_BYTES).digest('hex')}`;
    const expectedPath = store.pathFor(fileId, '.wav');

    const capable = await resolveMedia(service, [message], requester({ audioIn: true }));
    expect(capable[0]!.content).toEqual([
      { type: 'text', text: `<audio path="${expectedPath}">` },
      { type: 'audio_url', audioUrl: { url: `data:audio/wav;base64,${WAV_BYTES.toString('base64')}` } },
      { type: 'text', text: '</audio>' },
    ]);

    const uncapable = await resolveMedia(service, [message], requester({ audioIn: false }));
    expect(uncapable[0]!.content).toEqual([{
      type: 'text',
      text:
        '[audio omitted: the current model does not support audio input; use a model with audio input capability or convert the file to text]' +
        `\n<audio path="${expectedPath}"></audio>`,
    }]);
  });

  it('resolves kimi-file audio references instead of passing them through', async () => {
    const store = diskMediaStore(sessionDir);
    const reference = await store.put({ bytes: WAV_BYTES, filename: 'clip.wav', mimeType: 'audio/wav' });
    const service = resolver(new Map(), sessionDir, store);
    const message: Message = {
      role: 'user',
      content: [{ type: 'audio_url', audioUrl: { url: reference } }],
    };

    const out = await resolveMedia(service, [message], requester({ audioIn: true }));
    const parts = out[0]!.content;

    expect(parts[0]).toEqual({ type: 'text', text: expect.stringMatching(/^<audio name="clip\.wav" path=".*\/media\/f_[0-9a-f]+\.wav">$/) });
    expect(parts[1]).toEqual({
      type: 'audio_url',
      audioUrl: { url: `data:audio/wav;base64,${WAV_BYTES.toString('base64')}` },
    });
    expect(parts[2]).toEqual({ type: 'text', text: '</audio>' });
  });

  it('tells the model that a recording is gone when its file was deleted, and still sends the question', async () => {
    const store = diskMediaStore(sessionDir);
    const reference = await store.put({ bytes: WAV_BYTES, filename: 'clip.wav', mimeType: 'audio/wav' });
    await rm(join(sessionDir, 'session', 'media'), { recursive: true });
    const service = resolver(new Map(), sessionDir, diskMediaStore(sessionDir));
    const message: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'What does it say?' }, { type: 'audio_url', audioUrl: { url: reference } }],
    };

    const out = await resolveMedia(service, [message], requester({ audioIn: true }));

    expect(out[0]!.content[0]).toEqual({ type: 'text', text: 'What does it say?' });
    expect(out[0]!.content.slice(1)).toEqual([{ type: 'text', text: '[audio omitted: the uploaded file is no longer available]' }]);
  });

  it.each([
    { reason: 'missing blob', kind: 'image', part: { type: 'image_url', imageUrl: { url: `blobref:image/png;${'a'.repeat(64)}` } } },
    { reason: 'missing blob', kind: 'video', part: { type: 'video_url', videoUrl: { url: `blobref:video/mp4;${'b'.repeat(64)}` } } },
    { reason: 'missing blob', kind: 'audio', part: { type: 'audio_url', audioUrl: { url: `blobref:audio/wav;${'c'.repeat(64)}` } } },
    { reason: 'invalid blob reference', kind: 'image', part: { type: 'image_url', imageUrl: { url: 'blobref:image/png;../../escape' } } },
    { reason: 'missing media marker', kind: 'image', part: { type: 'image_url', imageUrl: { url: '[media missing]' } } },
  ] as const)('replaces unreadable $kind with an unavailable placeholder for a $reason', async ({ kind, part }) => {
    const service = resolver(new Map(), sessionDir, diskMediaStore(sessionDir));
    const message: Message = {
      role: 'tool',
      toolCallId: 'call_missing',
      content: [part as unknown as ContentPart],
    };

    const out = await resolveMedia(service, [message], requester({ audioIn: true }));

    expect(out[0]!.content).toEqual([{ type: 'text', text: `[${kind} omitted: media unavailable]` }]);
  });

  it('does not expose host paths when hydrating blobref media in a remote environment', async () => {
    const store = diskMediaStore(sessionDir);
    const { url, hash } = blobRefFor('image/png', PNG_BYTES);
    const blobs = await countingBlobs(new Map([[hash, PNG_BYTES]]));
    const service = resolver(new Map(), sessionDir, store, [], 'ssh-host', blobs.store);
    const message: Message = {
      role: 'tool',
      toolCallId: 'call_remote',
      content: [{ type: 'image_url', imageUrl: { url } }],
    };

    const out = await resolveMedia(service, [message], requester({}));

    expect(out[0]!.content).toEqual([{ type: 'image_url', imageUrl: { url: PNG_DATA_URL } }]);
  });
});

describe('AgentMediaResolverService read-budget fitting', () => {
  const READ_BUDGET = 64 * 1024;

  async function noisePng(edge: number): Promise<Buffer> {
    const image = new Jimp({ width: edge, height: edge, color: 0x000000ff });
    let state = 0x2545f491;
    for (let offset = 0; offset < image.bitmap.data.length; offset += 4) {
      for (let channel = 0; channel < 3; channel += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        image.bitmap.data[offset + channel] = state >>> 24;
      }
    }
    return Buffer.from(await image.getBuffer('image/png'));
  }

  function sessionStore(): ISessionMediaStore {
    const storage = new FileStorageService(sessionDir);
    return new SessionMediaStoreService(
      makeSessionContext({ sessionId: 's', workspaceId: 'w', sessionDir, sessionScope: 'session', cwd: sessionDir }),
      storage,
      new JsonAtomicDocumentStore(storage),
    );
  }

  function fittingResolver(
    store: ISessionMediaStore,
    compressions: string[] = [],
    options: {
      readonly maxEdgePx?: number;
      readonly readByteBudget?: number;
      readonly blobs?: IBlobStore;
      readonly states?: AgentStateService;
      readonly sessionScope?: string;
      readonly telemetry?: ITelemetryService;
    } = {},
  ): AgentMediaResolverService {
    const blobs = options.blobs ?? blobStore();
    const tracking = {
      track2: (name: string, properties: { readonly source?: string }) => {
        if (name === 'image_compress') compressions.push(properties.source ?? '');
      },
    } as unknown as ITelemetryService;
    return new AgentMediaResolverService(
      fileService(new Map()),
      blobs,
      options.telemetry ?? tracking,
      options.states ?? new AgentStateService(),
      store,
      stubDispatcher,
      stubScopeContext,
      localEnvironment,
      new AgentBlobServiceImpl(blobs, stubScopeContext),
      stubImageLimits({
        maxEdgePx: options.maxEdgePx,
        readByteBudget: options.readByteBudget ?? READ_BUDGET,
      }),
      makeSessionContext({
        sessionId: 's',
        workspaceId: 'w',
        sessionDir,
        sessionScope: options.sessionScope ?? 'sessions/w/s',
        cwd: sessionDir,
      }),
    );
  }

  async function putReadImage(store: ISessionMediaStore, bytes: Buffer, filename = 'photo.png'): Promise<{
    readonly originalUrl: string;
    readonly readUrl: string;
    readonly untouchedUrl: string;
  }> {
    const originalUrl = await store.put({ bytes, mimeType: 'image/png', filename });
    const fileId = parseDaemonFileUrl(originalUrl)!.fileId;
    return { originalUrl, readUrl: originalUrl, untouchedUrl: buildDaemonFileUrl(fileId, { budget: 'original' }) };
  }

  function toolImage(url: string): Message {
    return { role: 'tool', toolCallId: 'call_read', content: [{ type: 'image_url', imageUrl: { url } }] };
  }

  function dataUrlOf(part: ContentPart | undefined): { readonly mimeType: string; readonly bytes: Buffer } {
    if (part?.type !== 'image_url') throw new Error('expected an image part');
    const match = /^data:([^;]+);base64,(.*)$/.exec(part.imageUrl.url);
    if (match === null) throw new Error(`expected a data URL, got ${part.imageUrl.url.slice(0, 32)}`);
    return { mimeType: match[1]!, bytes: Buffer.from(match[2]!, 'base64') };
  }

  it('sends a read-budget image inline as JPEG within the read budget, captioned with its original', async () => {
    const png = await noisePng(300);
    expect(png.length).toBeGreaterThan(READ_BUDGET);
    const store = sessionStore();
    const { originalUrl, readUrl } = await putReadImage(store, png);

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(readUrl)], requester({}));

    const [caption, image] = message!.content;
    expect(caption).toEqual({ type: 'text', text: expect.any(String) });
    expect(caption?.type === 'text' ? caption.text : '').toMatch(
      new RegExp(
        String.raw`^<system>Image compressed to fit model limits: original 300x300 image/png \([^)]+\) -> ` +
          String.raw`sent \d+x\d+ image/jpeg \([^)]+\)\. Fine detail may be lost\. ` +
          `The uncompressed original is saved at "${originalUrl}"\\.</system>$`,
      ),
    );
    const sent = dataUrlOf(image);
    expect(sent.mimeType).toBe('image/jpeg');
    expect(sent.bytes.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(message!.content).toHaveLength(2);
  });

  it('sends an image marked with ?budget=original untouched', async () => {
    const png = await noisePng(300);
    const store = sessionStore();
    const { untouchedUrl } = await putReadImage(store, png);

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(untouchedUrl)], requester({}));

    expect(message!.content).toEqual([
      {
        type: 'image_url',
        imageUrl: { url: `data:image/png;base64,${png.toString('base64')}` },
        media: { width: 300, height: 300, byteLength: png.length },
      },
    ]);
  });

  function undecodablePng(width: number, height: number, extraBytes: number): Buffer {
    const header = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write('IHDR', 12, 'latin1');
    header.writeUInt32BE(width, 16);
    header.writeUInt32BE(height, 20);
    return Buffer.concat([header, Buffer.alloc(extraBytes)]);
  }

  it('omits a ?budget=original image over the provider inline ceiling and isolates the memo by ceiling', async () => {
    const bytes = undecodablePng(2400, 1200, 4 * 1024 * 1024);
    const store = sessionStore();
    const { originalUrl, untouchedUrl } = await putReadImage(store, bytes);
    const service = fittingResolver(store);

    const [kimiMessage] = await resolveMedia(service, [toolImage(untouchedUrl)], requester({ providerType: 'kimi' }));
    expect(kimiMessage!.content).toEqual([
      {
        type: 'image_url',
        imageUrl: {
          url: `data:image/png;base64,${bytes.toString('base64')}`,
        },
        media: { width: 2400, height: 1200, byteLength: bytes.length },
      },
    ]);

    const [baselineMessage] = await resolveMedia(
      service,
      [toolImage(untouchedUrl)],
      requester({ providerType: 'anthropic' }),
    );
    expect(baselineMessage!.content).toEqual([
      {
        type: 'text',
        text:
          `[Image omitted: ${String(bytes.length)} bytes is over the inline delivery limit ` +
          `(limit 3932160 bytes). The uncompressed original is saved at "${originalUrl}"; ` +
          'use Bash or an image-processing tool to crop or create a smaller copy within this limit, then read that copy.]',
      },
    ]);
  });

  it('uploads a ?budget=original image above the inline ceiling untouched', async () => {
    const bytes = undecodablePng(2400, 1200, 4 * 1024 * 1024);
    const store = sessionStore();
    const { untouchedUrl } = await putReadImage(store, bytes);
    const uploaded: Buffer[] = [];
    const uploadImage = vi.fn(async (input: { readonly data: Uint8Array }): Promise<ImageURLPart> => {
      uploaded.push(Buffer.from(input.data));
      return msImagePart('prov-original');
    });

    const [message] = await resolveMedia(
      fittingResolver(store),
      [toolImage(untouchedUrl)],
      requester({ uploadImage }),
    );

    expect(message!.content).toEqual([
      { ...msImagePart('prov-original'), media: { width: 2400, height: 1200, byteLength: bytes.length } },
    ]);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.equals(bytes)).toBe(true);
  });

  it('passes an undecodable image within the provider inline limit through instead of omitting it', async () => {
    const undecodable = undecodablePng(2400, 1200, 600 * 1024);
    const store = sessionStore();
    const url = await store.put({ bytes: undecodable, mimeType: 'image/png', filename: 'cmyk.png' });

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(url)], requester({}));

    expect(message!.content).toEqual([
      {
        type: 'image_url',
        imageUrl: {
          url: `data:image/png;base64,${undecodable.toString('base64')}`,
        },
        media: { width: 2400, height: 1200, byteLength: undecodable.length },
      },
    ]);
  });

  it('omits an undecodable image above the provider inline limit', async () => {
    const undecodable = undecodablePng(2400, 1200, 6 * 1024 * 1024);
    const store = sessionStore();
    const url = await store.put({ bytes: undecodable, mimeType: 'image/png', filename: 'cmyk.png' });

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(url)], requester({}));

    expect(message!.content).toEqual([
      {
        type: 'text',
        text:
          `[Image omitted: ${String(undecodable.length)} bytes is over the inline delivery limit ` +
          `(limit 5242880 bytes and 2000px on the longest edge). The uncompressed original is saved at "${url}"; ` +
          'use Bash or an image-processing tool to crop or create a smaller copy within both limits, then read that copy.]',
      },
    ]);
  });

  it('fits and uploads raw data: images through the unified delivery pipeline', async () => {
    const oversized = await noisePng(900);
    expect(oversized.length).toBeGreaterThan(READ_BUDGET);
    const rawDataUrl = `data:image/png;base64,${oversized.toString('base64')}`;
    const store = sessionStore();
    const uploaded: Buffer[] = [];
    const uploadImage = vi.fn(async (input: { readonly data: Uint8Array }): Promise<ImageURLPart> => {
      uploaded.push(Buffer.from(input.data));
      return msImagePart('prov-inline-data');
    });

    const uploadService = fittingResolver(store, [], { maxEdgePx: 500, readByteBudget: READ_BUDGET });
    const [kimiMsg] = await resolveMedia(
      uploadService,
      [{ role: 'user', content: [{ type: 'image_url', imageUrl: { url: rawDataUrl } }] }],
      requester({ uploadImage }),
    );
    expect(uploadImage).toHaveBeenCalledTimes(1);
    const uploadedDims = sniffImageDimensions(uploaded[0]!);
    expect(Math.max(uploadedDims!.width, uploadedDims!.height)).toBeLessThanOrEqual(500);
    expect(kimiMsg!.content).toHaveLength(2);
    expect(kimiMsg!.content[0]!.type).toBe('text');
    expect((kimiMsg!.content[0] as { text: string }).text).toContain('Image compressed to fit model limits:');
    expect((kimiMsg!.content[0] as { text: string }).text).toContain('kimi-file://');
    expect(kimiMsg!.content[1]).toMatchObject(msImagePart('prov-inline-data'));

    const inlineService = fittingResolver(sessionStore(), [], { maxEdgePx: 500, readByteBudget: READ_BUDGET });
    const [anthropicMsg] = await resolveMedia(
      inlineService,
      [{ role: 'user', content: [{ type: 'image_url', imageUrl: { url: rawDataUrl } }] }],
      requester({ providerType: 'anthropic', protocol: 'anthropic' }),
    );
    expect(anthropicMsg!.content).toHaveLength(2);
    expect((anthropicMsg!.content[0] as { text: string }).text).toContain('Image compressed to fit model limits:');
    const inlinePart = anthropicMsg!.content[1];
    expect(inlinePart?.type).toBe('image_url');
    const fittedPayload = Buffer.from(
      (inlinePart as ImageURLPart).imageUrl.url.replace(/^data:[^;]+;base64,/, ''),
      'base64',
    );
    expect(fittedPayload.length).toBeLessThanOrEqual(READ_BUDGET);

    const failingStore = {
      ...sessionStore(),
      put: async () => {
        throw new Error('disk full');
      },
    } as ISessionMediaStore;
    const degradedStoreService = fittingResolver(failingStore, [], { maxEdgePx: 500, readByteBudget: READ_BUDGET });
    const [noDiskMsg] = await resolveMedia(
      degradedStoreService,
      [{ role: 'user', content: [{ type: 'image_url', imageUrl: { url: rawDataUrl } }] }],
      requester({ providerType: 'anthropic', protocol: 'anthropic' }),
    );
    expect(noDiskMsg!.content).toHaveLength(2);
    expect((noDiskMsg!.content[0] as { text: string }).text).toContain('Image compressed to fit model limits:');
    expect((noDiskMsg!.content[0] as { text: string }).text).not.toContain('kimi-file://');
  });

  it('compresses a decodable image to the provider inline ceiling when read_byte_budget exceeds it', async () => {
    const image = new Jimp({ width: 1200, height: 1200, color: 0x000000ff });
    let state = 0x2545f491;
    for (let offset = 0; offset < image.bitmap.data.length; offset += 4) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      image.bitmap.data[offset] = state & 0xff;
      image.bitmap.data[offset + 1] = (state >>> 8) & 0xff;
      image.bitmap.data[offset + 2] = (state >>> 16) & 0xff;
      image.bitmap.data[offset + 3] = 0xff;
    }
    const fourPlusMibPng = Buffer.from(await image.getBuffer('image/png', { deflateLevel: 0 }));
    expect(fourPlusMibPng.length).toBeGreaterThan(3.75 * 1024 * 1024);
    expect(fourPlusMibPng.length).toBeLessThan(6 * 1024 * 1024);

    const store = sessionStore();
    const url = await store.put({ bytes: fourPlusMibPng, mimeType: 'image/png', filename: 'dense.png' });
    const service = fittingResolver(store, [], {
      maxEdgePx: 2000,
      readByteBudget: 6 * 1024 * 1024,
    });

    const [message] = await resolveMedia(
      service,
      [toolImage(url)],
      requester({ providerType: 'anthropic', protocol: 'anthropic' }),
    );

    const imagePart = message!.content.find((part) => part.type === 'image_url') as ImageURLPart | undefined;
    expect(imagePart).toBeDefined();
    const sentBytes = Buffer.from(
      imagePart!.imageUrl.url.replace(/^data:[^;]+;base64,/, ''),
      'base64',
    );
    expect(sentBytes.length).toBeLessThanOrEqual(3.75 * 1024 * 1024);
  });

  it('omits a decodable image over read_byte_budget when compression yields no savings', async () => {
    const tinyJpeg = Buffer.from(
      await new Jimp({ width: 16, height: 16, color: 0x3366ccff }).getBuffer('image/jpeg', { quality: 1 }),
    );
    const store = sessionStore();
    const url = await store.put({ bytes: tinyJpeg, mimeType: 'image/jpeg', filename: 'tiny.jpg' });
    const service = fittingResolver(store, [], { maxEdgePx: 2000, readByteBudget: 32 });

    const [message] = await resolveMedia(service, [toolImage(url)], requester({}));

    expect(message!.content).toEqual([
      {
        type: 'text',
        text:
          `[Image omitted: ${String(tinyJpeg.length)} bytes is over the inline delivery limit ` +
          `(limit 32 bytes and 2000px on the longest edge). The uncompressed original is saved at "${url}"; ` +
          'use Bash or an image-processing tool to crop or create a smaller copy within both limits, then read that copy.]',
      },
    ]);
  });

  it('sends a read-budget image already within the read budget untouched and without a caption', async () => {
    const png = await noisePng(64);
    expect(png.length).toBeLessThanOrEqual(READ_BUDGET);
    const store = sessionStore();
    const { readUrl } = await putReadImage(store, png, 'icon.png');

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(readUrl)], requester({}));

    expect(message!.content).toEqual([
      {
        type: 'image_url',
        imageUrl: { url: `data:image/png;base64,${png.toString('base64')}` },
        media: { width: 64, height: 64, byteLength: png.length },
      },
    ]);
  });

  it('omits lossy warning captions when lossless PNG re-encoding fits the budget at native resolution', async () => {
    const image = new Jimp({ width: 240, height: 180, color: 0x3366ccff });
    const bloatedPng = Buffer.from(await image.getBuffer('image/png', { deflateLevel: 0 }));
    const compactSize = (await image.getBuffer('image/png', { deflateLevel: 9, colorType: 2 })).length;
    const store = sessionStore();
    expect(bloatedPng.length).toBeGreaterThan(compactSize);
    const { readUrl } = await putReadImage(store, bloatedPng, 'ui.png');

    const [message] = await resolveMedia(
      fittingResolver(store, [], { readByteBudget: compactSize }),
      [toolImage(readUrl)],
      requester({}),
    );

    expect(message!.content).toHaveLength(1);
    const sent = dataUrlOf(message!.content[0]);
    expect(sent.mimeType).toBe('image/png');
    expect(sent.bytes.length).toBeLessThanOrEqual(compactSize);
  });

  it('reuses the cached fitted copy after a restart instead of compressing again', async () => {
    const png = await noisePng(300);
    const store = sessionStore();
    const blobs = blobStore();
    const { readUrl } = await putReadImage(store, png);
    const firstCompressions: string[] = [];
    const restartedCompressions: string[] = [];

    const [first] = await resolveMedia(
      fittingResolver(store, firstCompressions, { blobs }),
      [toolImage(readUrl)],
      requester({}),
    );
    const [restarted] = await resolveMedia(
      fittingResolver(sessionStore(), restartedCompressions, { blobs }),
      [toolImage(readUrl)],
      requester({}),
    );

    expect(firstCompressions).toEqual(['request_inline']);
    expect(restartedCompressions).toEqual([]);
    expect(restarted!.content).toEqual(first!.content);
  });

  it('compresses an image once when concurrent requests resolve it', async () => {
    const png = await noisePng(300);
    const store = sessionStore();
    const { readUrl } = await putReadImage(store, png);
    const compressions: string[] = [];
    const service = fittingResolver(store, compressions);

    const [first, second] = await Promise.all([
      resolveMedia(service, [toolImage(readUrl)], requester({})),
      resolveMedia(service, [toolImage(readUrl)], requester({})),
    ]);

    expect(compressions).toEqual(['request_inline']);
    expect(second[0]!.content).toEqual(first[0]!.content);
  });

  it('uploads a read-budget image within max_edge_px untouched even when it exceeds the read byte budget', async () => {
    const png = await noisePng(300);
    expect(png.length).toBeGreaterThan(READ_BUDGET);
    const store = sessionStore();
    const { readUrl } = await putReadImage(store, png);
    const uploaded: Buffer[] = [];
    const uploadImage = vi.fn(async (input: { readonly data: Uint8Array }): Promise<ImageURLPart> => {
      uploaded.push(Buffer.from(input.data));
      return msImagePart('prov-img');
    });

    const [message] = await resolveMedia(fittingResolver(store), [toolImage(readUrl)], requester({ uploadImage }));

    expect(message!.content).toEqual([
      { ...msImagePart('prov-img'), media: { width: 300, height: 300, byteLength: png.length } },
    ]);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.equals(png)).toBe(true);
  });

  it('uploads a read-budget image over max_edge_px downsampled and preserves its caption across hydrated agent state', async () => {
    const png = await noisePng(300);
    const store = sessionStore();
    const blobs = blobStore();
    const { readUrl } = await putReadImage(store, png);
    const uploaded: Array<{ readonly mimeType: string; readonly bytes: number }> = [];
    const uploadImage = vi.fn(
      async (input: { readonly data: Uint8Array; readonly mimeType: string }): Promise<ImageURLPart> => {
        uploaded.push({ mimeType: input.mimeType, bytes: input.data.length });
        return msImagePart('prov-img');
      },
    );
    const compressions: string[] = [];
    const initialStates = new AgentStateService();

    const [first] = await resolveMedia(
      fittingResolver(store, compressions, { maxEdgePx: 200, blobs, states: initialStates }),
      [toolImage(readUrl)],
      requester({ uploadImage }),
    );
    const hydratedStates = new AgentStateService();
    const hydratedResolver = fittingResolver(sessionStore(), compressions, {
      maxEdgePx: 200,
      blobs,
      states: hydratedStates,
    });
    for (const [key, part] of initialStates.get(mediaResolvedKey)) {
      hydratedStates.get(mediaResolvedKey).set(key, structuredClone(part));
    }
    const [fromHydratedState] = await resolveMedia(
      hydratedResolver,
      [toolImage(readUrl)],
      requester({ uploadImage }),
    );
    const [fromBlobCache] = await resolveMedia(
      fittingResolver(sessionStore(), compressions, { maxEdgePx: 200, blobs }),
      [toolImage(readUrl)],
      requester({ uploadImage }),
    );

    expect(first!.content).toEqual([
      { type: 'text', text: expect.stringMatching(/^<system>Image compressed to fit model limits: original 300x300 image\/png/) },
      { ...msImagePart('prov-img'), media: { width: 200, height: 200, byteLength: uploaded[0]!.bytes } },
    ]);
    expect(fromHydratedState!.content).toEqual(first!.content);
    expect(fromBlobCache!.content).toEqual(first!.content);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.mimeType).toBe('image/png');
    expect(compressions).toEqual(['request_upload']);
  });

  it('scopes fitted image blobs to the session while preserving captions across sessions and caching missing metadata', async () => {
    const store = sessionStore();
    const recordedScopes: string[] = [];
    const metaGets: string[] = [];
    const innerBlobs = blobStore();
    const trackingBlobs: IBlobStore = {
      ...innerBlobs,
      put: async (scope, key, data) => {
        recordedScopes.push(scope);
        await innerBlobs.put(scope, key, data);
      },
      get: async (scope, key) => {
        if (key.endsWith('.meta')) metaGets.push(`${scope}/${key}`);
        return innerBlobs.get(scope, key);
      },
    };
    const { readUrl } = await putReadImage(store, await noisePng(300));
    const { readUrl: smallUrl } = await putReadImage(store, await noisePng(64), 'icon.png');
    const req = requester({ uploadImage: vi.fn(async (): Promise<ImageURLPart> => msImagePart('prov-shared')) });
    const resolverFor = (sessionScope: string, media = sessionStore()) =>
      fittingResolver(media, [], { maxEdgePx: 200, blobs: trackingBlobs, sessionScope });

    const [sessionAOut] = await resolveMedia(resolverFor('sessions/w/a', store), [toolImage(readUrl)], req);
    expect(recordedScopes).toContain('sessions/w/a/image-fit-cache');
    expect(recordedScopes).not.toContain('image-fit-cache');

    const [sessionBOut] = await resolveMedia(resolverFor('sessions/w/b'), [toolImage(readUrl)], req);
    expect(sessionBOut!.content).toEqual(sessionAOut!.content);

    await resolveMedia(resolverFor('sessions/w/a', store), [toolImage(smallUrl)], req);
    metaGets.length = 0;
    const restarted = resolverFor('sessions/w/a');
    await resolveMedia(restarted, [toolImage(smallUrl)], req);
    await resolveMedia(restarted, [toolImage(smallUrl)], req);
    expect(metaGets).toHaveLength(1);
  });

  it('omits a recodable read-budget image when compression still exceeds the inline read budget', async () => {
    const store = sessionStore();
    const { originalUrl, readUrl } = await putReadImage(store, await noisePng(300));

    const [message] = await resolveMedia(
      fittingResolver(store, [], { readByteBudget: 16 }),
      [toolImage(readUrl)],
      requester({}),
    );

    expect(message!.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining(
          `limit 16 bytes and 2000px on the longest edge). The uncompressed original is saved at "${originalUrl}"`,
        ),
      },
    ]);
  });

  it('updates the uploaded filename extension when downscaling re-encodes a WebP image as PNG', async () => {
    const webp = Buffer.from('UklGRiQAAABXRUJQVlA4TBgAAAAvP8ExAAdQs86Uuf8BAEX6/58i+p/6/2c=', 'base64');
    const store = sessionStore();
    const readUrl = await store.put({ bytes: webp, mimeType: 'image/webp', filename: 'banner.webp' });
    const uploadedFiles: Array<{ readonly filename?: string; readonly mimeType: string }> = [];
    const track2 = vi.fn();
    const uploadImage = vi.fn(
      async (input: { readonly filename?: string; readonly mimeType: string }): Promise<ImageURLPart> => {
        uploadedFiles.push({ filename: input.filename, mimeType: input.mimeType });
        return msImagePart('prov-webp');
      },
    );

    await resolveMedia(
      fittingResolver(store, [], {
        maxEdgePx: 200,
        telemetry: { track2 } as unknown as ITelemetryService,
      }),
      [toolImage(readUrl)],
      requester({ uploadImage }),
    );

    expect(uploadedFiles).toEqual([{ filename: 'banner.png', mimeType: 'image/png' }]);
    expect(track2).toHaveBeenCalledWith(
      'file_uploaded',
      expect.objectContaining({
        file_id: 'prov-webp',
        file_name_hash: createHash('sha256').update('banner.webp').digest('hex'),
        media_kind: 'image',
        mime_type: 'image/png',
      }),
    );
  });

  it('aborts underlying compression when all waiters cancel, but keeps it alive while another waiter remains', async () => {
    const store = sessionStore();
    const { readUrl } = await putReadImage(store, await noisePng(300));
    const gatedFitBlobs = () => {
      let notifyStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inner = blobStore();
      const blobs: IBlobStore = {
        ...inner,
        get: async (scope, key) => {
          if (scope.endsWith('/image-fit-cache') && !key.endsWith('.meta')) {
            notifyStarted();
            await gate;
          }
          return inner.get(scope, key);
        },
      };
      return { blobs, started, release };
    };

    const single = gatedFitBlobs();
    const singleCompressions: string[] = [];
    const singleCaller = new AbortController();
    const singlePromise = resolveMedia(
      fittingResolver(store, singleCompressions, { blobs: single.blobs }),
      [toolImage(readUrl)],
      requester({}),
      singleCaller.signal,
    );
    await single.started;
    singleCaller.abort();
    await expect(singlePromise).rejects.toMatchObject({ name: 'AbortError' });
    single.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(singleCompressions).toEqual([]);

    const shared = gatedFitBlobs();
    const sharedCompressions: string[] = [];
    const sharedService = fittingResolver(store, sharedCompressions, { blobs: shared.blobs });
    const firstCaller = new AbortController();
    const firstPromise = resolveMedia(sharedService, [toolImage(readUrl)], requester({}), firstCaller.signal);
    const secondPromise = resolveMedia(sharedService, [toolImage(readUrl)], requester({}), new AbortController().signal);
    await shared.started;
    firstCaller.abort();
    await expect(firstPromise).rejects.toMatchObject({ name: 'AbortError' });
    shared.release();
    const [secondOut] = await secondPromise;
    expect(sharedCompressions).toEqual(['request_inline']);
    expect(secondOut!.content).toHaveLength(2);
  });
});
