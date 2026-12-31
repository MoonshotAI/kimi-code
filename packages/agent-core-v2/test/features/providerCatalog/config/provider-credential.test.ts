import { describe, expect, it } from 'vitest';

import {
  declaredProviderCredential,
  reconcileProviderCredentialUpdate,
} from '#/features/providerCatalog/config/provider-credential';

describe('declaredProviderCredential', () => {
  it('returns inline for an apiKey-only provider', () => {
    expect(declaredProviderCredential({ apiKey: 'sk-a' }, 'acme')).toEqual({
      kind: 'inline',
      apiKey: 'sk-a',
    });
  });

  it('returns env for an apiKeyEnv-only provider', () => {
    expect(declaredProviderCredential({ apiKeyEnv: 'ACME_KEY' }, 'acme')).toEqual({
      kind: 'env',
      apiKeyEnv: 'ACME_KEY',
    });
  });

  it('returns none when no credential is declared', () => {
    expect(declaredProviderCredential({}, 'acme')).toEqual({ kind: 'none' });
  });

  it('treats blank credential fields as absent', () => {
    expect(declaredProviderCredential({ apiKey: '  ', apiKeyEnv: 'ACME_KEY' }, 'acme')).toEqual({
      kind: 'env',
      apiKeyEnv: 'ACME_KEY',
    });
    expect(declaredProviderCredential({ apiKey: '', apiKeyEnv: ' ' }, 'acme')).toEqual({
      kind: 'none',
    });
  });

  it.each([
    [{ apiKey: 'sk-a', apiKeyEnv: 'ACME_KEY' }, 'apiKey', 'apiKeyEnv'],
    [{ apiKeyEnv: 'ACME_KEY', oauth: { storage: 'file', key: 'k' } }, 'apiKeyEnv', 'oauth'],
    [{ apiKey: 'sk-a', oauth: { storage: 'file', key: 'k' } }, 'apiKey', 'oauth'],
  ])('rejects %o as a conflict naming both fields', (provider, first, second) => {
    const declared = declaredProviderCredential(provider, 'acme');
    expect(declared.kind).toBe('conflict');
    if (declared.kind !== 'conflict') return;
    expect(declared.message).toContain('acme');
    expect(declared.message).toContain(first);
    expect(declared.message).toContain(second);
  });

  describe('for a provider that belongs to a provider registry', () => {
    it('reads the inline key from the registry', () => {
      expect(
        declaredProviderCredential({ registry: 'corp' }, 'acme', { apiKey: 'sk-reg' }),
      ).toEqual({ kind: 'inline', apiKey: 'sk-reg' });
    });

    it('reads the env binding from the registry', () => {
      expect(
        declaredProviderCredential({ registry: 'corp' }, 'acme', { apiKeyEnv: 'CORP_KEY' }),
      ).toEqual({ kind: 'env', apiKeyEnv: 'CORP_KEY' });
    });

    it('returns none when the registry declares no credential', () => {
      expect(declaredProviderCredential({ registry: 'corp' }, 'acme', {})).toEqual({
        kind: 'none',
      });
    });

    it('rejects a registry that is not configured', () => {
      const declared = declaredProviderCredential({ registry: 'corp' }, 'acme');
      expect(declared.kind).toBe('conflict');
      if (declared.kind !== 'conflict') return;
      expect(declared.message).toContain('"corp"');
      expect(declared.message).toContain('not configured');
    });

    it.each([
      { registry: 'corp', apiKey: 'sk-stale-copy' },
      { registry: 'corp', apiKeyEnv: 'STALE_COPY' },
    ])('ignores the credential copy on %o and reads the registry', (provider) => {
      expect(declaredProviderCredential(provider, 'acme', { apiKey: 'sk-reg' })).toEqual({
        kind: 'inline',
        apiKey: 'sk-reg',
      });
    });

    it('rejects a provider that sets its own oauth', () => {
      const declared = declaredProviderCredential(
        { registry: 'corp', oauth: { storage: 'file', key: 'k' } },
        'acme',
        { apiKey: 'sk-reg' },
      );
      expect(declared.kind).toBe('conflict');
      if (declared.kind !== 'conflict') return;
      expect(declared.message).toContain('oauth');
      expect(declared.message).toContain('[provider_registries.corp]');
    });

    it('rejects a registry that sets both apiKey and apiKeyEnv', () => {
      const declared = declaredProviderCredential({ registry: 'corp' }, 'acme', {
        apiKey: 'sk-reg',
        apiKeyEnv: 'CORP_KEY',
      });
      expect(declared.kind).toBe('conflict');
      if (declared.kind !== 'conflict') return;
      expect(declared.message).toContain('corp');
    });
  });
});

