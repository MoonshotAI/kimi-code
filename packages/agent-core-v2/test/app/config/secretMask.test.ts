import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';

import {
  formatSecretPreview,
  maskConfigSecrets,
  type RestoreConfigSecretsResult,
  redactSecretValues,
  restoreConfigSecrets,
} from '#/app/config/secretMask';

function mustRestoreOk(result: RestoreConfigSecretsResult): Extract<RestoreConfigSecretsResult, { ok: true }> {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`Expected restore success, got: ${result.error}`);
  return result;
}

function mustRestoreError(result: RestoreConfigSecretsResult): string {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('Expected restore failure');
  return result.error;
}

const RICH_CONFIG = [
  '# top comment — keep exact formatting',
  'default_model = "kimi-code"',
  '',
  '[providers.openai]',
  'type = "openai"',
  'base_url   =   "https://user:p%40ss123@api.example.com/v1?api_key=qsecret123456&region=us"',
  'api_key = \'sk-lit-1234567890\'',
  'api_key_env = "OPENAI_API_KEY"',
  'oauth = { storage = "file", key = "kimi-code/openai", oauth_host = "https://auth.example.com" }',
  'custom_headers = { Authorization = "Bearer my-bearer-token-abcdef", "X-Org" = "acme-org", "X-Api-Key" = "hdr-key-99999" }',
  'env = { OPENAI_API_KEY = "sk-env-123456789", LOG_LEVEL = "debug", DATABASE_URL = "postgres://db:dbpass999@localhost:5432/app" }',
  '',
  '[providers.second]',
  'api_key = "sk-shared-secret-1234"',
  '',
  '[providers.third]',
  'api_key = "sk-shared-secret-1234"',
  '',
  '[models.m]',
  'provider = "openai"',
  'model = "gpt-test"',
  'api_key = "sk-\\"quoted\\"\\\\path\\n1234567"',
  '',
  '[[hooks]]',
  'event = "PreToolUse"',
  'command = """',
  'curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c" https://hooks.example.com/run',
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIItestprivatekeybody123456789',
  '-----END RSA PRIVATE KEY-----',
  '"""',
  '',
].join('\r\n');

const ALL_RICH_SECRETS = [
  'p%40ss123',
  'qsecret123456',
  'sk-lit-1234567890',
  'my-bearer-token-abcdef',
  'hdr-key-99999',
  'sk-env-123456789',
  'dbpass999',
  'sk-shared-secret-1234',
  'sk-"quoted"\\path\n1234567',
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  'MIItestprivatekeybody123456789',
];

