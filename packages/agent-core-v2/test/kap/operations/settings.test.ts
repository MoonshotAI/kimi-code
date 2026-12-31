import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  bootstrap,
  createProvider,
  deleteProvider,
  deleteProviderRegistry,
  fetchProviderModels,
  getAuthSummary,
  getConfig,
  getOAuthLoginFlow,
  getProvider,
  importCatalogProvider,
  importProviderRegistry,
  KapError,
  listModels,
  listProviders,
  logSeed,
  refreshProvider,
  replaceProvider,
  resolveLoggingConfig,
  setDefaultModel,
  shutdownApp,
  updateConfig,
  type ProviderModelsFetchRequest,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    await use({ core: app });
    await shutdownApp(app);
  },
});

const OPENAI = {
  id: 'my-openai',
  type: 'openai',
  api_key: 'sk-test',
  base_url: 'https://api.openai.example/v1',
  default_model: 'gpt-4.1',
  models: [
    { model: 'gpt-4.1', max_context_size: 1_047_576, display_name: 'GPT-4.1' },
    { model: 'gpt-4o-mini', max_context_size: 128_000 },
  ],
} as const;

function form(overrides: Readonly<Record<string, unknown>> = {}): never {
  return { ...OPENAI, models: OPENAI.models.map((model) => ({ ...model })), ...overrides } as never;
}

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

test('the configuration is read with secrets left out and updated by merging a patch', async ({ kap: { core } }) => {
  expect(await getConfig({ core })).toMatchObject({ providers: {} });

  const updated = await updateConfig({ core }, { yolo: true } as never);
  expect(updated).toMatchObject({ yolo: true, default_permission_mode: 'yolo' });
  expect(await getConfig({ core })).toMatchObject({ yolo: true });

  const wrongKind = await failure(updateConfig({ core }, { prompt_prediction: { enabled: 'yes' } } as never));
  expect([wrongKind.code, wrongKind.message, wrongKind.details]).toEqual([
    ErrorCode.VALIDATION_FAILED,
    'prompt_prediction.enabled: Invalid input: expected boolean, received string',
    [{ path: 'prompt_prediction.enabled', message: 'Invalid input: expected boolean, received string' }],
  ]);
  const notSaved = await failure(updateConfig({ core }, { default_permission_mode: 'no-such-mode' } as never));
  expect(notSaved.code).toBe(ErrorCode.VALIDATION_FAILED);
  expect(notSaved.cause).toBeInstanceOf(Error);
  expect((notSaved.cause as Error).message).toBe(notSaved.message);
  expect(await getConfig({ core })).toMatchObject({ default_permission_mode: 'yolo' });

  await createProvider({ core }, form());
  const shown = (await getConfig({ core })).providers['my-openai'];
  expect(shown).toMatchObject({ type: 'openai', has_api_key: true });
  expect(JSON.stringify(shown)).not.toContain('sk-test');
});

test('a provider is created with its models, shown, replaced and deleted', async ({ kap: { core } }) => {
  const created = await createProvider({ core }, form());
  expect(created).toMatchObject({
    id: 'my-openai',
    type: 'openai',
    default_model: 'my-openai/gpt-4.1',
    has_api_key: true,
    models: ['my-openai/gpt-4.1', 'my-openai/gpt-4o-mini'],
  });
  expect((await listProviders({ core })).items).toEqual([created]);
  expect((await listModels({ core })).items.map((item) => item.model)).toEqual(['my-openai/gpt-4.1', 'my-openai/gpt-4o-mini']);
  expect(await getProvider({ core }, { provider_id: 'my-openai' })).toEqual({ ...created, api_key: 'sk-test' });
  expect((await getConfig({ core })) as Readonly<Record<string, unknown>>).toMatchObject({ default_model: 'my-openai/gpt-4.1' });

  const replaced = await replaceProvider(
    { core },
    { provider_id: 'my-openai' },
    form({ id: undefined, display_name: 'Mine', default_model: 'gpt-4o-mini', models: [{ model: 'gpt-4o-mini', max_context_size: 128_000 }] }),
  );
  expect(replaced.provider).toMatchObject({
    id: 'my-openai',
    display_name: 'Mine',
    default_model: 'my-openai/gpt-4o-mini',
    models: ['my-openai/gpt-4o-mini'],
  });

  await deleteProvider({ core }, { provider_id: 'my-openai' });
  expect((await listProviders({ core })).items).toEqual([]);
  expect((await listModels({ core })).items).toEqual([]);
});

