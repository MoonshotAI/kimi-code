import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { Command } from 'commander';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleConfigApply,
  handleConfigDraft,
  registerConfigCommand,
  type ConfigToolDeps,
} from '#/cli/sub/config';
import { handleDoctor } from '#/cli/sub/doctor';
import { validateConfigTomlV2 } from '#/cli/v2/validate-config';
import { getTuiConfigPath } from '#/tui/config';
import { getDataDir } from '#/utils/paths';

let dir: string;

beforeEach(async () => {
  dir = join(tmpdir(), `kimi-config-cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeDeps(overrides: Partial<ConfigToolDeps> = {}): {
  deps: ConfigToolDeps;
  stdout: string[];
  stderr: string[];
  exitCodes: number[];
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCodes: number[] = [];
  return {
    deps: {
      cwd: () => dir,
      defaultConfigPath: () => join(dir, 'config.toml'),
      defaultTuiConfigPath: () => join(dir, 'tui.toml'),
      stdout: { write: (chunk) => stdout.push(chunk) > 0 },
      stderr: { write: (chunk) => stderr.push(chunk) > 0 },
      exit: (code) => {
        exitCodes.push(code);
        throw new Error(`exit ${String(code)}`);
      },
      now: () => new Date(2026, 11, 28, 13, 8, 0),
      ...overrides,
    },
    stdout,
    stderr,
    exitCodes,
  };
}

function configPath(): string {
  return join(dir, 'config.toml');
}

function candidatePath(): string {
  return join(dir, 'config-new.toml');
}

function metaPath(): string {
  return `${candidatePath()}.mask.json`;
}

const SAMPLE_CONFIG = [
  '# user comment must survive',
  'default_model = "kimi-main"',
  '',
  '[providers.kimi]',
  'type = "kimi"',
  'base_url = "https://api.kimi.com/coding/v1"',
  'api_key = "sk-live-1234567890abcdefghij"',
  'api_key_env = "KIMI_API_KEY"',
  '',
  '[providers.other]',
  'type = "openai"',
  'api_key = "sk-other-9876543210zyxwvut"',
  '',
  '[models.kimi-main]',
  'provider = "kimi"',
  'model = "kimi-for-coding"',
  '',
  '[loop_control]',
  'max_steps_per_turn = 50',
  '',
].join('\n');

const LIVE_SECRET = 'sk-live-1234567890abcdefghij';
const OTHER_SECRET = 'sk-other-9876543210zyxwvut';
const isNonPosixOrRoot = process.platform === 'win32' || (process.getuid?.() === 0);

describe('kimi config draft + apply acceptance flow', () => {
  it('keeps secrets out of files and outputs shown to the model while preserving them on disk', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, { encoding: 'utf-8', mode: 0o600 });
    await chmod(configPath(), 0o600);
    const shared = makeDeps();

    expect(await handleConfigDraft(shared.deps, {})).toBe(0);
    const draftOut = shared.stdout.join('');
    expect(draftOut).toContain(candidatePath());
    expect(draftOut).toContain('sk-...ghij');
    expect(draftOut).not.toContain(LIVE_SECRET);
    expect(draftOut).not.toContain(OTHER_SECRET);

    const draftOnDisk = await readFile(candidatePath(), 'utf-8');
    const metaOnDisk = await readFile(metaPath(), 'utf-8');
    for (const text of [draftOnDisk, metaOnDisk, draftOut]) {
      expect(text).not.toContain(LIVE_SECRET);
      expect(text).not.toContain(OTHER_SECRET);
    }
    expect(draftOnDisk).toContain('# user comment must survive');
    expect(draftOnDisk).toContain('api_key_env = "KIMI_API_KEY"');
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);

    const parsedDraft = parseToml(draftOnDisk) as {
      providers: Record<string, { api_key: string }>;
    };
    const otherToken = parsedDraft.providers['other']!.api_key;
    const edited = draftOnDisk
      .replace('max_steps_per_turn = 50', 'max_steps_per_turn = 120')
      .replace(otherToken, 'sk-user-pasted-new-key-777777');
    await writeFile(candidatePath(), edited, 'utf-8');

    const doctorDeps = makeDeps();
    expect(await handleDoctor(doctorDeps.deps, { target: 'config', path: candidatePath() })).toBe(0);

    const applyShared = makeDeps();
    expect(await handleConfigApply(applyShared.deps, {})).toBe(0);

    const finalText = await readFile(configPath(), 'utf-8');
    const finalParsed = parseToml(finalText) as {
      default_model: string;
      providers: Record<string, Record<string, unknown>>;
      loop_control: { max_steps_per_turn: number };
    };
    expect(finalParsed.providers['kimi']!['api_key']).toBe(LIVE_SECRET);
    expect(finalParsed.providers['other']!['api_key']).toBe('sk-user-pasted-new-key-777777');
    expect(finalParsed.providers['kimi']!['api_key_env']).toBe('KIMI_API_KEY');
    expect(finalParsed.loop_control.max_steps_per_turn).toBe(120);
    expect(finalText).toContain('# user comment must survive');

    const backupPath = `${configPath()}.20261228-130800.bak`;
    expect(await readFile(backupPath, 'utf-8')).toBe(SAMPLE_CONFIG);

    const applyOut = applyShared.stdout.join('');
    expect(applyOut).toContain('~ loop_control.max_steps_per_turn');
    expect(applyOut).toContain('/reload');
    expect(applyOut).not.toContain(LIVE_SECRET);
    expect(applyOut).not.toContain('sk-user-pasted-new-key-777777');
    expect(applyShared.stderr.join('')).toBe('');
    await expect(readdir(dir)).resolves.not.toContain('config-new.toml');
    await expect(readdir(dir)).resolves.not.toContain('config-new.toml.mask.json');
  });

  it('leaves the source file byte-identical when applying an unedited draft, preserving quotes and spacing', async () => {
    const source = SAMPLE_CONFIG.replace('api_key = "sk-live-1234567890abcdefghij"', "api_key = 'sk-live-1234567890abcdefghij'") + '\n';
    await writeFile(configPath(), source, 'utf-8');

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(0);
    expect(await readFile(configPath(), 'utf-8')).toBe(source);
    expect(applied.stdout.join('')).toContain('(no key changes)');
  });

  it('supports moving and reusing tokens to share an existing key with a new provider', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const draft = makeDeps();
    expect(await handleConfigDraft(draft.deps, {})).toBe(0);

    const candidate = await readFile(candidatePath(), 'utf-8');
    const parsed = parseToml(candidate) as { providers: Record<string, { api_key: string }> };
    const kimiToken = parsed.providers['kimi']!.api_key;

    const next = [
      candidate,
      '',
      '[providers.shared]',
      'type = "kimi"',
      `api_key = "${kimiToken}"`,
      '',
    ].join('\n');
    await writeFile(candidatePath(), next, 'utf-8');

    expect(await handleConfigApply(makeDeps().deps, {})).toBe(0);
    const finalParsed = parseToml(await readFile(configPath(), 'utf-8')) as {
      providers: Record<string, { api_key: string }>;
    };
    expect(finalParsed.providers['shared']!.api_key).toBe(LIVE_SECRET);
    expect(finalParsed.providers['kimi']!.api_key).toBe(LIVE_SECRET);
  });

  it('prints pure parseable masked TOML plus comment previews and writes no files on --print', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const printed = makeDeps();

    expect(await handleConfigDraft(printed.deps, { print: true })).toBe(0);
    const out = printed.stdout.join('');
    expect(out).toContain('# Masked view of ');
    expect(out).toContain('sk-...ghij');
    expect(out).toContain('default_model = "kimi-main"');
    expect(out).not.toContain(LIVE_SECRET);
    expect(out).not.toContain(OTHER_SECRET);
    const parsed = parseToml(out) as { providers: Record<string, { api_key: string }>; loop_control: { max_steps_per_turn: number } };
    expect(parsed.loop_control.max_steps_per_turn).toBe(50);
    expect(parsed.providers['kimi']!.api_key).toMatch(/^__KIMI_SECRET_/);
    await expect(readdir(dir)).resolves.toEqual(['config.toml']);
  });

  it('reports a missing source in --print mode without writing files', async () => {
    const printed = makeDeps();
    expect(await handleConfigDraft(printed.deps, { print: true })).toBe(0);
    expect(printed.stdout.join('')).toContain('does not exist');
    await expect(readdir(dir)).resolves.toEqual([]);
  });

  it('creates a new config.toml with mode 0600 and no backup when source did not exist', async () => {
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const newSecret = 'sk-fresh-user-key-1122334455';
    await writeFile(
      candidatePath(),
      `api_key = "${newSecret}"\n\n[loop_control]\nmax_steps_per_turn = 30\n`,
      'utf-8',
    );

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(0);
    const onDisk = await readFile(configPath(), 'utf-8');
    expect(onDisk).toContain(newSecret);
    expect((await stat(configPath())).mode & 0o777).toBe(0o600);
    const files = await readdir(dir);
    expect(files).toEqual(['config.toml']);
    expect(applied.stdout.join('')).not.toContain(newSecret);
  });

  it('can restore from the printed backup command after an accidental deletion without reading backup text', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const draft = await readFile(candidatePath(), 'utf-8');
    const withoutLine = draft
      .split('\n')
      .filter((line) => !line.startsWith('api_key = "__KIMI_SECRET_'))
      .join('\n');
    await writeFile(candidatePath(), withoutLine.replaceAll('api_key_env = "KIMI_API_KEY"', 'api_key = "keep-one"'), 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(0);
    const out = applied.stdout.join('');
    expect(out).toContain('- providers.other.api_key');
    const restoreLine = out.split('\n').find((line) => line.includes('Restore from backup'))!;
    const cpCommand = restoreLine.slice(restoreLine.indexOf('cp '));
    execFileSync('sh', ['-c', cpCommand]);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
  });
});

describe('secret masking coverage variants', () => {
  it.each([
    {
      name: 'models api_key and services api_key',
      toml: '[models.m]\napi_key = "sk-model-abcdefghijkl"\n\n[services.moonshotSearch]\napi_key = "sk-search-1234567890"\n',
      secrets: ['sk-model-abcdefghijkl', 'sk-search-1234567890'],
      visible: ['[services.moonshotSearch]'],
    },
    {
      name: 'custom_headers sensitive headers only',
      toml: '[providers.p]\ncustom_headers = { Authorization = "Bearer header-secret-abcdefgh", "X-Api-Key" = "header-key-987654321", "User-Agent" = "custom-agent/1.0" }\n',
      secrets: ['header-secret-abcdefgh', 'header-key-987654321'],
      visible: ['custom-agent/1.0', 'User-Agent'],
    },
    {
      name: 'env secrets and non-secret env vars',
      toml: '[providers.p]\nenv = { ANTHROPIC_AUTH_TOKEN = "auth-token-value-123456", LOG_LEVEL = "info" }\n',
      secrets: ['auth-token-value-123456'],
      visible: ['ANTHROPIC_AUTH_TOKEN', 'LOG_LEVEL', 'info'],
    },
    {
      name: 'URL password and query key',
      toml: '[providers.p]\nbase_url = "https://user:urlpass98765@example.com/v1?token=querytoken112233&tenant=acme"\n',
      secrets: ['urlpass98765', 'querytoken112233'],
      visible: ['https://user:', '@example.com/v1?', 'tenant=acme'],
    },
    {
      name: 'oauth reference and api_key_env stay visible',
      toml: '[providers.p]\napi_key_env = "OPENAI_API_KEY"\noauth = { storage = "keyring", key = "kimi/p-key", oauth_host = "https://auth.example.com" }\n',
      secrets: [],
      visible: ['OPENAI_API_KEY', 'kimi/p-key', 'https://auth.example.com'],
    },
    {
      name: 'APIKEY, MYSQL_PWD and custom auth header',
      toml: '[providers.p]\nAPIKEY = "apikeyopaque123456"\ncustom_headers = { "X-Custom-Auth" = "headerauthtoken9876" }\n[providers.p.env]\nMYSQL_PWD = "envpwdsecret123"\n',
      secrets: ['apikeyopaque123456', 'headerauthtoken9876', 'envpwdsecret123'],
      visible: ['APIKEY', 'MYSQL_PWD'],
    },
  ])('handles $name without leaking secrets to draft/stdout/sidecar', async ({ toml, secrets, visible }) => {
    const source = toml;
    await writeFile(configPath(), source, 'utf-8');
    const shared = makeDeps();

    expect(await handleConfigDraft(shared.deps, {})).toBe(0);
    const surfaces = [
      shared.stdout.join(''),
      shared.stderr.join(''),
      await readFile(candidatePath(), 'utf-8'),
      await readFile(metaPath(), 'utf-8'),
    ];
    for (const surface of surfaces) {
      for (const secret of secrets) expect(surface).not.toContain(secret);
    }
    for (const item of visible) {
      expect(await readFile(candidatePath(), 'utf-8')).toContain(item);
    }

    expect(await handleConfigApply(makeDeps().deps, {})).toBe(0);
    expect(parseToml(await readFile(configPath(), 'utf-8'))).toEqual(parseToml(source));
  });

  it.each([
    {
      name: 'UTF-8 BOM with CRLF source',
      source: `﻿${SAMPLE_CONFIG.replace(/\n/g, '\r\n')}`,
      edit: (t: string) => t.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 75'),
      check: (parsed: Record<string, unknown>) => {
        expect((parsed['loop_control'] as { max_steps_per_turn: number }).max_steps_per_turn).toBe(75);
      },
    },
    {
      name: 'TOML 1.1 multiline inline table, trailing comma and hex escape',
      source: [
        '[providers.demo]',
        'type = "openai"',
        'display_name = "\\x41cme"',
        'api_key = "sk-t11-secret-123456789"',
        'custom_headers = {',
        '  "X-Region" = "eu",',
        '}',
        'base_url = "https://api.example.com/v1"',
        '',
      ].join('\n'),
      edit: (t: string) => t.replace('base_url = "https://api.example.com/v1"', 'base_url = "https://api.example.com/v2"'),
      check: (parsed: Record<string, unknown>) => {
        const demo = (parsed['providers'] as Record<string, Record<string, unknown>>)['demo']!;
        expect(demo['api_key']).toBe('sk-t11-secret-123456789');
        expect(demo['display_name']).toBe('Acme');
        expect(demo['base_url']).toBe('https://api.example.com/v2');
        expect(demo['custom_headers']).toEqual({ 'X-Region': 'eu' });
      },
    },
  ])('matches doctor on old-format sources: $name', async ({ source, edit, check }) => {
    await writeFile(configPath(), source, 'utf-8');
    expect(await handleDoctor(makeDeps().deps, { target: 'config' })).toBe(0);

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const draft = await readFile(candidatePath(), 'utf-8');
    await writeFile(candidatePath(), `\uFEFF${edit(draft)}`, 'utf-8');
    expect(await handleDoctor(makeDeps().deps, { target: 'config', path: candidatePath() })).toBe(0);

    expect(await handleConfigApply(makeDeps().deps, {})).toBe(0);
    const finalText = await readFile(configPath(), 'utf-8');
    check(parseToml(finalText) as Record<string, unknown>);
    expect(await handleDoctor(makeDeps().deps, { target: 'config' })).toBe(0);
    const backup = await readFile(`${configPath()}.20261228-130800.bak`, 'utf-8');
    expect(backup).toBe(source);
  });

  it('accepts BOM tui.toml in draft, doctor and apply', async () => {
    const tuiPath = join(dir, 'tui.toml');
    const source = '\uFEFFtheme = "dark"\r\n';
    await writeFile(tuiPath, source, 'utf-8');
    expect(await handleDoctor(makeDeps().deps, { target: 'tui' })).toBe(0);

    expect(await handleConfigDraft(makeDeps().deps, { target: 'tui' })).toBe(0);
    const tuiCandidate = join(dir, 'tui-new.toml');
    const draft = await readFile(tuiCandidate, 'utf-8');
    await writeFile(tuiCandidate, draft.replace('theme = "dark"', 'theme = "light"'), 'utf-8');
    expect(await handleConfigApply(makeDeps().deps, { target: 'tui' })).toBe(0);
    expect(parseToml(await readFile(tuiPath, 'utf-8'))).toEqual({ theme: 'light' });
    expect(await handleDoctor(makeDeps().deps, { target: 'tui' })).toBe(0);
  });
});

describe('safety guards on apply and draft', () => {
  it('refuses unknown placeholders without touching source and keeps candidate for fixing', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);

    const draft = await readFile(candidatePath(), 'utf-8');
    const nonceMatch = /__KIMI_SECRET_([a-z0-9]+)_1__/.exec(draft);
    expect(nonceMatch).not.toBeNull();
    const nonce = nonceMatch![1]!;
    const unknownToken = `__KIMI_SECRET_${nonce}_999__`;
    await writeFile(
      candidatePath(),
      draft.replace('max_steps_per_turn = 50', `max_steps_per_turn = 99\nextra_note = "${unknownToken}"`),
      'utf-8',
    );

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
    expect(applied.stderr.join('')).toContain(unknownToken);
    expect(applied.stderr.join('')).not.toContain(LIVE_SECRET);
    await expect(readFile(candidatePath(), 'utf-8')).resolves.toBeDefined();
  });

  it('rejects placeholders from an older draft instead of writing them into source', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const firstDraft = await readFile(candidatePath(), 'utf-8');

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const secondDraft = await readFile(candidatePath(), 'utf-8');
    expect(secondDraft).not.toBe(firstDraft);
    await writeFile(candidatePath(), firstDraft, 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
    expect(await readFile(candidatePath(), 'utf-8')).toBe(firstDraft);
    expect(applied.stderr.join('')).toContain('older drafts');
    expect(applied.stderr.join('')).not.toContain(LIVE_SECRET);
  });

  it('refuses to overwrite an existing candidate file that draft did not create', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const manual = '# user manual candidate notes\nmax_steps_per_turn = 77\n';
    await writeFile(candidatePath(), manual, 'utf-8');

    const draft = makeDeps();
    expect(await handleConfigDraft(draft.deps, {})).toBe(1);
    expect(await readFile(candidatePath(), 'utf-8')).toBe(manual);
    expect(draft.stderr.join('')).toContain('was not created by draft');
    expect(draft.stderr.join('')).not.toContain(LIVE_SECRET);

    await writeFile(metaPath(), '{}', 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(1);
    expect(await readFile(candidatePath(), 'utf-8')).toBe(manual);
    expect(await readFile(metaPath(), 'utf-8')).toBe('{}');
  });

  it('refuses candidate paths that alias active config files or use directory symlink aliases', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const tuiPath = join(dir, 'tui.toml');
    await writeFile(tuiPath, 'theme = "dark"\n', 'utf-8');

    expect(await handleConfigDraft(makeDeps().deps, { candidate: tuiPath })).toBe(1);
    expect(await readFile(tuiPath, 'utf-8')).toBe('theme = "dark"\n');
    expect(await handleConfigDraft(makeDeps().deps, { candidate: configPath() })).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
  });

  it.skipIf(process.platform === 'win32')('refuses a candidate reached through a directory symlink alias of the source', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const realSub = join(dir, 'real-sub');
    await mkdir(realSub);
    const realConfig = join(realSub, 'config.toml');
    await writeFile(realConfig, SAMPLE_CONFIG, 'utf-8');
    const aliasDir = join(dir, 'alias-dir');
    await symlink(realSub, aliasDir, 'dir');
    const aliasedCandidate = join(aliasDir, 'config.toml');

    expect(await handleConfigDraft(makeDeps().deps, { path: realConfig, candidate: aliasedCandidate })).toBe(1);
    expect(await readFile(realConfig, 'utf-8')).toBe(SAMPLE_CONFIG);
  });

  it('catches an external source edit made during validation and never overwrites it', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const draft = await readFile(candidatePath(), 'utf-8');
    await writeFile(candidatePath(), draft.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 62'), 'utf-8');

    const externalText = SAMPLE_CONFIG.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 90');
    const rawDeps: ConfigToolDeps = makeDeps({
      validateConfigToml: async (text, path) => {
        const result = validateConfigTomlV2(text, path);
        await writeFile(configPath(), externalText, 'utf-8');
        return result;
      },
    }).deps;
    const code = await handleConfigApply(rawDeps, {});

    expect(code).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(externalText);
  });

  it('rejects invalid TOML syntax in candidate and leaves source unchanged', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    await writeFile(candidatePath(), '[loop_control\nmax_steps_per_turn = 12\n', 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
    expect(applied.stderr.join('')).toContain('not valid TOML');
    expect(applied.stderr.join('')).not.toContain(LIVE_SECRET);
  });

  it('rejects schema-invalid candidates using real v2 validation without leaking secrets', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const draft = await readFile(candidatePath(), 'utf-8');
    await writeFile(candidatePath(), draft.replace('max_steps_per_turn = 50', 'max_steps_per_turn = "fifty"'), 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
    expect(applied.stderr.join('')).toContain('Validation issues');
    expect(applied.stderr.join('')).toContain('max_steps_per_turn');
    expect(applied.stderr.join('')).not.toContain(LIVE_SECRET);
  });

  it('scrubs secrets echoed inside validation error messages', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const scrubbed = makeDeps({
      validateConfigToml: () => {
        throw new Error(`rejected credential ${LIVE_SECRET} verbatim`);
      },
    });
    expect(await handleConfigApply(scrubbed.deps, {})).toBe(1);
    expect(scrubbed.stderr.join('')).toContain('[redacted]');
    expect(scrubbed.stderr.join('')).not.toContain(LIVE_SECRET);
    expect(await readFile(configPath(), 'utf-8')).toBe(SAMPLE_CONFIG);
  });

  it('refuses to clobber external source edits made after draft', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);

    const externalEdit = SAMPLE_CONFIG.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 77');
    await writeFile(configPath(), externalEdit, 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(externalEdit);
    expect(applied.stderr.join('')).toContain('changed on disk');
    expect(applied.stderr.join('')).not.toContain(LIVE_SECRET);
  });

  it('keeps every timestamped backup and never overwrites an earlier backup in the same second', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const firstCandidate = (await readFile(candidatePath(), 'utf-8')).replace(
      'max_steps_per_turn = 50',
      'max_steps_per_turn = 60',
    );
    await writeFile(candidatePath(), firstCandidate, 'utf-8');
    expect(await handleConfigApply(makeDeps().deps, {})).toBe(0);

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const secondCandidate = (await readFile(candidatePath(), 'utf-8')).replace(
      'max_steps_per_turn = 60',
      'max_steps_per_turn = 80',
    );
    await writeFile(candidatePath(), secondCandidate, 'utf-8');
    expect(await handleConfigApply(makeDeps().deps, {})).toBe(0);

    const backup1 = `${configPath()}.20261228-130800.bak`;
    const backup2 = `${configPath()}.20261228-130800.bak.1`;
    expect(await readFile(backup1, 'utf-8')).toBe(SAMPLE_CONFIG);
    expect(await readFile(backup2, 'utf-8')).toContain('max_steps_per_turn = 60');
    expect(await readFile(configPath(), 'utf-8')).toContain('max_steps_per_turn = 80');
  });

  it('refuses to draft a broken source TOML and leaves it untouched', async () => {
    const brokenSource = '[providers.kimi\napi_key = "sk-broken-123456789"\n';
    await writeFile(configPath(), brokenSource, 'utf-8');
    const draft = makeDeps();

    expect(await handleConfigDraft(draft.deps, {})).toBe(1);
    expect(await readFile(configPath(), 'utf-8')).toBe(brokenSource);
    expect(draft.stderr.join('')).toContain('Cannot parse');
    expect(draft.stderr.join('')).not.toContain('sk-broken-123456789');
    await expect(readFile(candidatePath(), 'utf-8')).rejects.toThrow();
  });

  it('rejects an invalid target name', async () => {
    const draft = makeDeps();
    expect(await handleConfigDraft(draft.deps, { target: 'other' })).toBe(1);
    expect(draft.stderr.join('')).toContain('Unknown config target');
  });

  it('expands ~ in --path against homeDir instead of creating a literal ~ directory', async () => {
    const fakeHome = join(dir, 'my-home');
    await mkdir(fakeHome, { recursive: true });
    await writeFile(join(fakeHome, 'custom.toml'), SAMPLE_CONFIG, 'utf-8');
    const draft = makeDeps({ homeDir: () => fakeHome });

    expect(await handleConfigDraft(draft.deps, { path: '~/custom.toml' })).toBe(0);
    expect(await readFile(join(fakeHome, 'custom-new.toml'), 'utf-8')).toContain('__KIMI_SECRET_');
    await expect(lstat(join(dir, '~'))).rejects.toThrow();
  });

  it('makes default source and printed Apply paths absolute even with a relative KIMI_CODE_HOME', async () => {
    const relHome = join(dir, 'rel-home');
    await mkdir(relHome, { recursive: true });
    await writeFile(join(relHome, 'config.toml'), SAMPLE_CONFIG, 'utf-8');
    const draft = makeDeps({ defaultConfigPath: () => 'rel-home/config.toml' });

    expect(await handleConfigDraft(draft.deps, {})).toBe(0);
    const out = draft.stdout.join('');
    expect(out).toContain(`Source (do not edit or Read raw): ${join(relHome, 'config.toml')}`);
    const match = /--path ('[^']+'|\S+)/.exec(out);
    expect(match).not.toBeNull();
    const rawArg = match![1]!;
    const unquoted = rawArg.startsWith("'") ? rawArg.slice(1, -1) : rawArg;
    expect(isAbsolute(unquoted)).toBe(true);
    expect(unquoted).toBe(join(relHome, 'config.toml'));
  });

  it.each([
    { envValue: '', expectedSubdir: join('.kimi-code'), label: 'empty string falls back to HOME/.kimi-code' },
    { envValue: undefined, expectedSubdir: join('.kimi-code'), label: 'unset falls back to HOME/.kimi-code' },
  ])('keeps config and tui defaults consistent when KIMI_CODE_HOME is $label', async ({ envValue, expectedSubdir }) => {
    const fakeHome = join(dir, 'stub-home');
    const dataHome = join(fakeHome, expectedSubdir);
    await mkdir(dataHome, { recursive: true });
    await writeFile(join(dataHome, 'config.toml'), SAMPLE_CONFIG.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 81'), 'utf-8');
    await writeFile(join(dataHome, 'tui.toml'), 'theme = "dark"\n', 'utf-8');
    await writeFile(configPath(), SAMPLE_CONFIG.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 41'), 'utf-8');

    vi.stubEnv('HOME', fakeHome);
    vi.stubEnv('KIMI_CODE_HOME', envValue);

    const deps = makeDeps({
      defaultConfigPath: () => join(getDataDir(), 'config.toml'),
      defaultTuiConfigPath: getTuiConfigPath,
    }).deps;

    expect(await handleConfigDraft(deps, {})).toBe(0);
    expect(await handleConfigDraft(deps, { target: 'tui' })).toBe(0);
    expect(await readFile(join(dataHome, 'config-new.toml'), 'utf-8')).toContain('max_steps_per_turn = 81');
    expect(await readFile(join(dataHome, 'tui-new.toml'), 'utf-8')).toContain('theme = "dark"');
    expect(await readFile(configPath(), 'utf-8')).toContain('max_steps_per_turn = 41');
  });

  it.skipIf(isNonPosixOrRoot)('does not misreport an inaccessible parent directory as a missing file', async () => {
    const lockedDir = join(dir, 'locked-dir');
    await mkdir(lockedDir);
    await writeFile(join(lockedDir, 'config.toml'), SAMPLE_CONFIG, 'utf-8');
    await chmod(lockedDir, 0o000);
    let code = -1;
    let err = '';
    try {
      const printed = makeDeps();
      code = await handleConfigDraft(printed.deps, { path: join(lockedDir, 'config.toml'), print: true });
      err = printed.stderr.join('');
    } finally {
      await chmod(lockedDir, 0o755);
    }
    expect(code).toBe(1);
    expect(err).toContain('Cannot access');
  });

  it.skipIf(isNonPosixOrRoot)('reports leftover draft files when cleanup fails after a successful write', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const candDir = join(dir, 'cand-dir');
    await mkdir(candDir);
    const customCandidate = join(candDir, 'my-draft.toml');

    expect(await handleConfigDraft(makeDeps().deps, { candidate: customCandidate })).toBe(0);
    const draft = await readFile(customCandidate, 'utf-8');
    await writeFile(customCandidate, draft.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 70'), 'utf-8');

    await chmod(candDir, 0o555);
    let code = -1;
    let out = '';
    let err = '';
    try {
      const applied = makeDeps();
      code = await handleConfigApply(applied.deps, { candidate: customCandidate });
      out = applied.stdout.join('');
      err = applied.stderr.join('');
    } finally {
      await chmod(candDir, 0o755);
    }

    expect(code).toBe(0);
    expect(await readFile(configPath(), 'utf-8')).toContain('max_steps_per_turn = 70');
    expect(out).toContain('Cleanup warning');
    expect(err).toContain('cleanup failed');
    expect(err).toContain(customCandidate);
  });
});

describe('symbolic link handling', () => {
  it.skipIf(process.platform === 'win32')('updates the symlink target without breaking the link and restores via cp command', async () => {
    const dotfiles = join(dir, 'dotfiles');
    await mkdir(dotfiles);
    const realFile = join(dotfiles, 'config.toml');
    await writeFile(realFile, SAMPLE_CONFIG, 'utf-8');
    await symlink('dotfiles/config.toml', configPath());

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    const draft = await readFile(candidatePath(), 'utf-8');
    await writeFile(candidatePath(), draft.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 130'), 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, {})).toBe(0);

    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true);
    const updatedTarget = await readFile(realFile, 'utf-8');
    expect(updatedTarget).toContain('max_steps_per_turn = 130');
    expect(updatedTarget).toContain(LIVE_SECRET);

    const restoreLine = applied.stdout.join('').split('\n').find((line) => line.includes('Restore from backup'))!;
    execFileSync('sh', ['-c', restoreLine.slice(restoreLine.indexOf('cp '))]);
    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true);
    expect(await readFile(realFile, 'utf-8')).toBe(SAMPLE_CONFIG);
  });

  it.skipIf(process.platform === 'win32')('refuses to apply when a source symlink was retargeted after draft', async () => {
    const targetA = join(dir, 'target-a.toml');
    const targetB = join(dir, 'target-b.toml');
    await writeFile(targetA, SAMPLE_CONFIG, 'utf-8');
    await writeFile(targetB, SAMPLE_CONFIG.replace('max_steps_per_turn = 50', 'max_steps_per_turn = 33'), 'utf-8');
    await symlink(targetA, configPath());

    expect(await handleConfigDraft(makeDeps().deps, {})).toBe(0);
    await rm(configPath());
    await symlink(targetB, configPath());

    expect(await handleConfigApply(makeDeps().deps, {})).toBe(1);
    expect(await readFile(targetB, 'utf-8')).toContain('max_steps_per_turn = 33');
    expect(await readFile(targetA, 'utf-8')).toContain('max_steps_per_turn = 50');
  });
});

describe('tui target and commander registration', () => {
  it('supports draft/apply for tui.toml with tui validation and reload hint', async () => {
    const tuiPath = join(dir, 'tui.toml');
    await writeFile(tuiPath, 'theme = "dark"\n', 'utf-8');

    expect(await handleConfigDraft(makeDeps().deps, { target: 'tui' })).toBe(0);
    const tuiCandidate = join(dir, 'tui-new.toml');
    await writeFile(tuiCandidate, 'theme = "light"\n', 'utf-8');

    const applied = makeDeps();
    expect(await handleConfigApply(applied.deps, { target: 'tui' })).toBe(0);
    expect(await readFile(tuiPath, 'utf-8')).toBe('theme = "light"\n');
    expect(applied.stdout.join('')).toContain('/reload-tui');
  });

  it('prints the configured executable prefix in Validate and Apply commands', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const draft = makeDeps({ cliCommand: () => "'/custom path/kimi'" });

    expect(await handleConfigDraft(draft.deps, {})).toBe(0);
    const out = draft.stdout.join('');
    expect(out).toContain(`Validate: '/custom path/kimi' doctor config `);
    expect(out).toContain(`Apply:    '/custom path/kimi' config apply config --path `);
  });

  it('runs draft and apply through commander actions and forwards non-zero exit codes', async () => {
    await writeFile(configPath(), SAMPLE_CONFIG, 'utf-8');
    const shared = makeDeps();
    const program = new Command().exitOverride();
    registerConfigCommand(program, shared.deps);

    await program.parseAsync(['config', 'draft', 'config'], { from: 'user' });
    await expect(readFile(candidatePath(), 'utf-8')).resolves.toContain('__KIMI_SECRET_');

    const failing = makeDeps();
    const failProgram = new Command().exitOverride();
    registerConfigCommand(failProgram, failing.deps);
    await expect(
      failProgram.parseAsync(
        ['config', 'apply', 'config', '--candidate', join(dir, 'missing-new.toml')],
        { from: 'user' },
      ),
    ).rejects.toThrow('exit 1');
    expect(failing.exitCodes).toEqual([1]);
  });

});