describe('maskConfigSecrets', () => {
  it('masks secret values and leaves non-secret structure, comments and env references visible', () => {
    const result = maskConfigSecrets(RICH_CONFIG);

    for (const secret of ALL_RICH_SECRETS) {
      expect(result.maskedText).not.toContain(secret);
    }
    for (const visible of [
      '# top comment — keep exact formatting',
      'default_model = "kimi-code"',
      'base_url   =   "https://user:',
      '@api.example.com/v1?',
      'region=us"',
      'api_key_env = "OPENAI_API_KEY"',
      'key = "kimi-code/openai"',
      'https://auth.example.com',
      '"X-Org" = "acme-org"',
      'LOG_LEVEL = "debug"',
      'localhost:5432/app',
      'curl -H "Authorization: Bearer ',
      'https://hooks.example.com/run',
      'model = "gpt-test"',
    ]) {
      expect(result.maskedText).toContain(visible);
    }
    expect(result.maskedText).toContain('\r\n');
  });

  it('restores masked text losslessly so parsed TOML equals the original', () => {
    const masked = maskConfigSecrets(RICH_CONFIG);
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));

    expect(parseToml(restored.text)).toEqual(parseToml(RICH_CONFIG));
    expect(restored.text).toContain('# top comment — keep exact formatting');
    expect(restored.text).toContain('base_url   =   ');
  });

  it('returns byte-identical text when whole-value secrets and adjacent lines are unedited', () => {
    const text = [
      '# keep my comment',
      'api_key = \'sk-literal-1234567890\'',
      'display_name = "plain"',
      '',
      '[providers.b]',
      'api_key = "sk-double-1234567890"',
      '',
    ].join('\r\n');
    const masked = maskConfigSecrets(text);
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(restored.text).toBe(text);
  });

  it('is deterministic and reuses one token per identical secret value', () => {
    const first = maskConfigSecrets(RICH_CONFIG);
    const second = maskConfigSecrets(RICH_CONFIG);

    expect(first.maskedText).toBe(second.maskedText);
    expect([...first.tokenValues.entries()]).toEqual([...second.tokenValues.entries()]);

    const lines = first.maskedText.split('\r\n');
    const secondProviderIdx = lines.findIndex((line) => line === '[providers.second]');
    const thirdProviderIdx = lines.findIndex((line) => line === '[providers.third]');
    const secondKeyLine = lines[secondProviderIdx + 1] ?? '';
    const thirdKeyLine = lines[thirdProviderIdx + 1] ?? '';
    expect(secondKeyLine).toBe(thirdKeyLine);
    expect(secondKeyLine).toMatch(/"__KIMI_SECRET_[a-z0-9_]+_\d+__"/);
  });

  it.each([
    { input: 'api_key = "abc123"\napi_key_env = "OPENAI_API_KEY"\n', hidden: ['abc123'], visible: ['OPENAI_API_KEY'] },
    { input: 'apiKey = "camel-secret"\nAPI_KEY = "upper-secret"\nAPIKEY = "opaqueupperkey1234567"\n', hidden: ['camel-secret', 'upper-secret', 'opaqueupperkey1234567'], visible: [] },
    { input: 'token_type = "Bearer"\nauth = "oauth"\nauthor = "somebody"\nmax_tokens_note = "2048"\npass_mode = "strict"\n', hidden: [], visible: ['"Bearer"', '"oauth"', '"somebody"', '"2048"', '"strict"'] },
    { input: '[oauth]\nkey = "keyring-item-id"\nstorage = "keyring"\n', hidden: [], visible: ['keyring-item-id', 'keyring'] },
    { input: 'base_url = "https://api.example.com/v1?key=googlekey123&ok=1"\n', hidden: ['googlekey123'], visible: ['https://api.example.com/v1', 'ok=1'] },
    { input: 'url = "https://cb.example.com/#access_token=fragtoken123456789"\n', hidden: ['fragtoken123456789'], visible: ['https://cb.example.com/#access_token='] },
    { input: 'command = "deploy --api-key=plainflagkey99 --token tokopaque987654321 --password pwopaque12345678 --env prod"\n', hidden: ['plainflagkey99', 'tokopaque987654321', 'pwopaque12345678'], visible: ['deploy', '--env prod'] },
    { input: 'command = "run --token --verbose"\n', hidden: [], visible: ['--verbose'] },
    { input: 'headers = { "X-Auth-Token" = "tok-abcdefgh", Accept = "application/json" }\n', hidden: ['tok-abcdefgh'], visible: ['application/json'] },
    { input: '[providers.p]\ncustom_headers = { "X-Custom-Auth" = "authtokenopaque998877", "X-Org" = "acme" }\n', hidden: ['authtokenopaque998877'], visible: ['"X-Org" = "acme"'] },
    { input: '[environments.e]\nenv = { MYSQL_PWD = "pwsecretvalue9876", PGPASS = "pgpassvalue123456", APIKEY_ENV = "MY_ENV_VAR" }\n', hidden: ['pwsecretvalue9876', 'pgpassvalue123456'], visible: ['MY_ENV_VAR'] },
  ])('applies key and content rules to %j', ({ input, hidden, visible }) => {
    const result = maskConfigSecrets(input);
    for (const item of hidden) expect(result.maskedText).not.toContain(item);
    for (const item of visible) expect(result.maskedText).toContain(item);
    const restored = mustRestoreOk(restoreConfigSecrets(result.maskedText, result));
    expect(parseToml(restored.text)).toEqual(parseToml(input));
  });

  it('masks secrets in comments and repeated known key values and restores both', () => {
    const secret = 'opaque-custom-secret-123456';
    const text = [
      `# old ${secret} note`,
      '[providers.a]',
      `api_key = "${secret}"`,
      'note = "remember this key"',
      'desc = "same value used here too"',
      '',
    ].join('\n').replace('same value used here too', secret);

    const masked = maskConfigSecrets(text);
    expect(masked.maskedText).not.toContain(secret);
    expect(masked.maskedText).toContain('# old __KIMI_SECRET_local_1__ note');

    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(restored.text).toBe(text);
    expect(parseToml(restored.text)).toEqual(parseToml(text));
  });

  it('handles TOML 1.1 syntax accepted by smol-toml and doctor', () => {
    const text = [
      '[providers.demo]',
      'display_name = "\\x41cme"',
      'custom_headers = {',
      '  "X-Region" = "eu",',
      '}',
      '',
    ].join('\n');
    const masked = maskConfigSecrets(text);
    expect(masked.maskedText).toContain('"X-Region" = "eu"');
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(parseToml(restored.text)).toEqual(parseToml(text));
  });

  it('accepts and strips UTF-8 BOM without corrupting values or offsets', () => {
    const text = '\uFEFFapi_key = "sk-bom-secret-123456789"\r\nkeep = "yes"\r\n';
    const masked = maskConfigSecrets(text);
    expect(masked.maskedText.startsWith('﻿')).toBe(false);
    expect(masked.maskedText).not.toContain('sk-bom-secret-123456789');
    const restored = mustRestoreOk(restoreConfigSecrets(`\uFEFF${masked.maskedText}`, masked));
    expect(restored.text).not.toContain('\uFEFF');
    expect(parseToml(restored.text)).toEqual(parseToml(text.replace(/^\uFEFF/, '')));
  });

  it('rejects malformed source TOML by throwing', () => {
    expect(() => maskConfigSecrets('token = "tok\n')).toThrow();
  });

  it('avoids collisions with placeholder-like text already present in the file', () => {
    const text = 'note = "__KIMI_SECRET_local_1__"\napi_key = "sk-real-api-key-123456"\n';
    const masked = maskConfigSecrets(text, { nonce: 'fixednonce' });

    expect(masked.tokenValues.get('__KIMI_SECRET_fixednonce_1__')).toBe('sk-real-api-key-123456');
    expect(masked.maskedText).toContain('note = "__KIMI_SECRET_local_1__"');
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(restored.text).toBe(text);
  });

  it('supports keeping, rotating, moving, and reusing tokens during edits', () => {
    const source = [
      '[providers.a]',
      'api_key = "sk-key-A-12345678"',
      '[providers.b]',
      'api_key = "sk-key-B-87654321"',
      '',
    ].join('\n');
    const masked = maskConfigSecrets(source);
    const parsed = parseToml(masked.maskedText) as {
      providers: Record<string, { api_key: string }>;
    };
    const tokenA = parsed.providers['a']!.api_key;
    const tokenB = parsed.providers['b']!.api_key;

    const edited = [
      '[providers.b]',
      'api_key = "__REPLACED__"',
      '[providers.c]',
      'api_key = "' + tokenA + '"',
      '[providers.a]',
      'api_key = "sk-brand-new-key-42"',
      '[providers.extra]',
      'api_key = "' + tokenA + '"',
      '',
    ]
      .join('\n')
      .replace('"__REPLACED__"', `"${tokenB}"`);

    const restored = mustRestoreOk(restoreConfigSecrets(edited, masked));
    expect(restored.resolvedCount).toBe(3);
    expect(parseToml(restored.text)).toEqual({
      providers: {
        b: { api_key: 'sk-key-B-87654321' },
        c: { api_key: 'sk-key-A-12345678' },
        a: { api_key: 'sk-brand-new-key-42' },
        extra: { api_key: 'sk-key-A-12345678' },
      },
    });
  });

  it('handles tokens embedded inside larger string values with special characters', () => {
    const masked = maskConfigSecrets('[providers.a]\napi_key = "sk-part\\"quote-12345"\n');
    const token = [...masked.tokenValues.keys()][0]!;
    const draft = `[providers.a]\nbase_url = "https://x.test/api?token=${token}"\n`;
    const restored = mustRestoreOk(restoreConfigSecrets(draft, masked));
    expect(parseToml(restored.text)).toEqual({
      providers: { a: { base_url: 'https://x.test/api?token=sk-part"quote-12345' } },
    });
  });

  it('resolves secrets when a hook command holds a masked substring and keeps other content intact', () => {
    const secret = 'tok-abcd1234efgh';
    const masked = maskConfigSecrets(`[[hooks]]\ncommand = "curl -H 'Authorization: Bearer ${secret}' https://api.example.com"\n`);
    expect(masked.maskedText).not.toContain(secret);
    expect(masked.maskedText).toContain("curl -H 'Authorization: Bearer __KIMI_SECRET_local_1__' https://api.example.com");

    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(restored.text).toContain(secret);
  });

  it.each([
    {
      name: 'unknown token in a string value',
      draft: 'api_key = "__KIMI_SECRET_local_99__"\n',
      expectedError: '__KIMI_SECRET_local_99__',
    },
    {
      name: 'unknown token in a comment',
      draft: '# __KIMI_SECRET_local_99__\napi_key = "sk-new"\n',
      expectedError: '__KIMI_SECRET_local_99__',
    },
  ])('refuses $name without leaking real secrets', ({ draft, expectedError }) => {
    const realSecret = 'sk-ultra-secret-value-123';
    const masked = maskConfigSecrets(`api_key = "${realSecret}"\n`);
    const error = mustRestoreError(restoreConfigSecrets(draft, masked));
    expect(error).toContain(expectedError);
    expect(error).not.toContain(realSecret);
  });

  it('refuses tokens from an older draft nonce instead of writing them into real config', () => {
    const source = 'api_key = "sk-real-old-draft-123456"\n';
    const first = maskConfigSecrets(source, { nonce: 'oldnonce' });
    const second = maskConfigSecrets(source, { nonce: 'newnonce' });

    const error = mustRestoreError(restoreConfigSecrets(first.maskedText, second));
    const oldTokenMatch = first.maskedText.match(/__KIMI_SECRET_[^"\s]+/);
    expect(oldTokenMatch).not.toBeNull();
    expect(error).toContain(oldTokenMatch![0]);
    expect(error).not.toContain('sk-real-old-draft-123456');
  });

  it('rejects a tokenValues map that does not match the passed nonce', () => {
    const masked = maskConfigSecrets('api_key = "sk-nonce-mismatch-1234"\n', { nonce: 'aaa' });
    const error = mustRestoreError(
      restoreConfigSecrets(masked.maskedText, { ...masked, nonce: 'bbb' }),
    );
    expect(error).toContain('do not match');
  });

  it('refuses invalid TOML candidates without leaking secrets from the draft', () => {
    const realSecret = 'sk-broken-line-secret-998877';
    const masked = maskConfigSecrets(`api_key = "${realSecret}"\n`);
    const error = mustRestoreError(restoreConfigSecrets(`[providers\napi_key = "${realSecret}"\n`, masked));
    expect(error).toContain('Candidate is not valid TOML');
    expect(error).not.toContain(realSecret);
  });

  it('masks a literal secret that looks like a placeholder token', () => {
    const text = 'api_key = "__KIMI_SECRET_local_1__"\n';
    const masked = maskConfigSecrets(text);
    const token = [...masked.tokenValues.keys()][0]!;
    expect(token).not.toBe('__KIMI_SECRET_local_1__');
    expect(masked.tokenValues.get(token)).toBe('__KIMI_SECRET_local_1__');
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(restored.text).toBe(text);
  });
});

