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
  MASTER_ENV,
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
  { surface: 'desktop', profile: 'desktop', otherProfile: 'cli' },
  { surface: 'web', profile: 'cli', otherProfile: 'desktop' },
] as const)('document preview flag on $surface', ({ surface, profile, otherProfile }) => {
  it('registers the experimental flag disabled and keeps it off with the profile beta switch', async () => {
    const { flags, config } = await startFlags(surface);

    expect(flags.registry.get(FLAG_ID)?.stages).toEqual({
      desktop: 'experimental',
      web: 'experimental',
    });
    expect(flags.explainAll()).toContainEqual(
      expect.objectContaining({
        id: FLAG_ID,
        stage: 'experimental',
        effectTiming: 'immediate',
        enabled: false,
        active: false,
        source: 'default',
        env: FLAG_ENV,
      }),
    );
    expect(flags.snapshot()[FLAG_ID]).toBe(false);

    await config.set(EXPERIMENTAL_SECTION, { [profile]: { beta: true } });

    expect(flags.betaState().enabled).toBe(true);
    expect(flags.snapshot()[FLAG_ID]).toBe(false);
  });

  it('applies only the host profile setting and updates immediately', async () => {
    const { flags, config } = await startFlags(surface);

    await config.set(EXPERIMENTAL_SECTION, { [otherProfile]: { [FLAG_ID]: true } });
    expect(flags.snapshot()[FLAG_ID]).toBe(false);

    await config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: true } });
    expect(flags.explain(FLAG_ID)).toMatchObject({ enabled: true, active: true, source: 'config' });
    expect(flags.snapshot()[FLAG_ID]).toBe(true);

    await expect(
      config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: 'true' } }),
    ).rejects.toThrow(/document_preview/);
    expect(flags.snapshot()[FLAG_ID]).toBe(true);

    await config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: false } });
    expect(flags.snapshot()[FLAG_ID]).toBe(false);
  });

  it('ignores the beta master environment switch', async () => {
    const { flags } = await startFlags(surface, { [MASTER_ENV]: '1' });

    expect(flags.betaState().enabled).toBe(true);
    expect(flags.snapshot()[FLAG_ID]).toBe(false);
  });

  it('honors the feature environment switch over its profile setting', async () => {
    const { flags, config } = await startFlags(surface, { [FLAG_ENV]: '1' });

    await config.set(EXPERIMENTAL_SECTION, { [profile]: { [FLAG_ID]: false } });
    expect(flags.explain(FLAG_ID)).toMatchObject({ enabled: true, active: true, source: 'env' });
    expect(flags.snapshot()[FLAG_ID]).toBe(true);
  });
});
