import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { EVENT2_REGISTRY } from '@moonshot-ai/agent-core-v2/app/event/event2';
import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  handleDoctor,
  registerDoctorCommand,
  type DoctorDeps,
} from '#/cli/sub/doctor';

let dir: string;

beforeEach(async () => {
  dir = join(tmpdir(), `kimi-doctor-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function forwardSlashes(path: string): string {
  return path.replaceAll('\\', '/');
}

function makeDeps(): {
  deps: DoctorDeps;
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
    },
    stdout,
    stderr,
    exitCodes,
  };
}

async function writeValidConfig(path = join(dir, 'config.toml')): Promise<void> {
  await writeFile(
    path,
    `
[providers.kimi]
type = "kimi"
base_url = "https://api.example.com/v1"
api_key = "YOUR_API_KEY"

[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = 262144
`,
    'utf-8',
  );
}

async function writeValidTuiConfig(path = join(dir, 'tui.toml')): Promise<void> {
  await writeFile(
    path,
    `
theme = "dark"

[editor]
command = "code --wait"

[notifications]
enabled = true
notification_condition = "unfocused"

[upgrade]
auto_install = true
`,
    'utf-8',
  );
}

describe('kimi doctor', () => {
  it('skips missing default config files without failing', async () => {
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, {});

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain('SKIP config.toml');
    expect(out).toContain('SKIP tui.toml');
    expect(out).toContain('built-in defaults will apply');
  });

  it('accepts config files saved with a byte order mark', async () => {
    const { deps, stdout, stderr } = makeDeps();
    await writeFile(join(dir, 'config.toml'), '\uFEFFdefault_model = "kimi"\n', 'utf-8');
    await writeFile(join(dir, 'tui.toml'), '\uFEFFtheme = "dark"\n', 'utf-8');

    const code = await handleDoctor(deps, {});

    expect(stderr.join('')).toBe('');
    expect(code).toBe(0);
    expect(stdout.join('')).toContain('OK config.toml');
    expect(stdout.join('')).toContain('OK tui.toml');
  });

  it('keeps v2 validation for a valid config', async () => {
    const configPath = join(dir, 'config.toml');
    await writeFile(
      configPath,
      `
default_model = "kimi"

[providers.kimi]
type = "kimi"
base_url = "https://api.example.com/v1"
api_key = "YOUR_API_KEY"

[models.kimi]
provider = "kimi"
model = "kimi"
protocol = "openai"
max_context_size = 262144
`,
      'utf-8',
    );
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(stdout.join('')).toContain(`OK config.toml  ${forwardSlashes(configPath)}`);
  });

  it('shows every config path with forward slashes in one doctor run', async () => {
    await writeFile(join(dir, 'config.toml'), 'default_model = "kimi"\n', 'utf-8');
    await writeFile(join(dir, 'tui.toml'), 'theme = "dark"\n', 'utf-8');
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, {});

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    const configLine = out.split('\n').find((line) => line.includes('config.toml')) ?? '';
    const tuiLine = out.split('\n').find((line) => line.includes('tui.toml')) ?? '';
    expect(configLine).toContain(forwardSlashes(join(dir, 'config.toml')));
    expect(tuiLine).toContain(forwardSlashes(join(dir, 'tui.toml')));
    expect(configLine).not.toContain('\\');
    expect(tuiLine).not.toContain('\\');
  });

  it('reports schema-invalid sections', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = "large"
`,
      'utf-8',
    );
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('Validation issues:');
    expect(err).toContain('models.kimi.max_context_size:');
  });

  it('checks only config.toml when the config target is selected', async () => {
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain('SKIP config.toml');
    expect(out).not.toContain('tui.toml');
  });

  it('checks only tui.toml when the tui target is selected', async () => {
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'tui' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain('SKIP tui.toml');
    expect(out).not.toContain('config.toml');
  });

  it('treats a missing explicit target path as an error', async () => {
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config', path: './missing.toml' });

    expect(code).toBe(1);
    expect(stdout.join('')).toBe('');
    const err = stderr.join('');
    expect(err).toContain('Kimi doctor found 1 issue.');
    expect(err).toContain(`ERROR config.toml  ${forwardSlashes(resolve(dir, 'missing.toml'))}`);
    expect(err).toContain('File does not exist.');
    expect(err).not.toContain('tui.toml');
  });

  it('checks a valid explicit config path routed through commander', async () => {
    const configPath = join(dir, 'candidate-config.toml');
    await writeValidConfig(configPath);
    const { deps, stdout, stderr, exitCodes } = makeDeps();
    const program = new Command('kimi');
    registerDoctorCommand(program, deps);

    await program.parseAsync(['node', 'kimi', 'doctor', 'config', './candidate-config.toml']);

    expect(exitCodes).toEqual([]);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain(`OK config.toml  ${forwardSlashes(configPath)}`);
    expect(out).not.toContain('tui.toml');
    expect(out).toContain('All checked config files are valid.');
  });

  it('checks the files of this home when kimi doctor gets no argument', async () => {
    await writeValidConfig();
    await writeFile(join(dir, 'tui.toml'), 'theme = 1\n');
    vi.stubEnv('KIMI_CODE_HOME', dir);
    const { deps, stdout, stderr, exitCodes } = makeDeps();
    const program = new Command('kimi');
    registerDoctorCommand(program, { stdout: deps.stdout, stderr: deps.stderr, exit: deps.exit });

    await expect(program.parseAsync(['node', 'kimi', 'doctor'])).rejects.toThrow('exit 1');

    expect(exitCodes).toEqual([1]);
    expect(stdout.concat(stderr).join('')).toContain(`OK config.toml  ${slashPathOf(join(dir, 'config.toml'))}`);
    expect(stderr.join('')).toContain(join(dir, 'tui.toml'));
  });

  it('does not resolve the default config path when an explicit config path is provided', async () => {
    const configPath = join(dir, 'candidate-config.toml');
    await writeValidConfig(configPath);
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(
      {
        ...deps,
        defaultConfigPath: () => {
          throw new Error('default config path should not be resolved');
        },
      },
      { target: 'config', path: './candidate-config.toml' },
    );

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(stdout.join('')).toContain(`OK config.toml  ${forwardSlashes(configPath)}`);
  });

  it('checks a valid explicit tui path routed through commander', async () => {
    const tuiConfigPath = join(dir, 'candidate-tui.toml');
    await writeValidTuiConfig(tuiConfigPath);
    const { deps, stdout, stderr, exitCodes } = makeDeps();
    const program = new Command('kimi');
    registerDoctorCommand(program, deps);

    await program.parseAsync(['node', 'kimi', 'doctor', 'tui', './candidate-tui.toml']);

    expect(exitCodes).toEqual([]);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain(`OK tui.toml     ${forwardSlashes(tuiConfigPath)}`);
    expect(out).not.toContain('config.toml');
    expect(out).toContain('All checked config files are valid.');
  });

  it('aggregates config.toml and tui.toml parse errors', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[providers.kimi]
type = "kimi"

[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = 0
`,
      'utf-8',
    );
    await writeFile(join(dir, 'tui.toml'), 'editor = 123\n', 'utf-8');
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, {});

    expect(code).toBe(1);
    expect(stdout.join('')).toBe('');
    const err = stderr.join('');
    expect(err).toContain('Kimi doctor found 2 issues.');
    expect(err).toContain(`ERROR config.toml  ${forwardSlashes(join(dir, 'config.toml'))}`);
    expect(err).toContain('max_context_size');
    expect(err).toContain(`ERROR tui.toml     ${forwardSlashes(join(dir, 'tui.toml'))}`);
    expect(err).toContain('editor');
  });

  it('uses forward slashes inside the diagnostic message of the same file', async () => {
    await writeFile(join(dir, 'tui.toml'), 'editor = 123\n', 'utf-8');
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'tui' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain(`Invalid configuration in ${forwardSlashes(join(dir, 'tui.toml'))}.`);
  });

  it('formats Zod validation issues with field paths for tui.toml', async () => {
    await writeFile(
      join(dir, 'tui.toml'),
      `
editor = 123

[notifications]
enabled = "yes"
`,
      'utf-8',
    );
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'tui' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('Validation issues:');
    expect(err).toContain('editor:');
    expect(err).toContain('notifications.enabled:');
  });

  it('formats wrapped Zod validation issues with TOML-style field paths for config.toml', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[providers.kimi]
type = "kimi"

[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = "large"
`,
      'utf-8',
    );
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('Validation issues:');
    expect(err).toContain('models.kimi.max_context_size:');
  });
});

