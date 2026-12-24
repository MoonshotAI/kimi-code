import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  parseManifest,
  PLUGIN_SYSTEM_PROMPT_MAX_BYTES,
  PluginManifestFileSchema,
} from '#/features/plugin/app/manifest';

describe('plugin manifest parser', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plugin-manifest-test-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads recursive command entries and valid hooks', async () => {
    await mkdir(join(dir, 'commands', 'frontend'), { recursive: true });
    await writeFile(join(dir, 'commands', 'frontend', 'component.md'), '# Component', 'utf8');
    await writeFile(join(dir, 'commands', 'deploy.md'), '# Deploy', 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        commands: ['./commands'],
        hooks: [{ event: 'Stop', command: 'echo stop' }],
      }),
      'utf8',
    );

    const result = await parseManifest(dir);
    const root = await realpath(dir);

    expect(result.manifest?.commands).toEqual([
      { path: join(root, 'commands', 'deploy.md'), name: 'deploy' },
      { path: join(root, 'commands', 'frontend', 'component.md'), name: 'frontend/component' },
    ]);
    expect(result.manifest?.hooks).toEqual([{ event: 'Stop', command: 'echo stop' }]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reads a manifest saved with a byte order mark', async () => {
    await writeFile(join(dir, 'kimi.plugin.json'), '\uFEFF{"name":"demo","version":"1.2.3"}', 'utf8');

    const result = await parseManifest(dir);

    expect(result.manifest).toMatchObject({ name: 'demo', version: '1.2.3' });
    expect(result.diagnostics).toEqual([]);
  });

  it('warns on invalid hooks and command paths', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({
        name: 'demo',
        commands: ['../outside.md'],
        hooks: [{ event: 'Nope', command: 'echo nope' }],
      }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.commands).toBeUndefined();
    expect(result.manifest?.hooks).toBeUndefined();
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining('Invalid hook at index 0'),
      '"commands" path must start with "./" (got "../outside.md")',
    ]);
  });

  it('resolves explicit agents directories', async () => {
    await mkdir(join(dir, 'agents'), { recursive: true });
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', agents: ['./agents'] }),
      'utf8',
    );

    const result = await parseManifest(dir);
    const root = await realpath(dir);

    expect(result.manifest?.agents).toEqual([join(root, 'agents')]);
    expect(result.diagnostics).toEqual([]);
  });

  it('defaults agents to the ./agents directory when the field is absent', async () => {
    await mkdir(join(dir, 'agents'), { recursive: true });
    await writeFile(join(dir, 'kimi.plugin.json'), JSON.stringify({ name: 'demo' }), 'utf8');

    const result = await parseManifest(dir);

    expect(result.manifest?.agents).toEqual([join(dir, 'agents')]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps agents empty when the field is absent and no ./agents directory exists', async () => {
    await writeFile(join(dir, 'kimi.plugin.json'), JSON.stringify({ name: 'demo' }), 'utf8');

    const result = await parseManifest(dir);

    expect(result.manifest?.agents).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('warns on invalid agents paths', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', agents: ['../outside'] }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.agents).toEqual([]);
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      '"agents" path must start with "./" (got "../outside")',
    ]);
  });

  it('reads the systemPrompt field, trimming surrounding whitespace', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: '\nAlways cite sources.\n' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Always cite sources.');
    expect(result.diagnostics).toEqual([]);
  });

  it('treats a missing, blank, or non-string systemPrompt as absent', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: '   ' }),
      'utf8',
    );

    const blank = await parseManifest(dir);
    expect(blank.manifest?.systemPrompt).toBeUndefined();

    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 42 }),
      'utf8',
    );

    const nonString = await parseManifest(dir);
    expect(nonString.manifest?.systemPrompt).toBeUndefined();
    expect(nonString.diagnostics.map((d) => d.message)).toEqual([
      '"systemPrompt" must be a string',
    ]);
  });

  it('strips a UTF-8 BOM from the systemPromptPath file before trimming', async () => {
    await writeFile(join(dir, 'PROMPT.md'), '﻿Always cite sources.\n', 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: './PROMPT.md' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Always cite sources.');
    expect(result.diagnostics).toEqual([]);
  });

  it('reads the systemPromptPath file, trimming surrounding whitespace', async () => {
    await writeFile(join(dir, 'PROMPT.md'), '\nAlways cite sources.\n', 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: './PROMPT.md' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Always cite sources.');
    expect(result.diagnostics).toEqual([]);
  });

  it('combines systemPrompt and systemPromptPath, inline first', async () => {
    await writeFile(join(dir, 'PROMPT.md'), 'From file.', 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: './PROMPT.md' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Inline.\n\nFrom file.');
    expect(result.diagnostics).toEqual([]);
  });

  it('warns on invalid systemPromptPath and keeps the inline systemPrompt', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: 42 }),
      'utf8',
    );

    const nonString = await parseManifest(dir);
    expect(nonString.manifest?.systemPrompt).toBe('Inline.');
    expect(nonString.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" must be a string',
    ]);

    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: 'PROMPT.md' }),
      'utf8',
    );

    const noPrefix = await parseManifest(dir);
    expect(noPrefix.manifest?.systemPrompt).toBe('Inline.');
    expect(noPrefix.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" path must start with "./" (got "PROMPT.md")',
    ]);

    await mkdir(join(dir, 'docs'));
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: './docs' }),
      'utf8',
    );

    const notAFile = await parseManifest(dir);
    expect(notAFile.manifest?.systemPrompt).toBe('Inline.');
    expect(notAFile.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" is not a file (./docs)',
    ]);
  });

  it('warns on a blank systemPromptPath', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: '   ' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Inline.');
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" must not be blank',
    ]);
  });

  it('rejects systemPromptPath values that escape the plugin root', async () => {
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: './../outside.md' }),
      'utf8',
    );

    const traversal = await parseManifest(dir);
    expect(traversal.manifest?.systemPrompt).toBeUndefined();
    expect(traversal.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" path resolves outside the plugin (./../outside.md)',
    ]);

    const absolute = join(tmpdir(), 'outside-absolute.md');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: absolute }),
      'utf8',
    );

    const absoluteResult = await parseManifest(dir);
    expect(absoluteResult.manifest?.systemPrompt).toBeUndefined();
    expect(absoluteResult.diagnostics.map((d) => d.message)).toEqual([
      `"systemPromptPath" path must start with "./" (got "${absolute}")`,
    ]);

    const outsideDir = await mkdtemp(join(tmpdir(), 'plugin-outside-'));
    await writeFile(join(outsideDir, 'secret.md'), 'outside content', 'utf8');
    await symlink(join(outsideDir, 'secret.md'), join(dir, 'linked.md'));
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: './linked.md' }),
      'utf8',
    );

    const linked = await parseManifest(dir);
    expect(linked.manifest?.systemPrompt).toBeUndefined();
    expect(linked.diagnostics.map((d) => d.message)).toEqual([
      '"systemPromptPath" path resolves outside the plugin (./linked.md)',
    ]);
    await rm(outsideDir, { recursive: true, force: true });
  });

  it('ignores an oversized inline systemPrompt with a warning', async () => {
    const oversized = 'x'.repeat(PLUGIN_SYSTEM_PROMPT_MAX_BYTES + 1);
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: oversized }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBeUndefined();
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      `"systemPrompt" is ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES + 1} bytes, exceeding the 32 KB limit; the field is ignored`,
    ]);
  });

  it('ignores an oversized systemPromptPath file with a warning and keeps the inline field', async () => {
    await writeFile(join(dir, 'PROMPT.md'), 'x'.repeat(PLUGIN_SYSTEM_PROMPT_MAX_BYTES + 1), 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPrompt: 'Inline.', systemPromptPath: './PROMPT.md' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('Inline.');
    expect(result.diagnostics.map((d) => d.message)).toEqual([
      `"systemPromptPath" is ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES + 1} bytes, exceeding the 32 KB limit; the file is ignored (./PROMPT.md)`,
    ]);
  });

  it('accepts system-prompt content exactly at the byte limit', async () => {
    await writeFile(join(dir, 'PROMPT.md'), 'x'.repeat(PLUGIN_SYSTEM_PROMPT_MAX_BYTES), 'utf8');
    await writeFile(
      join(dir, 'kimi.plugin.json'),
      JSON.stringify({ name: 'demo', systemPromptPath: './PROMPT.md' }),
      'utf8',
    );

    const result = await parseManifest(dir);

    expect(result.manifest?.systemPrompt).toBe('x'.repeat(PLUGIN_SYSTEM_PROMPT_MAX_BYTES));
    expect(result.diagnostics).toEqual([]);
  });

  async function parseWith(
    manifest: unknown,
    files: Readonly<Record<string, string>> = {},
  ): Promise<Awaited<ReturnType<typeof parseManifest>>> {
    for (const [file, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), content, 'utf8');
    }
    await writeFile(join(dir, 'kimi.plugin.json'), JSON.stringify(manifest), 'utf8');
    return parseManifest(await realpath(dir));
  }

  it.each([
    { label: 'an array', manifest: [], message: 'manifest must be a JSON object' },
    { label: 'no name', manifest: { version: '1.0.0' }, message: '"name" is required' },
    { label: 'a blank name', manifest: { name: '  ' }, message: '"name" is required' },
    { label: 'a numeric name', manifest: { name: 7 }, message: '"name" is required' },
  ])('refuses a manifest that is or has $label and says why', async ({ manifest, message }) => {
    const result = await parseWith(manifest);

    expect(result.manifest).toBeUndefined();
    expect(result.manifestPath).toBe(join(await realpath(dir), 'kimi.plugin.json'));
    expect(result.diagnostics).toEqual([{ severity: 'error', message }]);
  });

  it('reads the display metadata of the manifest, with the author as a name or as an object', async () => {
    const full = await parseWith({
      name: ' demo ',
      version: '1.2.0',
      description: 'Demo plugin',
      keywords: ['finance', 'data'],
      homepage: 'https://example.com/demo',
      license: 'MIT',
      author: { name: ' Ada ', email: 'ada@example.com' },
    });

    expect(full.manifest).toMatchObject({
      name: 'demo',
      version: '1.2.0',
      description: 'Demo plugin',
      keywords: ['finance', 'data'],
      homepage: 'https://example.com/demo',
      license: 'MIT',
      author: { name: 'Ada', email: 'ada@example.com' },
    });
    expect(full.diagnostics).toEqual([]);

    expect((await parseWith({ name: 'demo', author: 'Ada' })).manifest?.author).toEqual({ name: 'Ada' });
    expect((await parseWith({ name: 'demo', author: { url: 'https://example.com' } })).manifest?.author)
      .toBeUndefined();
    expect((await parseWith({ name: 'demo', keywords: ['finance', 3] })).manifest?.keywords).toBeUndefined();
  });

  it('trims, filters, and deduplicates optional maintainers and avatar URLs in the manifest parser and file schema', async () => {
    const inlineSvgAvatar = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
    const parsed = await parseWith({
      name: 'sprint-board',
      maintainers: [
        ' alice ',
        { name: 'bob', avatar: 'https://avatars.example.com/bob.png' },
        { name: 'alice', avatarUrl: inlineSvgAvatar },
        { name: 'carol', avatar_url: 'javascript:alert(1)' },
        { name: 'dave', avatar: 'https://user:secret@avatars.example.com/dave.png' },
        '   ',
        '',
      ],
    });
    expect(parsed.manifest?.maintainers).toEqual(['alice', 'bob', 'carol', 'dave']);
    expect(parsed.manifest?.maintainerProfiles).toEqual([
      { name: 'alice', avatarUrl: inlineSvgAvatar },
      { name: 'bob', avatarUrl: 'https://avatars.example.com/bob.png' },
      { name: 'carol' },
      { name: 'dave' },
    ]);
    expect(parsed.diagnostics).toEqual([]);

    expect((await parseWith({ name: 'sprint-board', maintainers: ['   '] })).manifest?.maintainers)
      .toBeUndefined();
    expect((await parseWith({ name: 'sprint-board' })).manifest).not.toHaveProperty('maintainers');

    expect(
      PluginManifestFileSchema.parse({
        id: 'sprint-board',
        name: 'Sprint Board',
        maintainers: [
          ' alice ',
          { name: ' bob ', avatar: 'https://avatars.example.com/bob.png' },
          'alice',
        ],
      }).maintainers,
    ).toEqual(['alice', { name: 'bob', avatar: 'https://avatars.example.com/bob.png' }]);
  });

  it('names every runtime field a plugin declares that Kimi plugins do not support', async () => {
    const result = await parseWith({
      name: 'demo',
      tools: [],
      apps: {},
      inject: true,
      configFile: './config.toml',
      config_file: './config.toml',
      bootstrap: './boot.mjs',
    });

    expect(result.manifest?.name).toBe('demo');
    expect(result.diagnostics).toEqual(
      ['tools', 'apps', 'inject', 'configFile', 'config_file', 'bootstrap'].map((field) => ({
        severity: 'info',
        message: `"${field}" is present but not supported by Kimi plugins`,
      })),
    );
  });

  it.each(['skills', 'agents'] as const)(
    'keeps only the %s directories inside the plugin and explains each one it drops',
    async (field) => {
      const outside = await mkdtemp(join(tmpdir(), 'plugin-outside-'));
      onTestFinished(() => rm(outside, { recursive: true, force: true }));
      await symlink(outside, join(dir, 'linked'));

      const result = await parseWith(
        { name: 'demo', [field]: ['./kept', './linked', './../elsewhere', './missing', './note.md'] },
        { 'kept/item.md': 'Item', 'note.md': 'Note' },
      );

      expect(result.manifest?.[field]).toEqual([join(await realpath(dir), 'kept')]);
      expect(result.diagnostics).toEqual([
        { severity: 'error', message: `"${field}" path resolves outside the plugin (./linked)` },
        { severity: 'error', message: `"${field}" path resolves outside the plugin (./../elsewhere)` },
        { severity: 'warn', message: `"${field}" path is not a directory (./missing)` },
        { severity: 'warn', message: `"${field}" path is not a directory (./note.md)` },
      ]);

      const single = await parseWith({ name: 'demo', [field]: './kept' });
      expect(single.manifest?.[field]).toEqual([join(await realpath(dir), 'kept')]);

      const wrongType = await parseWith({ name: 'demo', [field]: { path: './kept' } });
      expect(wrongType.manifest?.[field]).toEqual([]);
      expect(wrongType.diagnostics).toEqual([
        { severity: 'error', message: `"${field}" must be a string or string[]` },
      ]);
    },
  );

  it.each([
    {
      field: 'sessionStart',
      value: 'using-demo',
      message: '"sessionStart" must be an object',
    },
    {
      field: 'sessionStart',
      value: { skill: '  ' },
      message: '"sessionStart.skill" is required when sessionStart is present',
    },
    { field: 'mcpServers', value: ['finance'], message: '"mcpServers" must be an object' },
    {
      field: 'mcpServers',
      value: { ' ': { command: 'uvx' } },
      message: '"mcpServers" entries must have a non-empty name',
    },
    {
      field: 'mcpServers',
      value: { finance: { url: 'not a url' } },
      message: expect.stringContaining('Invalid MCP server "finance": '),
    },
    { field: 'hooks', value: { event: 'Stop' }, message: '"hooks" must be an array' },
    { field: 'commands', value: [1], message: '"commands" must be a string or string[]' },
    {
      field: 'commands',
      value: './missing.md',
      message: '"commands" entry must be a directory or .md file (./missing.md)',
    },
    {
      field: 'commands',
      value: ['./run.sh'],
      message: '"commands" entry must be a directory or .md file (./run.sh)',
    },
  ] as const)('loads the plugin without $field and warns that $message', async ({ field, value, message }) => {
    const result = await parseWith({ name: 'demo', [field]: value }, { 'run.sh': 'echo hi' });

    expect(result.manifest?.name).toBe('demo');
    expect(result.manifest?.[field]).toBeUndefined();
    expect(result.diagnostics).toEqual([{ severity: 'warn', message }]);
  });

  it('starts the session with the declared skill and registers a single command file by its own name', async () => {
    const result = await parseWith(
      { name: 'demo', sessionStart: { skill: ' using-demo ' }, commands: './prompts/report.md' },
      { 'prompts/report.md': 'Write a report.', 'prompts/other.md': 'Not declared.' },
    );

    expect(result.manifest?.sessionStart).toEqual({ skill: 'using-demo' });
    expect(result.manifest?.commands).toEqual([
      { path: join(await realpath(dir), 'prompts', 'report.md'), name: 'report' },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps plugin MCP servers whose program and folder stay inside the plugin and drops the others', async () => {
    const result = await parseWith(
      {
        name: 'demo',
        mcpServers: {
          path: { command: 'uvx', args: ['demo-mcp'] },
          bundled: { command: './bin/server.mjs', cwd: './bin' },
          remote: { url: 'https://example.com/mcp' },
          absolute: { command: '/usr/local/bin/server' },
          nested: { command: 'bin/server.mjs' },
          escaping: { command: './../server.mjs' },
          absoluteFolder: { command: 'node', cwd: '/srv' },
          escapingFolder: { command: 'node', cwd: './..' },
        },
      },
      { 'bin/server.mjs': '' },
    );
    const root = await realpath(dir);

    expect(result.manifest?.mcpServers).toEqual({
      path: { transport: 'stdio', command: 'uvx', args: ['demo-mcp'] },
      bundled: { transport: 'stdio', command: join(root, 'bin', 'server.mjs'), cwd: join(root, 'bin') },
      remote: { transport: 'http', url: 'https://example.com/mcp' },
    });
    expect(result.diagnostics).toEqual([
      '"mcpServers.absolute.command" must be a PATH command or start with "./"',
      '"mcpServers.nested.command" must be a PATH command or start with "./"',
      '"mcpServers.escaping.command" path resolves outside the plugin (./../server.mjs)',
      '"mcpServers.absoluteFolder.cwd" path must start with "./" (got "/srv")',
      '"mcpServers.escapingFolder.cwd" path resolves outside the plugin (./..)',
    ].map((message) => ({ severity: 'warn', message })));
  });

  it('loads the readable display translations and explains the ones it skips', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'plugin-outside-'));
    onTestFinished(() => rm(outside, { recursive: true, force: true }));
    await writeFile(join(outside, 'fr-FR.json'), JSON.stringify({ displayName: 'Finance' }), 'utf8');
    await mkdir(join(dir, 'locales'));
    await symlink(join(outside, 'fr-FR.json'), join(dir, 'locales', 'fr-FR.json'));

    const result = await parseWith(
      { name: 'demo', interface: { displayName: 'Demo', defaultLocale: 'en-US', locales: './locales' } },
      {
        'locales/zh-CN.json': JSON.stringify({ displayName: '演示' }),
        'locales/ja-JP.json': JSON.stringify({ title: 'デモ' }),
        'locales/de-DE.json': '{ "displayName": ',
        'locales/README.md': 'Notes for translators',
      },
    );

    expect(result.interfaceLocales).toEqual({ 'zh-CN': { displayName: '演示' } });
    expect(result.diagnostics.map((entry) => entry.message).toSorted()).toEqual([
      '"interface.locales" file has no supported display fields (ja-JP.json)',
      '"interface.locales" file is invalid (fr-FR.json)',
      expect.stringContaining('Failed to parse interface locale "de-DE": '),
    ]);
    expect(new Set(result.diagnostics.map((entry) => entry.severity))).toEqual(new Set(['warn']));
  });

  it('keeps the default display text when the translation folder is not a directory', async () => {
    const result = await parseWith(
      { name: 'demo', interface: { displayName: 'Demo', locales: './zh-CN.json' } },
      { 'zh-CN.json': JSON.stringify({ displayName: '演示' }) },
    );

    expect(result.manifest?.interface?.displayName).toBe('Demo');
    expect(result.interfaceLocales).toBeUndefined();
    expect(result.diagnostics).toEqual([
      { severity: 'warn', message: '"interface.locales" path is not a directory' },
    ]);
  });

  it('resolves interface.iconUrl and bare relative or http(s) icon fields while rejecting credentialed URLs', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    const expectedDataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

    const fromInterfaceLocal = await parseWith(
      { name: 'demo', interface: { displayName: 'Demo', iconUrl: './assets/logo.svg' } },
      { 'assets/logo.svg': svg },
    );
    expect(fromInterfaceLocal.diagnostics).toEqual([]);
    expect(fromInterfaceLocal.manifest?.icon).toBe(expectedDataUri);
    expect(fromInterfaceLocal.manifest?.interface?.iconUrl).toBe(expectedDataUri);

    const fromBareRelative = await parseWith(
      { name: 'demo', icon: 'assets/logo.svg' },
      { 'assets/logo.svg': svg },
    );
    expect(fromBareRelative.diagnostics).toEqual([]);
    expect(fromBareRelative.manifest?.icon).toBe(expectedDataUri);

    const fromInterfaceHttps = await parseWith({
      name: 'demo',
      interface: { iconUrl: 'https://cdn.example.com/icons/demo.png' },
    });
    expect(fromInterfaceHttps.diagnostics).toEqual([]);
    expect(fromInterfaceHttps.manifest?.icon).toBe('https://cdn.example.com/icons/demo.png');
    expect(fromInterfaceHttps.manifest?.interface?.iconUrl).toBe(
      'https://cdn.example.com/icons/demo.png',
    );

    const credentialed = await parseWith({
      name: 'demo',
      interface: { iconUrl: 'https://user:secret@cdn.example.com/icons/demo.png' },
    });
    expect(credentialed.manifest?.icon).toBeUndefined();
    expect(credentialed.diagnostics).toHaveLength(1);
    expect(credentialed.diagnostics[0]?.severity).toBe('warn');
  });
});
