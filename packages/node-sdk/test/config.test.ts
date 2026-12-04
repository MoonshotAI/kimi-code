import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createKimiConfigRpc, loadRuntimeConfigSafe } from '#/index';
import {
  configToTomlData,
  initialThinkingEffort,
  modelDefaultThinkingEffort,
  parseConfigString,
  saveDefaultModel,
  type KimiConfig,
  readConfigFileForUpdate,
  writeConfigFile,
} from '#/config/index';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-sdk-config-'));
  tempDirs.push(dir);
  return dir;
}

const modelConfig = parseConfigString(`
default_model = "default"

[thinking]
effort = "max"

[providers.example]
type = "openai"
api_key = "YOUR_API_KEY"
base_url = "https://api.example.com/v1"

[models.default]
provider = "example"
model = "default-model"
max_context_size = 100000
capabilities = ["thinking"]
support_efforts = ["low", "high", "max"]
default_effort = "high"

[models.other]
provider = "example"
model = "other-model"
max_context_size = 100000
capabilities = ["thinking"]
support_efforts = ["low", "medium", "high"]

[models.plain]
provider = "example"
model = "plain-model"
max_context_size = 100000
`);

describe('initialThinkingEffort', () => {
  it('applies the configured effort only to the default model', () => {
    expect(initialThinkingEffort(modelConfig, 'default')).toBe('max');
    expect(initialThinkingEffort(modelConfig, 'other')).toBe('medium');
    expect(initialThinkingEffort(modelConfig, 'plain')).toBe('off');
  });

  it('falls back to the model default when the default model does not declare the configured effort', () => {
    expect(initialThinkingEffort({ ...modelConfig, defaultModel: 'other' }, 'other')).toBe('medium');
  });

  it('passes the configured effort through for a default model without effort levels', () => {
    expect(initialThinkingEffort({ ...modelConfig, defaultModel: 'plain' }, 'plain')).toBe('max');
  });

  it('is undefined for an alias outside the model table', () => {
    expect(initialThinkingEffort(modelConfig, 'missing')).toBeUndefined();
  });
});

describe('modelDefaultThinkingEffort', () => {
  it('uses the declared default effort, else the middle level, of the given model', () => {
    expect(modelDefaultThinkingEffort(modelConfig.models!['default']!)).toBe('high');
    expect(modelDefaultThinkingEffort(modelConfig.models!['other']!)).toBe('medium');
    expect(modelDefaultThinkingEffort({ ...modelConfig.models!['default']!, defaultEffort: 'ultra' })).toBe('high');
  });

  it('is on for a thinking model without effort levels and off for a model without thinking', () => {
    expect(modelDefaultThinkingEffort({ ...modelConfig.models!['plain']!, capabilities: ['thinking'] })).toBe('on');
    expect(modelDefaultThinkingEffort(modelConfig.models!['plain']!)).toBe('off');
  });
});

describe('saveDefaultModel', () => {
  function storeFor(current: KimiConfig) {
    return { getConfig: vi.fn(async () => current), setConfig: vi.fn(async () => current) };
  }

  it('saves the model with its effort capped at the model default', async () => {
    const store = storeFor({ ...modelConfig, defaultModel: 'other' });

    await expect(saveDefaultModel(store, 'default', 'max')).resolves.toEqual({
      saved: true,
      thinking: { enabled: true, effort: 'high' },
    });
    expect(store.getConfig).toHaveBeenCalledWith({ reload: true });
    expect(store.setConfig).toHaveBeenCalledWith({ defaultModel: 'default', thinking: { enabled: true, effort: 'high' } });
  });

  it('turns thinking off without writing an effort', async () => {
    const store = storeFor(modelConfig);

    await saveDefaultModel(store, 'default', 'off');

    expect(store.setConfig).toHaveBeenCalledWith({ defaultModel: 'default', thinking: { enabled: false } });
  });

  it('keeps the configured effort when only the switch changes on the same default model', async () => {
    const store = storeFor({ ...modelConfig, thinking: { enabled: false, effort: 'max' } });

    await expect(saveDefaultModel(store, 'default', 'low', { keepEffort: true })).resolves.toEqual({
      saved: true,
      thinking: { enabled: true, effort: 'low' },
    });
    expect(store.setConfig).toHaveBeenCalledWith({ defaultModel: 'default', thinking: { enabled: true } });
  });

  it('writes the full effort when the default model changes, even when asked to keep the effort', async () => {
    const store = storeFor({ ...modelConfig, defaultModel: 'other' });

    await saveDefaultModel(store, 'default', 'low', { keepEffort: true });

    expect(store.setConfig).toHaveBeenCalledWith({ defaultModel: 'default', thinking: { enabled: true, effort: 'low' } });
  });

  it('skips the write when the config already holds the model and effort', async () => {
    const store = storeFor({ ...modelConfig, thinking: { enabled: true, effort: 'high' } });

    await expect(saveDefaultModel(store, 'default', 'high')).resolves.toEqual({
      saved: false,
      thinking: { enabled: true, effort: 'high' },
    });
    await expect(saveDefaultModel(store, 'default', 'max', { keepEffort: true })).resolves.toMatchObject({ saved: false });
    expect(store.setConfig).not.toHaveBeenCalled();
  });
});

