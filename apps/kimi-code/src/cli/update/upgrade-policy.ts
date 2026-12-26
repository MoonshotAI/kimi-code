import {
  CLIENT_UPGRADE_POLICY_CONFIG_NAME,
  clientUpgradePolicySchema,
  type ClientUpgradePolicy,
} from '@moonshot-ai/kimi-code-product/client-configs/node';
import { z } from 'zod';

import { clientConfigs, clientConfigsBaseUrl } from '#/utils/client-configs';
import { getUpgradePolicyFile } from '#/utils/paths';
import { readJsonFile, writeJsonFile } from '#/utils/persistence';

const FETCH_TIMEOUT_MS = 2_000;
const CACHED_POLICY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

const channelPolicyShape = {
  cliMinVersion: z.string().nullable(),
  desktopMinVersion: z.string().nullable(),
};

const cachedPolicySchema = z.object({
  baseUrl: z.string(),
  fetchedAt: z.number(),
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
  if (cached === undefined || cached.baseUrl !== clientConfigsBaseUrl()) return undefined;
  const age = Date.now() - cached.fetchedAt;
  return age >= 0 && age < CACHED_POLICY_MAX_AGE_MS ? cached.policy : undefined;
}

export async function refreshUpgradePolicy(): Promise<ClientUpgradePolicy | undefined> {
  const baseUrl = clientConfigsBaseUrl();
  const result = await clientConfigs.lookup(CLIENT_UPGRADE_POLICY_CONFIG_NAME, clientUpgradePolicySchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if (result.status === 'failed') return undefined;
  const policy = result.status === 'found' ? result.config : clientUpgradePolicySchema.parse({});
  await writeJsonFile(getUpgradePolicyFile(), cachedPolicySchema, { baseUrl, fetchedAt: Date.now(), policy }).catch(() => {});
  return policy;
}
