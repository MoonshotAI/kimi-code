import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createTestHome, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { createKimiConfigRpc, createKimiHarness, loadRuntimeConfigSafe } from '#/index';
import {
  configToTomlData,
  KimiConfigSchema,
  parseConfigString,
  readConfigFileForUpdate,
  validateConfig,
  writeConfigFile,
} from '#/config/index';
import { resolvedConfigToKimiConfig } from '#/v2/config-mapper';

import { TEST_IDENTITY } from './test-identity';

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

  it('projects [watch] enabled through resolvedConfigToKimiConfig and keeps it in KimiConfigSchema', () => {
    const projected = resolvedConfigToKimiConfig({ watch: { enabled: false }, cron: { enabled: true } });
    expect(projected.watch).toEqual({ enabled: false });
    expect('cron' in projected).toBe(false);
    expect(KimiConfigSchema.parse(projected).watch).toEqual({ enabled: false });
    expect(validateConfig(projected).watch?.enabled).toBe(false);

    expect(resolvedConfigToKimiConfig({ watch: { enabled: true } }).watch).toEqual({ enabled: true });
    expect(resolvedConfigToKimiConfig({}).watch).toBeUndefined();
    expect(KimiConfigSchema.parse({}).watch).toBeUndefined();
  });

  it('reads and writes [watch] in config.toml consistently with the schema', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    const text = '[watch]\nenabled = false\n';
    await writeFile(file, text);

    expect(parseConfigString(text).watch).toEqual({ enabled: false });
    const loaded = loadRuntimeConfigSafe(file, {});
    expect(loaded.fileWarnings).toEqual([]);
    expect(loaded.config.watch).toEqual({ enabled: false });

    await writeConfigFile(file, { ...loaded.config, watch: { enabled: true } });
    expect(loadRuntimeConfigSafe(file, {}).config.watch).toEqual({ enabled: true });

    const cleared = { ...loadRuntimeConfigSafe(file, {}).config, watch: undefined };
    await writeConfigFile(file, cleared);
    expect(loadRuntimeConfigSafe(file, {}).config.watch).toBeUndefined();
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

  it('reads and writes [auto_review] settings', () => {
    const config = parseConfigString(`
[auto_review]
model = "acme/reviewer"
effort = "low"
timeout_ms = 20000
`);

    expect(config.autoReview).toEqual({
      model: 'acme/reviewer',
      effort: 'low',
      timeoutMs: 20000,
    });
    expect(configToTomlData(config)['auto_review']).toEqual({
      model: 'acme/reviewer',
      effort: 'low',
      timeout_ms: 20000,
    });
  });

  it('reads and updates a config file saved with a byte order mark', async () => {
    const filePath = join(await makeTempDir(), 'config.toml');
    await writeFile(filePath, '\uFEFF# team defaults\ndefault_model = "acme/old"\n', 'utf-8');

    const { config, fileWarnings } = loadRuntimeConfigSafe(filePath, {});
    expect(fileWarnings).toEqual([]);
    expect(config.defaultModel).toBe('acme/old');

    await writeConfigFile(filePath, { ...config, defaultModel: 'acme/new' });
    expect(await readFile(filePath, 'utf-8')).toContain('# team defaults\ndefault_model = "acme/new"\n');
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
    expect(config.secondaryModel).toEqual({ models: { 'acme/old': '' } });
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

  it('adds table-valued and plain secondary model entries after the existing lines and drops removed keys', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'config.toml');
    const seed =
      '# mine\n[secondary_model]\ndefault_model = "acme/a"\nrule = "Cost first."\n\n[secondary_model.models]\n"acme/a" = "first" # keep\n';
    await writeFile(filePath, seed, 'utf-8');
    const config = parseConfigString(seed);
    const models = { 'acme/a': 'first', 'acme/b': { effort: 'low' }, 'acme/c': 'third' };
    config.secondaryModel = { rule: 'Cost first.', models };

    await writeConfigFile(filePath, config);

    const written = await readFile(filePath, 'utf-8');
    expect(written).toBe(
      '# mine\n[secondary_model]\nrule = "Cost first."\n\n[secondary_model.models]\n"acme/a" = "first" # keep\n"acme/c" = "third"\n[secondary_model.models."acme/b"]\neffort = "low"\n',
    );
    expect(parseConfigString(written).secondaryModel?.models).toEqual(models);
  });

  it('serializes secondaryModel through the side-effect-free schema module without importing configSection', async () => {
    const srcConfigDir = resolve(import.meta.dirname, '..', 'src', 'config');
    const [schemaSource, tomlSource] = await Promise.all([
      readFile(join(srcConfigDir, 'schema.ts'), 'utf-8'),
      readFile(join(srcConfigDir, 'toml.ts'), 'utf-8'),
    ]);
    expect(schemaSource).not.toContain('session/subagent/configSection');
    expect(tomlSource).not.toContain('session/subagent/configSection');

    expect(
      configToTomlData({
        providers: {},
        secondaryModel: {
          followMain: true,
          providers: ['acme', 'acme'],
          rule: '   ',
          models: {
            'acme/fast': 'quick',
            'acme/deep': { description: 'hard', effort: 'high' },
          },
        },
      })['secondary_model'],
    ).toEqual({
      follow_main: true,
      providers: ['acme'],
      models: {
        'acme/fast': 'quick',
        'acme/deep': { description: 'hard', effort: 'high' },
      },
    });
  });
});