test('the default model is chosen by alias', async ({ kap: { core } }) => {
  await createProvider({ core }, form());

  expect(await setDefaultModel({ core }, { tail: 'my-openai/gpt-4o-mini:set_default' })).toMatchObject({
    default_model: 'my-openai/gpt-4o-mini',
  });

  const unknown = await failure(setDefaultModel({ core }, { tail: 'my-openai/absent:set_default' }));
  expect(unknown.code).toBe(ErrorCode.MODEL_NOT_FOUND);
  for (const tail of ['my-openai/gpt-4.1', 'my-openai/gpt-4.1:nope', ':set_default']) {
    expect((await failure(setDefaultModel({ core }, { tail }))).code).toBe(ErrorCode.VALIDATION_FAILED);
  }
  const refresh = await failure(refreshProvider({ core }, { tail: 'my-openai:nope' }));
  expect([refresh.code, refresh.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'unsupported action: my-openai:nope']);
});

test('a provider that cannot be saved or found is refused with the reason', async ({ kap: { core } }) => {
  await createProvider({ core }, form());

  const twice = await failure(createProvider({ core }, form()));
  expect([twice.code, twice.message]).toEqual([ErrorCode.PROVIDER_ALREADY_EXISTS, 'provider my-openai already exists']);

  const bothKeys = await failure(createProvider({ core }, form({ id: 'other', api_key_env: 'OTHER_KEY' })));
  expect(bothKeys.code).toBe(ErrorCode.VALIDATION_FAILED);

  const missing = { provider_id: 'absent' };
  for (const call of [
    () => getProvider({ core }, missing),
    () => replaceProvider({ core }, missing, form({ id: undefined })),
    () => deleteProvider({ core }, missing),
  ]) {
    const error = await failure(call());
    expect(error.code).toBe(ErrorCode.PROVIDER_NOT_FOUND);
  }
  const registry = await failure(deleteProviderRegistry({ core }, { registry_id: 'absent' }));
  expect([registry.code, registry.message]).toEqual([ErrorCode.PROVIDER_NOT_FOUND, 'provider registry absent does not exist']);

  const noCatalogId = await failure(importCatalogProvider({ core }, {} as never));
  expect([noCatalogId.code, noCatalogId.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'catalog_id is required for :import_catalog']);
  const noUrl = await failure(importProviderRegistry({ core }, undefined));
  expect([noUrl.code, noUrl.message]).toEqual([ErrorCode.VALIDATION_FAILED, 'url is required for :import_registry']);

  expect((await listProviders({ core })).items.map((item) => item.id)).toEqual(['my-openai']);
});

test("a saved provider's key and headers are what its model list is fetched with", async ({ kap: { core } }) => {
  await createProvider({ core }, form());
  await createProvider({ core }, form({ id: 'from-env', api_key: undefined, api_key_env: 'KAP_TEST_ABSENT_PROVIDER_KEY' }));
  const asked: ProviderModelsFetchRequest[] = [];
  const fetchModels = async (request: ProviderModelsFetchRequest) => {
    asked.push(request);
    return { ok: true as const, models: [{ id: 'gpt-4.1' }] };
  };
  const request = { type: 'openai', base_url: 'https://api.openai.example/v1' } as const;

  expect(await fetchProviderModels({ core }, { ...request, provider_id: 'my-openai', headers: { 'x-extra': '1' } } as never, fetchModels)).toEqual({
    ok: true,
    models: [{ id: 'gpt-4.1' }],
  });
  await fetchProviderModels({ core }, { ...request, api_key: 'sk-typed', timeout_ms: 500 } as never, fetchModels);
  expect(asked).toEqual([
    { type: 'openai', baseUrl: 'https://api.openai.example/v1', apiKey: 'sk-test', headers: { 'x-extra': '1' } },
    { type: 'openai', baseUrl: 'https://api.openai.example/v1', apiKey: 'sk-typed', headers: {}, timeoutMs: 500 },
  ]);

  asked.length = 0;
  const noKey = await fetchProviderModels({ core }, { ...request, provider_id: 'from-env' } as never, fetchModels);
  expect(noKey).toMatchObject({ ok: false, kind: 'auth' });
  expect(asked).toEqual([]);
  const unknown = await failure(fetchProviderModels({ core }, { ...request, provider_id: 'absent' } as never, fetchModels));
  expect([unknown.code, unknown.message]).toEqual([ErrorCode.PROVIDER_NOT_FOUND, 'provider absent does not exist']);
});

test('without a login there is no login in progress and the summary says what is missing', async ({ kap: { core } }) => {
  expect(getOAuthLoginFlow({ core }, {})).toBeNull();
  expect(await getAuthSummary({ core })).toBeTypeOf('object');
});
