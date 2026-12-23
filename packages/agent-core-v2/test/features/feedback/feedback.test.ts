import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { createKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { FeedbackService } from '#/features/feedback/feedbackService';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IConfigService } from '#/app/config/config';
import type { IOAuthService } from '#/features/auth/auth';
import type { ISessionExportService } from '#/features/sessionExport/sessionExport';
import type { ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const SUBMIT = {
  content: 'test',
  sessionId: 's1',
  version: 'kimi-code-1.0.0',
  os: 'Darwin',
  model: 'acme/k3',
};

function service(options: {
  providers?: Record<string, ProviderConfig>;
  defaultProvider?: string;
  models?: Record<string, ModelRecord>;
  defaultModel?: string;
  oauth?: Partial<IOAuthService>;
  bootstrap?: Partial<IBootstrapService>;
  sessionExport?: Partial<ISessionExportService>;
}): FeedbackService {
  const providers = options.providers ?? {};
  const models = options.models ?? {};
  return new FeedbackService(
    {
      getProviderConfig: (name: string) => providers[name],
      getDefaultProviderId: () => options.defaultProvider,
      getModelRecord: (id: string) => models[id],
      getDefaultModelId: () => options.defaultModel,
      getProviderRegistry: () => undefined,
    } as unknown as IProviderCatalogService,
    { get: () => undefined } as unknown as IConfigService,
    {
      status: async () => ({ loggedIn: false }),
      getCachedAccessToken: async () => undefined,
      resolveTokenProvider: () => undefined,
      ...options.oauth,
    } as IOAuthService,
    options.bootstrap as IBootstrapService | undefined,
    options.sessionExport as ISessionExportService | undefined,
  );
}

describe('FeedbackService', () => {
  let services: KimiServices;
  const at = (path: string): string => `${services.origin}${path}`;

  beforeEach(() => {
    services = createKimiServices();
    vi.stubGlobal('fetch', services.fetch);
  });

  afterEach(async () => {
    await services.close();
    services.verify();
  });

  it('posts to the provider feedbackUrl with the provider api key and custom headers', async () => {
    const svc = service({
      providers: {
        acme: {
          type: 'kimi',
          baseUrl: 'https://registry.example.test/v1',
          apiKey: 'YOUR_API_KEY',
          feedbackUrl: at('/registry/v1/feedback'),
          customHeaders: { 'X-Custom-Gateway': 'internal' },
        },
      },
      models: {
        'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 },
      },
    });

    await expect(svc.availability('acme/k3')).resolves.toEqual({ kind: 'ready' });
    await expect(svc.submit(SUBMIT, 'acme/k3')).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    const [request] = services.requests('feedback');
    expect(request?.path).toBe('/registry/v1/feedback');
    expect(request?.authorization).toBe('Bearer YOUR_API_KEY');
    expect(request?.headers['x-custom-gateway']).toBe('internal');
  });

  it('honors defaultModel, defaultProvider, and providerId precedence over provider', async () => {
    const svc = service({
      defaultModel: 'default-alias',
      defaultProvider: 'fallback-provider',
      providers: {
        'fallback-provider': {
          type: 'kimi',
          baseUrl: 'https://fallback.example.test/v1',
          apiKey: 'YOUR_API_KEY',
          feedbackUrl: at('/fallback/v1/feedback'),
        },
        'primary-provider': {
          type: 'kimi',
          baseUrl: 'https://primary.example.test/v1',
          apiKey: 'YOUR_API_KEY',
          feedbackUrl: at('/primary/v1/feedback'),
        },
      },
      models: {
        'default-alias': { model: 'k3', maxContextSize: 131072 },
        'dual-provider': {
          providerId: 'primary-provider',
          provider: 'fallback-provider',
          model: 'k3',
          maxContextSize: 131072,
        },
      },
    });

    await expect(svc.availability()).resolves.toEqual({ kind: 'ready' });
    await expect(svc.submit({ ...SUBMIT, model: null })).resolves.toEqual({
      kind: 'ok',
      feedbackId: 1,
    });
    await expect(svc.submit({ ...SUBMIT, model: 'dual-provider' }, 'dual-provider')).resolves.toEqual(
      { kind: 'ok', feedbackId: 2 },
    );
    expect(services.requests('feedback').map((request) => request.path)).toEqual([
      '/fallback/v1/feedback',
      '/primary/v1/feedback',
    ]);
  });

  it('reads provider.env credentials instead of falling through to managed OAuth', async () => {
    const svc = service({
      providers: {
        acme: {
          type: 'openai',
          baseUrl: 'https://registry.example.test/v1',
          feedbackUrl: at('/registry/v1/feedback'),
          env: { OPENAI_API_KEY: 'YOUR_ENV_API_KEY' },
        },
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          baseUrl: at('/managed/v1'),
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        },
      },
      models: {
        'acme/gpt': { provider: 'acme', model: 'gpt', maxContextSize: 131072 },
      },
      oauth: {
        status: async () => ({ loggedIn: true, provider: KIMI_CODE_PROVIDER_NAME }),
      },
    });

    await expect(svc.submit({ ...SUBMIT, model: 'acme/gpt' }, 'acme/gpt')).resolves.toEqual({
      kind: 'ok',
      feedbackId: 1,
    });
    const [request] = services.requests('feedback');
    expect(request?.path).toBe('/registry/v1/feedback');
    expect(request?.authorization).toBe('Bearer YOUR_ENV_API_KEY');
  });

  it('reports a missing credential instead of posting to the provider base URL', async () => {
    const svc = service({
      providers: {
        acme: {
          type: 'kimi',
          baseUrl: 'https://registry.example.test/v1',
          feedbackUrl: at('/registry/v1/feedback'),
          oauth: { storage: 'file', key: 'oauth/acme' },
        },
      },
      models: {
        'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 },
      },
    });

    await expect(svc.availability('acme/k3')).resolves.toEqual({
      kind: 'error',
      message: 'Provider "acme" declares feedback_url but has no OAuth token.',
    });
    expect(services.requests()).toEqual([]);
  });

  it('uses managed OAuth when the active model has no feedbackUrl', async () => {
    const svc = service({
      providers: {
        acme: { type: 'openai', baseUrl: 'https://registry.example.test/v1', apiKey: 'YOUR_API_KEY' },
        [KIMI_CODE_PROVIDER_NAME]: {
          type: 'kimi',
          baseUrl: at('/managed/v1'),
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        },
      },
      models: {
        'acme/gpt': { provider: 'acme', model: 'gpt', maxContextSize: 131072 },
      },
      oauth: {
        status: async () => ({ loggedIn: true, provider: KIMI_CODE_PROVIDER_NAME }),
        getCachedAccessToken: async () => 'managed-token',
        resolveTokenProvider: () => ({ getAccessToken: async () => 'managed-token' }),
      },
    });

    await expect(svc.availability('acme/gpt')).resolves.toEqual({ kind: 'ready' });
    await expect(svc.submit(SUBMIT, 'acme/gpt')).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    expect(services.requests('feedback')[0]?.path).toBe('/managed/v1/feedback');
  });

  it('asks for login when neither a provider feedbackUrl nor a managed token is available', async () => {
    const svc = service({
      models: { 'acme/gpt': { provider: 'acme', model: 'gpt', maxContextSize: 8 } },
      providers: { acme: { type: 'openai', apiKey: 'YOUR_API_KEY' } },
    });
    await expect(svc.availability('acme/gpt')).resolves.toEqual({ kind: 'needs-login' });
  });

  it('returns the session file preview from availability and forwards sessionFiles to export', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feedback-svc-attachments-'));
    try {
      const workDir = join(root, 'work');
      const cacheDir = join(root, 'cache');
      const logsDir = join(root, 'logs');
      await rm(workDir, { recursive: true, force: true });
      await writeFile(join(root, 'dummy.txt'), 'ok');
      const preview = {
        sessionId: 's1',
        sessionDir: join(root, 'session'),
        files: ['agents/main/wire.jsonl', 'state.json'],
        requestId: 'req-latest-42',
      };
      const exportMock = vi.fn(async ({ outputPath }: { outputPath?: string }) => {
        await writeFile(outputPath!, 'session archive bytes');
        return {
          zipPath: outputPath!,
          entries: ['manifest.json', 'state.json'],
          sessionDir: join(root, 'session'),
          manifest: {} as never,
        };
      });

      const svc = service({
        providers: {
          acme: {
            type: 'kimi',
            baseUrl: 'https://registry.example.test/v1',
            apiKey: 'YOUR_API_KEY',
            feedbackUrl: at('/registry/v1/feedback'),
          },
        },
        models: {
          'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 },
        },
        bootstrap: { cacheDir, logsDir },
        sessionExport: {
          preview: async () => preview,
          export: exportMock,
        },
      });

      await expect(svc.availability('acme/k3', 's1')).resolves.toEqual({
        kind: 'ready',
        session: {
          sessionId: 's1',
          sessionDir: join(root, 'session'),
          files: ['agents/main/wire.jsonl', 'state.json'],
        },
      });

      const result = await svc.submit(
        {
          ...SUBMIT,
          attachmentLevel: 'logs+codebase',
          workDir: root,
        },
        'acme/k3',
      );

      expect(result).toEqual({ kind: 'ok', feedbackId: 1 });
      const [feedback] = services.feedback();
      expect(feedback?.body).toMatchObject({ info: { request_id: 'req-latest-42' } });
      expect(exportMock).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 's1',
          includeGlobalLog: true,
          version: '1.0.0',
        }),
      );
      const uploads = new Map(feedback?.uploads.map((upload) => [upload.request['file_name'], upload]));
      expect([...uploads.keys()].toSorted()).toEqual(['repo.zip', 'session.zip']);
      expect(new TextDecoder().decode(uploads.get('session.zip')?.bytes)).toBe('session archive bytes');
      expect([...uploads.values()].every((upload) => upload.completion !== undefined)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('honors attachmentLevel none without uploading archives', async () => {
    const exportMock = vi.fn();

    const svc = service({
      providers: {
        acme: {
          type: 'kimi',
          baseUrl: 'https://registry.example.test/v1',
          apiKey: 'YOUR_API_KEY',
          feedbackUrl: at('/registry/v1/feedback'),
        },
      },
      models: {
        'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 },
      },
      sessionExport: {
        export: exportMock,
      },
    });

    await expect(
      svc.submit({ ...SUBMIT, attachmentLevel: 'none' }, 'acme/k3'),
    ).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    expect(exportMock).not.toHaveBeenCalled();
  });

  it('marks attachmentFailed when session export fails after feedback submission succeeds', async () => {
    const root = await mkdtemp(join(tmpdir(), 'feedback-svc-partial-'));
    try {

      const svc = service({
        providers: {
          acme: {
            type: 'kimi',
            baseUrl: 'https://registry.example.test/v1',
            apiKey: 'YOUR_API_KEY',
            feedbackUrl: at('/registry/v1/feedback'),
          },
        },
        models: {
          'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 },
        },
        bootstrap: { cacheDir: join(root, 'cache'), logsDir: join(root, 'logs') },
        sessionExport: {
          export: async () => {
            throw new Error('session not found');
          },
        },
      });

      const result = await svc.submit({ ...SUBMIT, attachmentLevel: 'logs' }, 'acme/k3');
      expect(result).toEqual({ kind: 'ok', feedbackId: 1, attachmentFailed: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  const acme = (provider: Partial<ProviderConfig>) => ({
    providers: { acme: { type: 'openai' as const, feedbackUrl: at('/registry/v1/feedback'), ...provider } },
    models: { 'acme/k3': { provider: 'acme', model: 'k3', maxContextSize: 131072 } },
  });

  it('sends the key from the environment variable the provider names, and asks for it when it is missing', async () => {
    vi.stubEnv('ACME_KEY', '');
    const svc = service(acme({ apiKeyEnv: 'ACME_KEY' }));
    const missing = {
      kind: 'error',
      message: 'Provider "acme" declares api_key_env = "ACME_KEY" in config.toml, but the environment variable is not set or is empty.',
    };

    await expect(svc.availability('acme/k3')).resolves.toEqual(missing);
    await expect(svc.submit(SUBMIT)).resolves.toEqual(missing);
    expect(services.requests()).toEqual([]);

    vi.stubEnv('ACME_KEY', 'YOUR_API_KEY');
    await expect(svc.submit(SUBMIT)).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    expect(services.requests('feedback')[0]?.authorization).toBe('Bearer YOUR_API_KEY');
  });

  it.each([
    {
      label: 'no credential',
      provider: {},
      message: 'Provider "acme" declares feedback_url but has no usable credential.',
    },
    {
      label: 'two credentials',
      provider: { apiKey: 'YOUR_API_KEY', apiKeyEnv: 'ACME_KEY' },
      message: 'Provider "acme" has both apiKey and apiKeyEnv set in config.toml - they are mutually exclusive. Remove one.',
    },
  ])('explains a provider with $label instead of sending feedback elsewhere', async ({ provider, message }) => {
    const svc = service(acme(provider));

    await expect(svc.availability('acme/k3')).resolves.toEqual({ kind: 'error', message: expect.stringContaining(message) });
    await expect(svc.submit(SUBMIT)).resolves.toEqual({ kind: 'error', message: expect.stringContaining(message) });
    expect(services.requests()).toEqual([]);
  });

  it('checks a signed-in provider with the stored session and sends feedback with a renewed one', async () => {
    const oauth = { storage: 'file', key: 'oauth/acme' } as const;
    const getCachedAccessToken = vi.fn(async () => 'stored-token');
    const resolveTokenProvider = vi.fn(() => ({ getAccessToken: async () => 'renewed-token' }));
    const svc = service({ ...acme({ oauth }), oauth: { getCachedAccessToken, resolveTokenProvider } });

    await expect(svc.availability('acme/k3')).resolves.toEqual({ kind: 'ready' });
    expect(resolveTokenProvider).not.toHaveBeenCalled();
    await expect(svc.submit(SUBMIT)).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    expect(resolveTokenProvider).toHaveBeenCalledExactlyOnceWith('acme', oauth);
    expect(services.requests('feedback')[0]?.authorization).toBe('Bearer renewed-token');
  });

  it('reports a Kimi session that cannot be renewed', async () => {
    const svc = service({
      oauth: {
        resolveTokenProvider: () => ({
          getAccessToken: async () => {
            throw new Error('Sign in again to continue.');
          },
        }),
      },
    });

    await expect(svc.submit(SUBMIT)).resolves.toEqual({ kind: 'error', message: 'Sign in again to continue.' });
    expect(services.requests()).toEqual([]);
  });

  it('stays available when the session files cannot be listed', async () => {
    const preview = vi.fn(async () => {
      throw new Error('session not found');
    });
    const svc = service({ ...acme({ apiKey: 'YOUR_API_KEY' }), sessionExport: { preview } });

    await expect(svc.availability('acme/k3', 's1')).resolves.toEqual({ kind: 'ready' });
    await expect(svc.submit(SUBMIT)).resolves.toEqual({ kind: 'ok', feedbackId: 1 });
    expect(preview.mock.calls).toEqual([['s1'], ['s1']]);
    expect(JSON.parse(services.requests('feedback')[0]!.body)).not.toHaveProperty('info');
  });

  it.each([
    { label: 'the key is revoked before the upload starts', revokedDuring: 'export', stored: undefined, reason: 'invalid access token' },
    { label: 'the key is revoked while the archive uploads', revokedDuring: 'storage', stored: 'session archive bytes', reason: 'invalid access token' },
    { label: 'the project folder is gone', revokedDuring: undefined, stored: 'session archive bytes', reason: 'gone' },
  ])('keeps the feedback and notes the failed attachment when $label', async ({ revokedDuring, stored, reason }) => {
    const root = await mkdtemp(join(tmpdir(), 'feedback-svc-refused-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    services = createKimiServices({ accessToken: 'YOUR_API_KEY' });
    vi.stubGlobal('fetch', services.fetch);
    const upload = revokedDuring === 'storage' ? services.holdNext('storage') : undefined;
    const svc = service({
      ...acme({ apiKey: 'YOUR_API_KEY' }),
      bootstrap: { cacheDir: join(root, 'cache'), logsDir: join(root, 'logs') },
      sessionExport: {
        export: async ({ outputPath }) => {
          await writeFile(outputPath!, 'session archive bytes');
          if (revokedDuring === 'export') services.expireAccessToken();
          return { zipPath: outputPath!, entries: [], sessionDir: root, manifest: {} as never };
        },
      },
    });

    const submitted = svc.submit({
      ...SUBMIT,
      attachmentLevel: revokedDuring === undefined ? 'logs+codebase' : 'logs',
      workDir: revokedDuring === undefined ? join(root, 'gone') : undefined,
    });
    await upload?.reached();
    if (upload !== undefined) services.expireAccessToken();
    upload?.release();

    await expect(submitted).resolves.toEqual({ kind: 'ok', feedbackId: 1, attachmentFailed: true });
    const [feedback] = services.feedback();
    expect(feedback?.body).toMatchObject({ content: SUBMIT.content });
    expect(feedback?.uploads.map(({ bytes }) => Buffer.from(bytes ?? []).toString())).toEqual(stored === undefined ? [] : [stored]);
    await expect(readFile(join(root, 'logs', 'feedback-upload.log'), 'utf8')).resolves.toContain(reason);
    const cached = await readdir(join(root, 'cache'), { recursive: true });
    expect(cached.filter((name) => name.endsWith('.zip'))).toEqual([]);
  });
});
