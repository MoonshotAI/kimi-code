import {
  CLIENT_UPGRADE_POLICY_CONFIG_NAME,
  clientUpgradePolicySchema,
  type ClientUpgradePolicy,
} from '@moonshot-ai/kimi-code-product/client-configs/node';
import { z } from 'zod';

import { clientConfigs } from '#/utils/client-configs';
import { getUpgradePolicyFile } from '#/utils/paths';
import { readJsonFile, writeJsonFile } from '#/utils/persistence';
import { currentKimiRegion } from '#/utils/region';

const FETCH_TIMEOUT_MS = 2_000;

const channelPolicyShape = {
  cliMinVersion: z.string().nullable(),
  desktopMinVersion: z.string().nullable(),
};

const cachedPolicySchema = z.object({
  region: z.string(),
  policy: z.object({
    ...channelPolicyShape,
    channels: z.record(z.string(), z.object(channelPolicyShape)),
  }),
});

export async function readCachedUpgradePolicy(): Promise<ClientUpgradePolicy | undefined> {
  const cached = await readJsonFile(
    getUpgradePolicyFile(),
    cachedPolicySchema.optional(),
    undefined,
  ).catch(() => undefined);
  return cached?.region === currentKimiRegion() ? cached.policy : undefined;
}

export async function refreshUpgradePolicy(): Promise<ClientUpgradePolicy | undefined> {
  const region = currentKimiRegion();
  const result = await clientConfigs.lookup(CLIENT_UPGRADE_POLICY_CONFIG_NAME, clientUpgradePolicySchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if (result.status === 'failed') return undefined;
  const policy = result.status === 'found' ? result.config : clientUpgradePolicySchema.parse({});
  await writeJsonFile(getUpgradePolicyFile(), cachedPolicySchema, { region, policy }).catch(() => {});
  return policy;
}