const DOCUMENTED_CONFIG = `# my settings
default_model = "acme/fast"
default_permission_mode = "manual"
default_plan_mode = false
merge_all_available_skills = true
extra_skill_dirs = ["~/skills"]
extra_agent_dirs = ["~/agents"]
auto_session_title = false
telemetry = true

[provider_registries.llm-example-com]
url = "https://llm.example.com/api.json"
api_key = "YOUR_REGISTRY_KEY"
exclude = ["retired"]

[providers.acme]
type = "openai"
base_url = "https://llm.example.com/openai/v1"
registry = "llm-example-com"
custom_headers = { "X-Team_Name" = "core" }
env = { EXTRA_FLAG = "1" }

[providers."managed:example"]
type = "kimi"
base_url = "https://api.example.com/v1"
oauth = { storage = "file", key = "oauth/example", oauth_host = "https://auth.example.com" }

[models."acme/fast"]
provider = "acme"
model = "fast"
max_context_size = 262144
capabilities = ["thinking", "tool_use"]
support_efforts = ["low", "high"]

[models."acme/fast".overrides]
max_context_size = 131072
capabilities = ["image_in"]
default_effort = "high"

[thinking]
enabled = true
effort = "high"
keep = "all"

[loop_control]
max_attempts_per_step = 10
reserved_context_size = 50000

[task]
keep_alive_on_exit = false

[background]
bash_task_timeout_s = 30
print_background_mode = "drain"

[subagent]
timeout_ms = 60000

[mcp]
startup_timeout_ms = 5000

[image]
max_edge_px = 1024

[experimental.cli]
some_future_flag = true

[services.moonshot_search]
base_url = "https://api.example.com/v1/search"
custom_headers = { "X-Trace_Id" = "abc" }
oauth = { storage = "file", key = "oauth/example" }

[services.moonshot_fetch]
base_url = "https://api.example.com/v1/fetch"
api_key = "YOUR_FETCH_KEY"

[[permission.rules]]
decision = "deny"
scope = "user"
pattern = "Bash(rm -rf*)"

[[hooks]]
event = "PreToolUse"
matcher = "Bash"
command = "node check-bash.mjs"
timeout = 5
`;