describe('multiline and preview edge cases', () => {
  it('keeps multiline strings on multiple lines and round-trips special characters exactly', () => {
    const withCr = [
      '[hooks_test]',
      'note = "unchanged"',
      "script = '''",
      'echo "hello \\"triple\\"" and literal \\ backslash',
      'crlf line below',
      '-----BEGIN PRIVATE KEY-----',
      'pem-body-123456',
      '-----END PRIVATE KEY-----',
      "'''",
      '',
    ].join('\r\n');
    const masked = maskConfigSecrets(withCr);
    expect(masked.maskedText.split(/\r?\n/).length).toBeGreaterThanOrEqual(7);
    expect(masked.maskedText).toContain('note = "unchanged"');
    expect(masked.maskedText).toContain('echo "hello ');
    expect(masked.maskedText).not.toContain('pem-body-123456');

    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(parseToml(restored.text)).toEqual(parseToml(withCr));
  });

  it('handles DEL and control characters in single-line secrets', () => {
    const value = 'sk-ctrl-\u007f-\u0001-1234567890';
    const text = 'api_key = "sk-ctrl-\\u007f-\\u0001-1234567890"\n';
    const masked = maskConfigSecrets(text);
    expect(masked.maskedText).not.toContain(value);
    const restored = mustRestoreOk(restoreConfigSecrets(masked.maskedText, masked));
    expect(parseToml(restored.text)).toEqual({ api_key: value });
  });

  it.each([
    { secret: 'sk-abcdef1234567890wxyz', preview: 'sk-...wxyz' },
    { secret: 'github_pat_11ABCDEFGHIJ1234567890abcd', preview: '...abcd' },
    { secret: 'plain-api-secret-9f8e7d6c', preview: '...7d6c' },
    { secret: 'sk-short', preview: '********' },
    { secret: '12345678', preview: '********' },
    { secret: '123456789012', preview: '...9012' },
  ])('formats non-secret preview for $secret as $preview', ({ secret, preview }) => {
    expect(formatSecretPreview(secret)).toBe(preview);
    expect(formatSecretPreview(secret)).not.toContain(secret);
  });
});

describe('redactSecretValues', () => {
  it('replaces overlapping secrets longest first and ignores empty strings', () => {
    const redacted = redactSecretValues('failed for sk-abcd and sk-abcd-long', ['', 'sk-abcd', 'sk-abcd-long']);
    expect(redacted).toBe('failed for [redacted] and [redacted]');
  });
});
