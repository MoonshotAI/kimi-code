import { expect, it, vi } from 'vitest';

import * as main from '#/index';
import * as lite from '#/lite';

it('is re-exported whole by the main entry, which adds only what runs the engine in process and the deprecated exports', () => {
  const mainExports = new Map(Object.entries(main));
  const mainOnly = [...mainExports.keys()].filter((name) => !(name in lite));
  expect(mainOnly.toSorted()).toEqual([
    'KimiConfigRpcClient',
    'KimiForCodingProvider',
    'SDKRpcClientV2',
    'SECONDARY_DERIVED_MODEL_ALIAS',
    'createKimiConfigRpc',
    'createKimiHarness',
  ]);
  for (const [name, value] of Object.entries(lite)) expect(mainExports.get(name)).toBe(value);
});

async function engineRegistrationOrder(load: () => Promise<unknown>) {
  vi.resetModules();
  await load();
  const [
    { EVENT2_REGISTRY },
    { getConfigSectionContributions },
    { collectScopedServices, createDefaultScopedServices, resolveBootstrapOptions },
    { listProviderDefinitions },
  ] = await Promise.all([
    import('@moonshot-ai/agent-core-v2/app/event/event2'),
    import('@moonshot-ai/agent-core-v2/app/config/configSectionContributions'),
    import('@moonshot-ai/agent-core-v2'),
    import('@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/provider/provider-definition'),
  ]);
  const scopedServices = createDefaultScopedServices(resolveBootstrapOptions({ clientIdentity: { productName: 'test', version: '0.0.0', platform: 'cli' } }));
  return {
    events: [...EVENT2_REGISTRY.keys()],
    configSections: getConfigSectionContributions().map((contribution) => contribution.domain),
    scopedServices: (['app', 'session', 'agent'] as const).flatMap((scope) =>
      collectScopedServices(scope, scopedServices[scope]).map((entry) => `${scope}:${String(entry.id)}`),
    ),
    providerDefinitions: listProviderDefinitions().map((definition) => definition.id),
  };
}

it('loads the engine root before its own modules, so the engine registers in the same order as when the root is loaded alone', async () => {
  const rootAlone = await engineRegistrationOrder(() => import('@moonshot-ai/agent-core-v2'));
  const mainEntry = await engineRegistrationOrder(() => import('#/index'));
  expect(rootAlone.events.length).toBeGreaterThan(0);
  expect(mainEntry).toEqual(rootAlone);
});
