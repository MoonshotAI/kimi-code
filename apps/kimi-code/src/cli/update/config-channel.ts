import { createKimiHarness, resolveKimiHome } from '@moonshot-ai/kimi-code-sdk';

import { createKimiCodeHostIdentity } from '#/cli/host-identity';

import type { UpdateChannel } from './types';

export async function loadConfiguredUpdateChannel(version: string): Promise<UpdateChannel | undefined> {
  const harness = createKimiHarness({
    homeDir: resolveKimiHome(),
    identity: createKimiCodeHostIdentity(version),
  });
  try {
    const config = await harness.getConfig();
    return config.updateChannel;
  } catch {
    return undefined;
  } finally {
    await harness.close().catch(() => {});
  }
}
