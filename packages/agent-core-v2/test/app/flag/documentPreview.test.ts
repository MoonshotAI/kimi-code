import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it, onTestFinished } from 'vitest';

import {
  bootstrap,
  drainLogCloses,
  EXPERIMENTAL_SECTION,
  type ExperimentalSurface,
  IConfigService,
  IFlagService,
  logSeed,
  resolveLoggingConfig,
} from '#/index';

import { stubClientIdentity } from '../bootstrap/stubs';

const FLAG_ID = 'document_preview';
const FLAG_ENV = 'KIMI_CODE_EXPERIMENTAL_DOCUMENT_PREVIEW';

async function startFlags(surface: ExperimentalSurface, env: NodeJS.ProcessEnv = {}) {
  const home = await createTestHome('document-preview-flag');
  onTestFinished(() => home.remove());

  const { app } = bootstrap(
    {
      homeDir: home.dataDir,
      osHomeDir: home.home,
      cwd: home.workspace,
      clientIdentity: stubClientIdentity,
      args: { surface },
      env,
    },
    logSeed(resolveLoggingConfig({ homeDir: home.dataDir, env: { KIMI_LOG_LEVEL: 'off' } })),
  );
  onTestFinished(async () => {
    app.dispose();
    await app.instantiation.disposeAsync();
    await drainLogCloses();
  });

  const flags = app.accessor.get(IFlagService);
  const config = app.accessor.get(IConfigService);
  await Promise.all([config.ready, flags.ready]);
  return { flags, config };
}

describe.each([
  { surface: 'desktop', profile: 'desktop' },
  { surface: 'web', profile: 'cli' },
] as const)('document previews on $surface', ({ surface, profile }) => {
  it('does not expose document preview as an experimental setting', async () => {
    const { flags } = await startFlags(surface);

    expect(flags.registry.get(FLAG_ID)).toBeUndefined();
    expect(flags.explainAll().map((flag) => flag.id)).not.toContain(FLAG_ID);
    expect(flags.snapshot()).not.toHaveProperty(FLAG_ID);
  });

  it.each([true, false])('accepts a saved document preview setting of %s without registering a flag', async (enabled) => {
    const { flags, config } = await startFlags(surface, { [FLAG_ENV]: enabled ? '1' : '0' });

    await config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: enabled } });

    expect(config.get(EXPERIMENTAL_SECTION)).toMatchObject({ [profile]: { [FLAG_ID]: enabled } });
    expect(flags.registry.get(FLAG_ID)).toBeUndefined();
    expect(flags.explainAll().map((flag) => flag.id)).not.toContain(FLAG_ID);
    expect(flags.snapshot()).not.toHaveProperty(FLAG_ID);

    await expect(
      config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: 'true' } }),
    ).rejects.toThrow(/document_preview/);
  });
});