describe('a config file that sets every documented section', () => {
  it('reads each section under its camelCase name and leaves names the user chose alone', () => {
    const config = parseConfigString(DOCUMENTED_CONFIG);

    expect(config.providerRegistries).toEqual({
      'llm-example-com': { url: 'https://llm.example.com/api.json', apiKey: 'YOUR_REGISTRY_KEY', exclude: ['retired'] },
    });
    expect(config.providers).toEqual({
      acme: {
        type: 'openai',
        baseUrl: 'https://llm.example.com/openai/v1',
        registry: 'llm-example-com',
        customHeaders: { 'X-Team_Name': 'core' },
        env: { EXTRA_FLAG: '1' },
      },
      'managed:example': {
        type: 'kimi',
        baseUrl: 'https://api.example.com/v1',
        oauth: { storage: 'file', key: 'oauth/example', oauthHost: 'https://auth.example.com' },
      },
    });
    expect(config.models?.['acme/fast']?.overrides).toEqual({
      maxContextSize: 131072,
      capabilities: ['image_in'],
      defaultEffort: 'high',
    });
    expect(config).toMatchObject({
      defaultModel: 'acme/fast',
      autoSessionTitle: false,
      thinking: { enabled: true, effort: 'high', keep: 'all' },
      background: { bashTaskTimeoutS: 30, printBackgroundMode: 'drain' },
      subagent: { timeoutMs: 60000 },
      mcp: { startupTimeoutMs: 5000 },
      image: { maxEdgePx: 1024 },
      experimental: { cli: { some_future_flag: true } },
      services: {
        moonshotSearch: { baseUrl: 'https://api.example.com/v1/search', customHeaders: { 'X-Trace_Id': 'abc' } },
        moonshotFetch: { baseUrl: 'https://api.example.com/v1/fetch', apiKey: 'YOUR_FETCH_KEY' },
      },
    });
  });

  it('changes only the setting that was edited when it is saved', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, DOCUMENTED_CONFIG);
    const config = parseConfigString(DOCUMENTED_CONFIG);

    await writeConfigFile(file, { ...config, subagent: { timeoutMs: 90000 } });

    expect(await readFile(file, 'utf-8')).toBe(DOCUMENTED_CONFIG.replace('timeout_ms = 60000', 'timeout_ms = 90000'));
  });

  it('means the same after it is written to a new file', async () => {
    const file = join(await makeTempDir(), 'fresh', 'config.toml');
    const { raw: _original, ...config } = parseConfigString(DOCUMENTED_CONFIG);

    await writeConfigFile(file, config);

    const { raw: _written, ...reread } = parseConfigString(await readFile(file, 'utf-8'));
    expect(reread).toEqual(config);
  });

  it('drops the entries and credentials that were removed and keeps the rest', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, DOCUMENTED_CONFIG);
    const config = parseConfigString(DOCUMENTED_CONFIG);

    await writeConfigFile(file, {
      ...config,
      providerRegistries: { 'llm-example-com': { url: 'https://llm.example.com/api.json' } },
      providers: { 'managed:example': { type: 'kimi', baseUrl: 'https://api.example.com/v1' } },
      services: { moonshotFetch: { baseUrl: 'https://api.example.com/v1/fetch' } },
      thinking: undefined,
    });

    const written = parseConfigString(await readFile(file, 'utf-8'));
    expect(written.providerRegistries).toEqual({ 'llm-example-com': { url: 'https://llm.example.com/api.json' } });
    expect(written.providers).toEqual({ 'managed:example': { type: 'kimi', baseUrl: 'https://api.example.com/v1' } });
    expect(written.services).toEqual({ moonshotFetch: { baseUrl: 'https://api.example.com/v1/fetch' } });
    expect(written.thinking).toBeUndefined();
    expect(written.raw?.['task']).toEqual({ keep_alive_on_exit: false });
    expect(written.models).toEqual(config.models);
    expect(written.hooks).toEqual(config.hooks);
  });
});

describe('a config file that cannot be used', () => {
  it('is replaced by the defaults, with a warning that names the file and the position of the mistake', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, 'default_model = "acme"\n[providers\n');

    const { config, fileWarnings, fileError } = loadRuntimeConfigSafe(file, {});

    expect(config).toEqual({ providers: {} });
    expect(fileError).toMatchObject({ code: 'config.invalid', message: expect.stringContaining(file) });
    expect(fileWarnings).toHaveLength(1);
    expect(fileWarnings[0]).toContain(`Invalid TOML in ${file}`);
    expect(fileWarnings[0]).toMatch(/\(line 2, column \d+\)\.$/);
    await expect(createKimiConfigRpc().validateConfigToml({ text: await readFile(file, 'utf-8'), filePath: file })).rejects.toMatchObject({
      code: 'config.invalid',
      message: expect.stringContaining(`Invalid TOML in ${file}`),
    });
  });

  it('is reported as unreadable when the path is a directory', async () => {
    const directory = await makeTempDir();

    const { config, fileWarnings, fileError } = loadRuntimeConfigSafe(directory, {});

    expect(config).toEqual({ providers: {} });
    expect(fileError?.code).toBe('config.invalid');
    expect(fileWarnings).toEqual([expect.stringContaining(`Failed to read ${directory}`)]);
  });

  it('is never overwritten by a save, which says to fix it first', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, 'default_model = "unfinished');

    expect(() => readConfigFileForUpdate(file)).toThrow(
      expect.objectContaining({ code: 'config.invalid', message: expect.stringContaining('`kimi doctor`') }),
    );
    await expect(writeConfigFile(file, { providers: {} })).rejects.toMatchObject({ code: 'config.invalid' });
    expect(await readFile(file, 'utf-8')).toBe('default_model = "unfinished');
  });

  it('fails the start instead of being created when its directory cannot exist', async () => {
    const home = await createTestHome('unusable-config');
    const occupied = join(home.root, 'occupied');
    await writeFile(occupied, 'not a directory');
    const harness = createKimiHarness({ homeDir: home.dataDir, configPath: join(occupied, 'config.toml'), identity: TEST_IDENTITY });
    onTestFinished(async () => {
      await harness.close();
      await home.remove();
    });
    await expect(harness.ensureConfigFile()).rejects.toMatchObject({ syscall: 'mkdir' });
    expect(await readFile(occupied, 'utf-8')).toBe('not a directory');
  });
});

