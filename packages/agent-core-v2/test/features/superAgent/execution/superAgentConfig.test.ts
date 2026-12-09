import { describe, expect, it } from 'bun:test';

import {
  DEFAULT_SUPERAGENT_CONFIG,
  SuperAgentConfigSchema,
  superAgentFromToml,
} from '#/features/superAgent/configSection';
import { feishuSourceDefinitionConfig } from '#/features/superAgent/execution/superAgentService';

describe('superagent model pairing config', () => {
  it('accepts optional model aliases and leaves them unset by default', () => {
    expect(DEFAULT_SUPERAGENT_CONFIG).not.toHaveProperty('routerModel');
    expect(DEFAULT_SUPERAGENT_CONFIG).not.toHaveProperty('workerModel');
    const config = SuperAgentConfigSchema.parse({ routerModel: 'reasoner', workerModel: 'flash' });
    expect(config.routerModel).toBe('reasoner');
    expect(config.workerModel).toBe('flash');
    expect(SuperAgentConfigSchema.safeParse({ workerModel: '' }).success).toBe(false);
    expect(
      SuperAgentConfigSchema.parse(superAgentFromToml({ worker_model: 'flash' })).workerModel,
    ).toBe('flash');
  });
});

describe('superagent review gate config', () => {
  it('defaults the review gate off and accepts an explicit switch', () => {
    expect(DEFAULT_SUPERAGENT_CONFIG.reviewReady).toBe(false);
    expect(SuperAgentConfigSchema.parse({}).reviewReady).toBe(false);
    expect(SuperAgentConfigSchema.parse({ reviewReady: true }).reviewReady).toBe(true);
    expect(SuperAgentConfigSchema.safeParse({ reviewReady: 'yes' }).success).toBe(false);
  });
});

describe('superagent timing config', () => {
  it('accepts optional positive timing fields', () => {
    const config = SuperAgentConfigSchema.parse({
      attentionTtlMs: 1_000,
      workerInactiveMs: 2_000,
      sourceStaleMs: 3_000,
    });

    expect(config.attentionTtlMs).toBe(1_000);
    expect(config.workerInactiveMs).toBe(2_000);
    expect(config.sourceStaleMs).toBe(3_000);
  });

  it('reads snake_case keys from TOML', () => {
    const raw = superAgentFromToml({
      attention_ttl_ms: 1_000,
      worker_inactive_ms: 2_000,
      source_stale_ms: 3_000,
    });

    expect(raw).toEqual({
      attentionTtlMs: 1_000,
      workerInactiveMs: 2_000,
      sourceStaleMs: 3_000,
    });
    const config = SuperAgentConfigSchema.parse(raw);
    expect(config.attentionTtlMs).toBe(1_000);
    expect(config.workerInactiveMs).toBe(2_000);
    expect(config.sourceStaleMs).toBe(3_000);
  });

  it('leaves the timing fields unset by default', () => {
    expect(DEFAULT_SUPERAGENT_CONFIG.attentionTtlMs).toBeUndefined();
    expect(DEFAULT_SUPERAGENT_CONFIG.workerInactiveMs).toBeUndefined();
    expect(DEFAULT_SUPERAGENT_CONFIG.sourceStaleMs).toBeUndefined();
  });

  it('rejects non-positive or fractional timing values', () => {
    for (const key of ['attentionTtlMs', 'workerInactiveMs', 'sourceStaleMs']) {
      for (const value of [0, -1, 1.5]) {
        expect(SuperAgentConfigSchema.safeParse({ [key]: value }).success).toBe(false);
      }
    }
  });

  it('carries the feishu timestamp tolerance into the source config', () => {
    const config = SuperAgentConfigSchema.parse({
      feishu: { appId: 'cli_1', timestampToleranceMs: 30_000 },
    });
    const feishu = config.feishu;
    if (feishu === undefined) throw new Error('missing feishu config');

    expect(feishu.timestampToleranceMs).toBe(30_000);
    expect(feishuSourceDefinitionConfig(feishu)).toMatchObject({
      appId: 'cli_1',
      timestampToleranceMs: 30_000,
    });
    expect(
      SuperAgentConfigSchema.safeParse({ feishu: { appId: 'cli_1', timestampToleranceMs: 0 } })
        .success,
    ).toBe(false);
    expect(
      SuperAgentConfigSchema.safeParse({ feishu: { appId: 'cli_1', timestampToleranceMs: 1.5 } })
        .success,
    ).toBe(false);
    expect(
      feishuSourceDefinitionConfig({ appId: 'cli_1' }),
    ).not.toHaveProperty('timestampToleranceMs');
  });

  it('rejects plaintext feishu secrets and keeps the environment variable names', () => {
    for (const key of ['appSecret', 'verificationToken', 'encryptKey']) {
      expect(
        SuperAgentConfigSchema.safeParse({ feishu: { appId: 'cli_1', [key]: 'plaintext' } }).success,
      ).toBe(false);
    }

    const raw = superAgentFromToml({ feishu: { app_id: 'cli_1', app_secret: 'plaintext' } });
    expect(SuperAgentConfigSchema.safeParse(raw).success).toBe(false);

    const config = SuperAgentConfigSchema.parse({
      feishu: {
        appId: 'cli_1',
        appSecretEnv: 'FEISHU_APP_SECRET',
        verificationTokenEnv: 'FEISHU_VERIFICATION_TOKEN',
        encryptKeyEnv: 'FEISHU_ENCRYPT_KEY',
      },
    });
    const feishu = config.feishu;
    if (feishu === undefined) throw new Error('missing feishu config');

    expect(feishuSourceDefinitionConfig(feishu)).toEqual({
      appId: 'cli_1',
      appSecretEnv: 'FEISHU_APP_SECRET',
      verificationTokenEnv: 'FEISHU_VERIFICATION_TOKEN',
      encryptKeyEnv: 'FEISHU_ENCRYPT_KEY',
    });
  });
});