describe('kimi doctor (default v2 config validation)', () => {
  it('accepts a config valid for the v2 engine, including schema-less keys', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
default_model = "kimi"

[providers.kimi]
type = "kimi"
base_url = "https://api.example.com/v1"
api_key = "YOUR_API_KEY"

[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = 262144
`,
      'utf-8',
    );
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(stdout.join('')).toContain(`OK config.toml  ${forwardSlashes(join(dir, 'config.toml'))}`);
  });

  it('validates config.toml without loading the agent engine', async () => {
    await writeValidConfig();
    const { deps } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(EVENT2_REGISTRY.size).toBe(0);
  });

  it('reports schema-invalid sections with TOML-style field paths', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[models.kimi]
provider = "kimi"
model = "kimi"
max_context_size = "large"
`,
      'utf-8',
    );
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('Validation issues:');
    expect(err).toContain('models.kimi.max_context_size:');
  });

  it('warns about unknown top-level keys without failing', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[providrs.kimi]
type = "kimi"
`,
      'utf-8',
    );
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain(`OK config.toml  ${forwardSlashes(join(dir, 'config.toml'))}`);
    expect(out).toContain('Unknown top-level key ignored by the v2 engine: providrs.');
  });

  it('reports TOML syntax errors with line and column', async () => {
    await writeFile(join(dir, 'config.toml'), '[providers.kimi\ntype = "kimi"\n', 'utf-8');
    const { deps, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('Invalid TOML in');
    expect(err).toMatch(/\(line \d+, column \d+\)/);
  });

  it('warns about deprecated config keys without failing', async () => {
    await writeFile(
      join(dir, 'config.toml'),
      `
[loop_control]
max_retries_per_step = 3
`,
      'utf-8',
    );
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    const out = stdout.join('');
    expect(out).toContain(`OK config.toml  ${forwardSlashes(join(dir, 'config.toml'))}`);
    expect(out).toContain("'max_retries_per_step' is deprecated");
    expect(out).toContain("rename it to 'max_attempts_per_step'");
  });

  it('warns about a deprecated env var that supplies a value', async () => {
    await writeFile(join(dir, 'config.toml'), '[loop_control]\n', 'utf-8');
    vi.stubEnv('KIMI_LOOP_MAX_RETRIES_PER_STEP', '5');
    const { deps, stdout, stderr } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stderr.join('')).toBe('');
    expect(stdout.join('')).toContain(
      'Environment variable KIMI_LOOP_MAX_RETRIES_PER_STEP is deprecated; use KIMI_LOOP_MAX_ATTEMPTS_PER_STEP instead.',
    );
  });

  it('does not warn about the deprecated env var when the primary one is set', async () => {
    await writeFile(join(dir, 'config.toml'), '[loop_control]\n', 'utf-8');
    vi.stubEnv('KIMI_LOOP_MAX_RETRIES_PER_STEP', '5');
    vi.stubEnv('KIMI_LOOP_MAX_ATTEMPTS_PER_STEP', '5');
    const { deps, stdout } = makeDeps();

    const code = await handleDoctor(deps, { target: 'config' });

    expect(code).toBe(0);
    expect(stdout.join('')).not.toContain('KIMI_LOOP_MAX_RETRIES_PER_STEP');
  });
});
