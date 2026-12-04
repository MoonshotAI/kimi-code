import { expect, it } from 'vitest';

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