describe('a model defined by KIMI_MODEL_* variables', () => {
  const REQUIRED = { KIMI_MODEL_NAME: 'kimi-for-coding', KIMI_MODEL_API_KEY: 'YOUR_API_KEY' };

  it('becomes the default model with the documented defaults', async () => {
    const file = join(await makeTempDir(), 'config.toml');

    const { config, envWarnings } = loadRuntimeConfigSafe(file, REQUIRED);

    expect(envWarnings).toEqual([]);
    const model = config.models?.[config.defaultModel ?? ''];
    expect(model).toMatchObject({ model: 'kimi-for-coding', maxContextSize: 262144, capabilities: ['image_in', 'thinking'] });
    expect(config.providers[model?.provider ?? '']).toEqual({ type: 'kimi', apiKey: 'YOUR_API_KEY', baseUrl: 'https://api.moonshot.ai/v1' });
  });

  it('takes every documented variable', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, '[thinking]\nkeep = "all"\n');

    const { config, envWarnings } = loadRuntimeConfigSafe(file, {
      ...REQUIRED,
      KIMI_MODEL_PROVIDER_TYPE: 'Anthropic',
      KIMI_MODEL_BASE_URL: 'https://api.example.com/v1',
      KIMI_MODEL_MAX_CONTEXT_SIZE: '1000000',
      KIMI_MODEL_MAX_OUTPUT_SIZE: '32000',
      KIMI_MODEL_CAPABILITIES: ' image_in, Video_In ,',
      KIMI_MODEL_DISPLAY_NAME: 'Trial model',
      KIMI_MODEL_REASONING_KEY: 'reasoning',
      KIMI_MODEL_THINKING_EFFORT: 'max',
      KIMI_MODEL_ADAPTIVE_THINKING: 'off',
    });

    expect(envWarnings).toEqual([]);
    const model = config.models?.[config.defaultModel ?? ''];
    expect(model).toEqual({
      provider: expect.any(String),
      model: 'kimi-for-coding',
      maxContextSize: 1_000_000,
      maxOutputSize: 32_000,
      capabilities: ['image_in', 'video_in'],
      displayName: 'Trial model',
      reasoningKey: 'reasoning',
      adaptiveThinking: false,
    });
    expect(config.providers[model?.provider ?? '']).toEqual({ type: 'anthropic', apiKey: 'YOUR_API_KEY', baseUrl: 'https://api.example.com/v1' });
    expect(config.thinking).toEqual({ keep: 'all', effort: 'max' });
  });

  it.each([
    ['KIMI_MODEL_API_KEY', undefined, 'KIMI_MODEL_API_KEY is missing'],
    ['KIMI_MODEL_PROVIDER_TYPE', 'gemini', 'KIMI_MODEL_PROVIDER_TYPE must be one of kimi, anthropic, openai, got "gemini"'],
    ['KIMI_MODEL_MAX_CONTEXT_SIZE', '256k', 'KIMI_MODEL_MAX_CONTEXT_SIZE must be a positive integer, got "256k"'],
    ['KIMI_MODEL_MAX_OUTPUT_SIZE', '0', 'KIMI_MODEL_MAX_OUTPUT_SIZE must be a positive integer, got "0"'],
    ['KIMI_MODEL_ADAPTIVE_THINKING', 'maybe', 'KIMI_MODEL_ADAPTIVE_THINKING must be a boolean'],
  ])('is ignored with a warning when %s is %s, and the configured model stays', async (name, value, warning) => {
    const file = join(await makeTempDir(), 'config.toml');
    await writeFile(file, 'default_model = "mine"\n');

    const { config, envWarnings } = loadRuntimeConfigSafe(file, { ...REQUIRED, [name]: value });

    expect(envWarnings).toEqual([expect.stringContaining(warning)]);
    expect(config.defaultModel).toBe('mine');
    expect(config.providers).toEqual({});
  });

  it('is never written to config.toml when a setting is saved', async () => {
    const file = join(await makeTempDir(), 'config.toml');
    const seed = 'default_model = "mine"\ntelemetry = true\n\n[providers.acme]\ntype = "openai"\n\n[models.mine]\nprovider = "acme"\nmodel = "m"\nmax_context_size = 1000\n\n[thinking]\neffort = "low"\n';
    await writeFile(file, seed);
    const { config } = loadRuntimeConfigSafe(file, { ...REQUIRED, KIMI_MODEL_THINKING_EFFORT: 'max' });

    await writeConfigFile(file, { ...config, telemetry: false });

    expect(await readFile(file, 'utf-8')).toBe(seed.replace('telemetry = true', 'telemetry = false'));
  });
});