describe('SDK config TOML', () => {
  it('resolves config paths through the config RPC wrapper', async () => {
    const dir = await makeTempDir();
    const rpc = createKimiConfigRpc();

    await expect(rpc.resolveConfigPath({ homeDir: dir })).resolves.toBe(slashPathOf(join(dir, 'config.toml')));
  });

  it('returns structured validation issues through the config RPC wrapper', async () => {
    const rpc = createKimiConfigRpc();

    await expect(
      rpc.validateConfigToml({
        text: `
[providers.kimi]
type = "kimi"

[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = "large"
`,
        filePath: 'broken.toml',
      }),
    ).rejects.toMatchObject({
      details: {
        validationIssues: [
          {
            path: ['models', 'kimi', 'maxContextSize'],
          },
        ],
      },
    });
  });

  it('reads [permission] dangerous_command_guard and writes a change back to config.toml', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'config.toml');
    await writeFile(file, '[permission]\ndangerous_command_guard = false\n');

    const { config, fileWarnings } = loadRuntimeConfigSafe(file, {});
    expect(fileWarnings).toEqual([]);
    expect(config.permission).toEqual({ dangerousCommandGuard: false });

    await writeConfigFile(file, {
      ...config,
      permission: { ...config.permission, dangerousCommandGuard: true },
    });
    expect(await readFile(file, 'utf-8')).toBe('[permission]\ndangerous_command_guard = true\n');
  });

  it('rejects a non-boolean [permission] dangerous_command_guard the way the engine does', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'config.toml');
    const text = [
      '[permission]',
      'dangerous_command_guard = "false"',
      '',
      '[[permission.rules]]',
      'decision = "deny"',
      'pattern = "Bash(rm *)"',
      '',
    ].join('\n');
    await writeFile(file, text);

    await expect(createKimiConfigRpc().validateConfigToml({ text })).rejects.toMatchObject({
      details: { validationIssues: [{ path: ['permission', 'dangerousCommandGuard'] }] },
    });
    const { config, fileWarnings } = loadRuntimeConfigSafe(file, {});
    expect(config.permission).toBeUndefined();
    expect(fileWarnings).toEqual([
      `Ignored invalid config in ${file}: permission. Run \`kimi doctor\` for details.`,
    ]);
  });

  it.each([
    ['a hook on an event added after the SDK schema', '[[hooks]]\nevent = "TurnStarted"\ncommand = "echo hi"\n'],
    [
      'a model on the google-genai protocol',
      '[providers.g]\ntype = "openai"\n\n[models.g]\nprovider = "g"\nmodel = "gm"\nmax_context_size = 1000\nprotocol = "google-genai"\n',
    ],
  ])('accepts %s the way the engine does and writes it back unchanged', async (_name, text) => {
    const dir = await makeTempDir();
    const file = join(dir, 'config.toml');
    await writeFile(file, text);

    expect(loadRuntimeConfigSafe(file, {}).fileWarnings).toEqual([]);
    await writeConfigFile(file, readConfigFileForUpdate(file));
    expect(await readFile(file, 'utf-8')).toBe(text);
  });

  it('reads [loop_control] with the engine field names and leaves deprecated keys alone on write', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'config.toml');
    const text =
      '[loop_control]\nmax_attempts_per_step = 5\nmax_retries_per_step = 2\nmax_steps_per_run = 42\n';
    await writeFile(file, text);

    expect(loadRuntimeConfigSafe(file, {}).config.loopControl).toEqual({ maxAttemptsPerStep: 5 });
    await writeConfigFile(file, readConfigFileForUpdate(file));
    expect(await readFile(file, 'utf-8')).toBe(text);
  });

  it('rejects an invalid [loop_control] max_attempts_per_step the way the engine does', async () => {
    const dir = await makeTempDir();
    const file = join(dir, 'config.toml');
    const text = '[loop_control]\nmax_attempts_per_step = -1\n';
    await writeFile(file, text);

    await expect(createKimiConfigRpc().validateConfigToml({ text })).rejects.toMatchObject({
      details: { validationIssues: [{ path: ['loopControl', 'maxAttemptsPerStep'] }] },
    });
    const { config, fileWarnings } = loadRuntimeConfigSafe(file, {});
    expect(config.loopControl).toBeUndefined();
    expect(fileWarnings).toEqual([
      `Ignored invalid config in ${file}: loop_control. Run \`kimi doctor\` for details.`,
    ]);
  });

  it('parses a provider api_key_env into camelCase apiKeyEnv', async () => {
    const rpc = createKimiConfigRpc();
    const text = `
[providers.acme]
type = "openai"
api_key_env = "ACME_API_KEY"

[providers.bedrock]
type = "bedrock"

[providers.bedrock.env]
AWS_REGION = "us-east-1"

[models."bedrock/kimi"]
provider = "bedrock"
model = "global.moonshotai.kimi-k3"
protocol = "openai"
max_context_size = 1000000
`;

    await expect(rpc.validateConfigToml({ text })).resolves.toBeUndefined();
    const config = parseConfigString(text);
    expect(config.providers['acme']?.apiKeyEnv).toBe('ACME_API_KEY');
    expect(config.providers['bedrock']).toMatchObject({
      type: 'bedrock',
      env: { AWS_REGION: 'us-east-1' },
    });
    expect(config.models?.['bedrock/kimi']?.protocol).toBe('openai');
  });

  it('keeps a valid [environments] section through parseConfigString', () => {
    const text = `
[environments.dev-box]
type = "ssh"
host = "dev-box"
defaultCwd = "/remote/dev"

[environments.sandbox]
command = "bwrap"
args = ["--unshare-all"]
env = { SANDBOX_TOKEN = "x" }
`;
    const config = parseConfigString(text);
    expect(config.environments?.['dev-box']).toEqual({
      type: 'ssh',
      host: 'dev-box',
      defaultCwd: '/remote/dev',
    });
    expect(config.environments?.['sandbox']).toEqual({
      command: 'bwrap',
      args: ['--unshare-all'],
      env: { SANDBOX_TOKEN: 'x' },
    });
  });

  it('preserves underscored environment ids and camel-cases entry fields', () => {
    const text = `
[environments]
default = "dev_box"

[environments.dev_box]
type = "ssh"
host = "dev-box"
default_cwd = "/remote/dev"
remote_bin = "~/.kimi-code/bin/kimi"
`;
    const config = parseConfigString(text);
    expect(config.environments?.default).toBe('dev_box');
    expect(config.environments?.['dev_box']).toEqual({
      type: 'ssh',
      host: 'dev-box',
      defaultCwd: '/remote/dev',
      remoteBin: '~/.kimi-code/bin/kimi',
    });
  });

  it('preserves and removes model upgrade metadata', () => {
    const config = parseConfigString(`
[models."acme/current"]
provider = "acme"
model = "current"
max_context_size = 131072

[models."acme/current".upgrade]
model = "next"
migration_markdown = "Use {model_to}"
retirement_at = "2030-01-01T00:00:00Z"
`);

    expect(config.models?.['acme/current']?.upgrade).toEqual({
      model: 'next',
      migrationMarkdown: 'Use {model_to}',
      retirementAt: '2030-01-01T00:00:00Z',
    });

    const rawModels = configToTomlData(config)['models'] as Record<
      string,
      { upgrade?: Record<string, unknown> }
    >;
    expect(rawModels['acme/current']?.upgrade).toEqual({
      model: 'next',
      migration_markdown: 'Use {model_to}',
      retirement_at: '2030-01-01T00:00:00Z',
    });

    const current = config.models?.['acme/current'];
    if (current === undefined) throw new Error('missing test model');
    current.upgrade = { model: 'next', migrationMarkdown: 'Use {model_to}' };
    const withoutRetirement = configToTomlData(config)['models'] as Record<
      string,
      { upgrade?: Record<string, unknown> }
    >;
    expect(withoutRetirement['acme/current']?.upgrade).toEqual({
      model: 'next',
      migration_markdown: 'Use {model_to}',
    });

    delete current.upgrade;
    const withoutUpgrade = configToTomlData(config)['models'] as Record<
      string,
      { upgrade?: Record<string, unknown> }
    >;
    expect(withoutUpgrade['acme/current']).not.toHaveProperty('upgrade');
  });

  it('preserves and removes provider search_url and feedback_url', () => {
    const config = parseConfigString(`
[providers.acme]
type = "kimi"
base_url = "https://registry.example.test/v1"
api_key = "YOUR_API_KEY"
search_url = "https://registry.example.test/v1/search"
feedback_url = "https://registry.example.test/v1/feedback"
`);

    expect(config.providers['acme']).toMatchObject({
      searchUrl: 'https://registry.example.test/v1/search',
      feedbackUrl: 'https://registry.example.test/v1/feedback',
    });

    config.providers['acme'] = {
      type: 'kimi',
      baseUrl: 'https://registry.example.test/v1',
      apiKey: 'YOUR_API_KEY',
      searchUrl: 'https://registry.example.test/v1/search',
    };
    const updatedProviders = configToTomlData(config)['providers'] as Record<
      string,
      Record<string, unknown>
    >;
    expect(updatedProviders['acme']).toMatchObject({
      search_url: 'https://registry.example.test/v1/search',
    });
    expect(updatedProviders['acme']).not.toHaveProperty('feedback_url');
  });

  it('keeps a provider display_name when reading and writing the config', () => {
    const config = parseConfigString(`
[providers.acme]
type = "openai"
display_name = "Acme Gateway"
base_url = "https://api.example.test/v1"
`);

    expect(config.providers['acme']?.displayName).toBe('Acme Gateway');
    const providers = configToTomlData(config)['providers'] as Record<string, Record<string, unknown>>;
    expect(providers['acme']?.['display_name']).toBe('Acme Gateway');
  });

  it('preserves comments and table order in writeConfigFile when updating config', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'config.toml');
    const seed = [
      'default_model = "acme/old"',
      '',
      '[providers.acme]',
      'type = "openai"',
      'base_url = "https://api.example.test/v1"',
      'api_key = "YOUR_API_KEY"',
      '',
      '[secondary_model]',
      'default_model = "acme/old"',
      '',
      '# example-hook: managed Kimi hook - do not edit',
      '[[hooks]]',
      'event = "Stop"',
      'command = "example-hook run"',
      '',
    ].join('\n');
    await writeFile(filePath, seed, 'utf-8');
    const config = parseConfigString(seed);
    config.defaultModel = 'acme/new';
    config.models = {
      'acme/new': { provider: 'acme', model: 'new', maxContextSize: 262144 },
    };

    await writeConfigFile(filePath, config);

    const written = await readFile(filePath, 'utf-8');
    expect(written.startsWith('default_model = "acme/new"\n\n[providers.acme]\n')).toBe(true);
    expect(written).toContain('[secondary_model]\ndefault_model = "acme/old"\n');
    expect(
      written.endsWith(
        '\n# example-hook: managed Kimi hook - do not edit\n[[hooks]]\nevent = "Stop"\ncommand = "example-hook run"\n[models."acme/new"]\nprovider = "acme"\nmodel = "new"\nmax_context_size = 262144\n',
      ),
    ).toBe(true);
  });
});