describe('reconcileProviderCredentialUpdate', () => {
  it('rejects an update submitting both fields', () => {
    const result = reconcileProviderCredentialUpdate(
      {},
      { apiKey: 'sk-a', apiKeyEnv: 'ACME_KEY' },
      'acme',
    );
    expect(result.ok).toBe(false);
  });

  it('replaces the existing credential with a submitted apiKeyEnv', () => {
    expect(
      reconcileProviderCredentialUpdate({ apiKey: 'sk-old' }, { apiKeyEnv: 'ACME_KEY' }, 'acme'),
    ).toEqual({ ok: true, apiKeyEnv: 'ACME_KEY' });
  });

  it('replaces the existing credential with a submitted apiKey', () => {
    expect(
      reconcileProviderCredentialUpdate({ apiKeyEnv: 'ACME_KEY' }, { apiKey: 'sk-a' }, 'acme'),
    ).toEqual({ ok: true, apiKey: 'sk-a' });
  });

  it('preserves the existing credential when the update omits both fields', () => {
    expect(
      reconcileProviderCredentialUpdate(
        { apiKey: 'sk-old', apiKeyEnv: 'ACME_KEY' },
        {},
        'acme',
      ),
    ).toEqual({ ok: true, apiKey: 'sk-old', apiKeyEnv: 'ACME_KEY' });
  });

  it('clears only its own field on an explicit blank value', () => {
    expect(
      reconcileProviderCredentialUpdate(
        { apiKey: 'sk-old', apiKeyEnv: 'ACME_KEY' },
        { apiKey: '  ' },
        'acme',
      ),
    ).toEqual({ ok: true, apiKey: undefined, apiKeyEnv: 'ACME_KEY' });
    expect(
      reconcileProviderCredentialUpdate(
        { apiKey: 'sk-old', apiKeyEnv: 'ACME_KEY' },
        { apiKeyEnv: '' },
        'acme',
      ),
    ).toEqual({ ok: true, apiKey: 'sk-old', apiKeyEnv: undefined });
  });
});

describe('declaredProviderCredential with apiKeyCommand', () => {
  it('declares a command credential when set alone', () => {
    expect(
      declaredProviderCredential({ apiKeyCommand: 'pass show kimi' }, 'acme'),
    ).toEqual({ kind: 'command', apiKeyCommand: 'pass show kimi' });
  });

  it('reports mutual-exclusion conflicts for apiKeyCommand', () => {
    const pairs: Array<[Record<string, unknown>, string]> = [
      [{ apiKey: 'sk-a', apiKeyCommand: 'print-key' }, 'has both apiKey and apiKeyCommand'],
      [{ apiKeyEnv: 'ACME_KEY', apiKeyCommand: 'print-key' }, 'has both apiKeyEnv and apiKeyCommand'],
      [{ apiKeyCommand: 'print-key', oauth: { key: 'k' } }, 'has both apiKeyCommand and oauth'],
      [{ apiKey: 'sk-a', apiKeyEnv: 'ACME_KEY', apiKeyCommand: 'print-key' }, 'sets apiKey, apiKeyEnv, apiKeyCommand'],
    ];
    for (const [provider, expected] of pairs) {
      expect(declaredProviderCredential(provider, 'acme')).toMatchObject({
        kind: 'conflict',
        message: expect.stringContaining(expected),
      });
    }
  });

  it('rejects apiKeyCommand on a registry-owned provider', () => {
    const declared = declaredProviderCredential(
      { registry: 'team', apiKeyCommand: 'print-key' },
      'acme',
      { apiKey: 'sk-r' },
    );
    expect(declared).toMatchObject({
      kind: 'conflict',
      message: expect.stringMatching(/api_key_command.*provider_registries\.team/s),
    });
  });
});

describe('reconcileProviderCredentialUpdate with apiKeyCommand', () => {
  it('keeps, replaces and rejects command credentials consistently', () => {
    const existing = { apiKeyCommand: 'pass show kimi' };
    expect(reconcileProviderCredentialUpdate(existing, {}, 'acme')).toEqual({
      ok: true,
      apiKey: undefined,
      apiKeyEnv: undefined,
      apiKeyCommand: 'pass show kimi',
    });
    expect(reconcileProviderCredentialUpdate(existing, { apiKey: 'sk-new' }, 'acme')).toEqual({
      ok: true,
      apiKey: 'sk-new',
    });
    expect(reconcileProviderCredentialUpdate(existing, { apiKeyEnv: 'ACME_KEY' }, 'acme')).toEqual({
      ok: true,
      apiKeyEnv: 'ACME_KEY',
    });
    expect(
      reconcileProviderCredentialUpdate(existing, { apiKeyCommand: '' }, 'acme'),
    ).toMatchObject({ ok: true, apiKeyCommand: undefined });
    expect(
      reconcileProviderCredentialUpdate(
        {},
        { apiKey: 'sk-new', apiKeyCommand: 'print-key' },
        'acme',
      ),
    ).toMatchObject({ ok: false });
  });
});
