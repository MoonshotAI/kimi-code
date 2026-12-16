import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

import { ENVIRONMENT_PATHS } from '@moonshot-ai/agent-core-v2/environment/environmentDefaults';
import { HostFileSystem } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostFsService';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { ProjectFsService } from '@moonshot-ai/agent-core-v2/project/projectFs/fsService';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FileMentionProvider,
  type MentionFileSuggest,
} from '#/tui/components/editor/file-mention-provider';

function ctrl(): AbortSignal {
  return new AbortController().signal;
}

const NO_FD = null;

function engineSuggest(workDir: string, additionalDirs: readonly string[] = []): MentionFileSuggest {
  const processService = new HostProcessService();
  const environment = {
    path: ENVIRONMENT_PATHS[process.platform === 'win32' ? 'win32' : 'posix'],
    process: processService,
    host: { homeDir: homedir() },
  };
  const resolver = {
    inspect: () => environment,
    acquire: () => ({ environment, track: (resource: unknown) => resource, dispose: () => {} }),
  };
  const fs = new ProjectFsService(
    { workspaceId: 'test', cwd: workDir },
    { primary: workDir, additionalDirs: additionalDirs.map((dir) => resolve(workDir, dir)) },
    new HostFileSystem(),
    resolver as never,
    { track2: () => {} } as never,
    {} as never,
  );
  Object.defineProperty(fs, 'fdResolution', { value: null });
  Object.defineProperty(fs, 'rgResolution', { value: null });
  return async function* (query, { signal }) {
    for await (const event of fs.suggestStream({ query, limit: 50, follow_gitignore: false, show_hidden: false }, signal)) {
      if (signal.aborted) return;
      yield { phase: event.phase, items: event.response.items };
    }
  };
}

function quotedMention(path: string): string {
  return `@"${path.replaceAll('\\', '/')}"`;
}

function resolveFdPath(): string | null {
  const command = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(command, ['fd'], { encoding: 'utf-8' });
  if (result.status !== 0 || !result.stdout) return null;
  const firstLine = result.stdout.split(/\r?\n/).find(Boolean);
  return firstLine ? firstLine.trim() : null;
}

const FD_PATH = resolveFdPath();
const IS_FD_INSTALLED = Boolean(FD_PATH);
const GOAL_COMMAND = {
  name: 'goal',
  description: 'Start or manage a goal',
  getArgumentCompletions: (prefix: string) =>
    prefix.length === 0
      ? [
          {
            value: 'status',
            label: 'status',
          },
        ]
      : null,
};

const NEW_COMMAND = {
  name: 'new',
  aliases: ['clear'],
  description: 'Start a fresh session in the current workspace',
};

const LARK_CALENDAR_COMMAND = {
  name: 'skill:lark-calendar',
  aliases: [],
  description: 'Manage Lark calendars',
};

const HELP_COMMAND = {
  name: 'help',
  aliases: ['h'],
  description: 'Show help',
};

const HELP_FULL_COMMAND = {
  name: 'help',
  aliases: ['h', '?'],
  description: 'Show help',
};

const ADD_DIR_COMMAND = {
  name: 'add-dir',
  description: 'Add or list an additional workspace directory',
  getArgumentCompletions: (prefix: string) =>
    prefix === '/'
      ? [
          {
            value: '/tmp/shared/',
            label: 'shared/',
            description: '/tmp/shared',
          },
        ]
      : null,
};

describe('FileMentionProvider', () => {
  let workDir: string;
  let extraDirs: string[];

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'kimi-file-mention-'));
    extraDirs = [];
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
    for (const extraDir of extraDirs) {
      rmSync(extraDir, { recursive: true, force: true });
    }
  });

  function createExtraDir(): string {
    const extraDir = mkdtempSync(join(tmpdir(), 'kimi-file-mention-extra-'));
    extraDirs.push(extraDir);
    return extraDir;
  }

  it('returns null when there is no completable prefix', async () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = await provider.getSuggestions(['hello world'], 0, 11, { signal: ctrl() });
    expect(result).toBeNull();
  });

  it('exposes workspace metadata and reports the selected variant', async () => {
    const selections: Array<{ commandName: string; path: string; start: number }> = [];
    const command = {
      name: 'skill:review',
      description: 'Review',
      skillPath: '/work/B/review/SKILL.md',
      workspaceDir: '/work/B',
    };
    const provider = new FileMentionProvider(
      [command],
      workDir,
      NO_FD,
      [],
      () => 'prompt',
      new Set(['skill:review']),
      undefined,
      (selection) => selections.push(selection),
    );
    const suggestions = await provider.getSuggestions(['/skill:rev'], 0, 10, { signal: ctrl() });
    expect(suggestions?.items[0]?.data?.['workspaceLabel']).toBe('B');
    provider.applyCompletion(['/skill:rev'], 0, 10, suggestions!.items[0]!, suggestions!.prefix);
    expect(selections).toEqual([{ commandName: 'skill:review', path: '/work/B/review/SKILL.md', start: 0 }]);

    provider.applyCompletion(['first line', 'check /rev'], 1, 10, suggestions!.items[0]!, '/rev');
    expect(selections[1]).toEqual({ commandName: 'skill:review', path: '/work/B/review/SKILL.md', start: 17 });
  });

  it('expands only duplicate workspace basenames to full paths', async () => {
    const commands = [
      { name: 'skill:review', description: 'Review A', workspaceDir: '/repos/acme/service' },
      { name: 'skill:review', description: 'Review B', workspaceDir: '/tmp/service' },
      { name: 'skill:other', description: 'Other', workspaceDir: '/work/other' },
      { name: 'skill:extra', description: 'Extra', workspaceDir: '/work/other' },
    ];
    const provider = new FileMentionProvider(
      commands,
      workDir,
      NO_FD,
      [],
      () => 'prompt',
      new Set(['skill:review', 'skill:other', 'skill:extra']),
    );

    const suggestions = await provider.getSuggestions(['/'], 0, 1, { signal: ctrl() });
    expect(suggestions?.items.map((item) => item.data?.['workspaceLabel'])).toEqual([
      '/repos/acme/service',
      '/tmp/service',
      'other',
      'other',
    ]);

    const line = 'check /rev';
    const inline = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });
    expect(inline?.items.map((item) => item.data?.['workspaceLabel'])).toEqual([
      '/repos/acme/service',
      '/tmp/service',
    ]);
  });

  it('exposes global and built-in source labels when no workspace directory exists', async () => {
    const provider = new FileMentionProvider([
      { name: 'skill:global', description: 'Global', skillSource: 'user' },
      { name: 'skill:builtin', description: 'Builtin', skillSource: 'builtin' },
    ], workDir, NO_FD);

    const suggestions = await provider.getSuggestions(['/skill:'], 0, 7, { signal: ctrl() });

    expect(Object.fromEntries(suggestions?.items.map((item) => [item.value, item.data?.['workspaceLabel']]) ?? [])).toEqual({
      'skill:global': 'Global',
      'skill:builtin': 'Built-in',
    });
  });

  it('places ordinary commands before one continuous skill group with and without fuzzy matching', async () => {
    const provider = new FileMentionProvider([
      { name: 'skill:lark-calendar', description: 'Calendar', isSkill: true },
      { name: 'plan', description: 'Toggle plan mode' },
      { name: 'skill:lark-approval', description: 'Approval', isSkill: true },
      { name: 'skill:lark-vc', description: 'Video calls', isSkill: true },
    ], workDir, NO_FD);
    const expected = [
      'plan',
      'skill:lark-calendar',
      'skill:lark-approval',
      'skill:lark-vc',
    ];

    const all = await provider.getSuggestions(['/'], 0, 1, { signal: ctrl() });
    const suggestions = await provider.getSuggestions(['/la'], 0, 3, { signal: ctrl() });

    expect(all?.items.map((item) => item.value)).toEqual([
      'plan',
      'skill:lark-approval',
      'skill:lark-calendar',
      'skill:lark-vc',
    ]);
    expect(suggestions?.items.map((item) => item.value)).toEqual(expected);
    expect(suggestions?.items[0]?.data?.['group']).toBeUndefined();
    expect(suggestions?.items.slice(1).every((item) => item.data?.['group'] === 'skill')).toBe(true);
  });

  it('does not complete slash arguments before existing free text', async () => {
    const provider = new FileMentionProvider([GOAL_COMMAND], workDir, NO_FD);
    const line = '/goal Fix the checkout docs';
    const result = await provider.getSuggestions([line], 0, '/goal '.length, { signal: ctrl() });
    expect(result).toBeNull();
  });

  it('opens @ file mention when typed in the middle of a slash command argument', async () => {
    writeFileSync(join(workDir, 'README.md'), 'readme');
    const provider = new FileMentionProvider([GOAL_COMMAND], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));
    const line = '/goal Fix the @checkout docs';
    const result = await provider.getSuggestions([line], 0, '/goal Fix the @'.length, {
      signal: ctrl(),
    });
    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('@');
    expect(result!.items.map((item) => item.value)).toContain('@README.md');
  });

  it('still completes slash arguments at the end of an empty argument', async () => {
    const provider = new FileMentionProvider([GOAL_COMMAND], workDir, NO_FD);
    const line = '/goal ';
    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });
    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('');
    expect(result!.items.map((item) => item.value)).toEqual(['status']);
  });

  it('opens add-dir directory completions after slash command completion and entering slash', async () => {
    const provider = new FileMentionProvider([ADD_DIR_COMMAND], workDir, NO_FD);
    const command = ADD_DIR_COMMAND;
    const completed = provider.applyCompletion(['/add'], 0, 4, { value: command.name, label: command.name }, '/add');
    const completedLine = completed.lines[0]!;
    const line = `${completedLine}/`;
    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

    expect(completedLine).toBe('/add-dir ');
    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('/');
    expect(result!.items.map((item) => item.value)).toEqual(['/tmp/shared/']);
  });

  it('searches slash command aliases and displays aliases in the command label', async () => {
    const provider = new FileMentionProvider([NEW_COMMAND], workDir, NO_FD);
    const line = '/clear';

    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('/clear');
    expect(result!.items[0]).toMatchObject({
      value: 'new',
      label: 'new (clear)',
    });
  });

  it('prefers exact alias matches over fuzzy skill matches', async () => {
    const provider = new FileMentionProvider(
      [NEW_COMMAND, LARK_CALENDAR_COMMAND],
      workDir,
      NO_FD,
    );
    const line = '/clear';

    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]).toMatchObject({
      value: 'new',
      label: 'new (clear)',
    });
    expect(result!.items[0]?.value).not.toBe('skill:lark-calendar');
  });

  it('does not show aliases when the primary name already matches', async () => {
    const provider = new FileMentionProvider([HELP_COMMAND], workDir, NO_FD);
    const line = '/h';

    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]).toMatchObject({
      value: 'help',
      label: 'help',
    });
  });

  it('does not show aliases in labels when query is empty', async () => {
    const provider = new FileMentionProvider([NEW_COMMAND], workDir, NO_FD);
    const line = '/';

    const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]).toMatchObject({
      value: 'new',
      label: 'new',
    });
  });

  it('includes the argument hint in the description like the inner provider does', async () => {
    const provider = new FileMentionProvider(
      [{ name: 'goal', description: 'Start or manage a goal', argumentHint: '<objective>' }],
      workDir,
      NO_FD,
    );

    const result = await provider.getSuggestions(['/go'], 0, 3, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]).toMatchObject({
      value: 'goal',
      description: '<objective> — Start or manage a goal',
    });
  });

  it('joins multiple aliases with an ASCII comma in the label', async () => {
    const provider = new FileMentionProvider([HELP_FULL_COMMAND], workDir, NO_FD);
    const result = await provider.getSuggestions(['/?'], 0, 2, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]).toMatchObject({
      value: 'help',
      label: 'help (h, ?)',
    });
  });

  it('returns null for a bare slash when no commands are registered', async () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);

    const result = await provider.getSuggestions(['/'], 0, 1, { signal: ctrl() });

    expect(result).toBeNull();
  });

  it('ranks primary-name matches above alias matches with equal scores', async () => {
    const provider = new FileMentionProvider(
      [
        { name: 'bar', aliases: ['foo'], description: 'Bar command' },
        { name: 'foo', aliases: [], description: 'Foo command' },
      ],
      workDir,
      NO_FD,
    );

    const result = await provider.getSuggestions(['/foo'], 0, 4, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items[0]?.value).toBe('foo');
    expect(result!.items[1]).toMatchObject({
      value: 'bar',
      label: 'bar (foo)',
    });
  });

  it('does not turn leading-whitespace slash into root path completion', async () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = await provider.getSuggestions([' /'], 0, 2, { signal: ctrl() });
    expect(result).toBeNull();
  });

  it('still allows forced root path completion after leading whitespace', async () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = await provider.getSuggestions([' /'], 0, 2, { signal: ctrl(), force: true });
    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('/');
  });

  it('does not trigger the @ branch when @ is preceded by a non-delimiter', async () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = await provider.getSuggestions(['email@example'], 0, 13, { signal: ctrl() });
    expect(result).toBeNull();
  });

  it('maps engine @ mention candidates without scanning the local workspace', async () => {
    writeFileSync(join(workDir, 'local-only.ts'), 'local');
    const remoteSuggest = vi.fn<MentionFileSuggest>(async function* () {
      yield {
        phase: 'final',
        items: [
          { path: 'src/app.ts', kind: 'file' as const },
          { path: 'src/components', kind: 'directory' as const },
          { path: 'docs/with space.md', kind: 'file' as const },
        ],
      };
    });
    const provider = new FileMentionProvider(
      [],
      workDir,
      NO_FD,
      [],
      () => 'prompt',
      undefined,
      remoteSuggest,
    );

    const result = await provider.getSuggestions(['@'], 0, 1, { signal: ctrl() });

    expect(remoteSuggest).toHaveBeenCalledWith('', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('@');
    expect(result!.items.map((item) => item.value)).toEqual([
      '@src/app.ts',
      '@src/components/',
      '@"docs/with space.md"',
    ]);
    expect(result!.items.some((item) => item.value.includes('local-only'))).toBe(false);

    const preview = provider.getAutocompletePreview({
      lines: ['@app'],
      cursorLine: 0,
      cursorCol: 4,
      previous: { lines: ['@'], cursorLine: 0, cursorCol: 1, suggestions: result! },
    });
    expect(preview?.prefix).toBe('@app');
    expect(preview?.items.map((item) => item.value)).toEqual(['@src/app.ts']);

    const deletion = provider.getAutocompletePreview({
      lines: ['@'],
      cursorLine: 0,
      cursorCol: 1,
      previous: { lines: ['@app'], cursorLine: 0, cursorCol: 4, suggestions: preview! },
    });
    expect(deletion).toBeNull();

    const replaced = provider.getAutocompletePreview({
      lines: ['@zzz'],
      cursorLine: 0,
      cursorCol: 4,
      previous: { lines: ['@app'], cursorLine: 0, cursorCol: 4, suggestions: preview! },
    });
    expect(replaced).toBeNull();

    const changedQuote = provider.getAutocompletePreview({
      lines: ['@"app'],
      cursorLine: 0,
      cursorCol: 5,
      previous: { lines: ['@app'], cursorLine: 0, cursorCol: 4, suggestions: preview! },
    });
    expect(changedQuote).toBeNull();

    const changedRoot = provider.getAutocompletePreview({
      lines: ['@src/a'],
      cursorLine: 0,
      cursorCol: 6,
      previous: {
        lines: ['@src'],
        cursorLine: 0,
        cursorCol: 4,
        suggestions: { prefix: '@src', items: result!.items },
      },
    });
    expect(changedRoot).toBeNull();
  });

  it('emits streaming preview updates before resolving the final @ mention list', async () => {
    const updates: string[][] = [];
    const streamSuggest: MentionFileSuggest = async function* () {
      yield { phase: 'preview', items: [] };
      yield { phase: 'preview', items: [{ path: 'README.md', kind: 'file' }] };
      yield {
        phase: 'final',
        items: [{ path: 'README.md', kind: 'file' }, { path: 'docs/readme.md', kind: 'file' }],
      };
    };
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, streamSuggest);

    const result = await provider.getSuggestions(['@read'], 0, 5, {
      signal: ctrl(),
      onUpdate: (suggestions) => updates.push((suggestions?.items ?? []).map((item) => item.value)),
    });

    expect(updates).toEqual([['@README.md']]);
    expect(result?.items.map((item) => item.value)).toEqual(['@README.md', '@docs/readme.md']);
  });

  it('clears stale preview items when the final frame is empty', async () => {
    const updates: string[][] = [];
    const streamSuggest: MentionFileSuggest = async function* () {
      yield { phase: 'preview', items: [{ path: 'README.md', kind: 'file' }] };
      yield { phase: 'final', items: [] };
    };
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, streamSuggest);

    const result = await provider.getSuggestions(['@read'], 0, 5, {
      signal: ctrl(),
      onUpdate: (suggestions) => updates.push((suggestions?.items ?? []).map((item) => item.value)),
    });

    expect(updates).toEqual([['@README.md']]);
    expect(result).toBeNull();
  });

  it('returns null instead of local candidates when engine suggestions are unavailable', async () => {
    writeFileSync(join(workDir, 'local-only.ts'), 'local');
    const unavailable = new FileMentionProvider(
      [],
      workDir,
      NO_FD,
      [],
      () => 'prompt',
      undefined,
      async function* () {
        yield* [];
      },
    );
    const failing = new FileMentionProvider(
      [],
      workDir,
      NO_FD,
      [],
      () => 'prompt',
      undefined,
      async function* () {
        yield* [];
        throw new Error('engine unavailable');
      },
    );

    await expect(unavailable.getSuggestions(['@local'], 0, 6, { signal: ctrl() })).resolves.toBeNull();
    await expect(failing.getSuggestions(['@local'], 0, 6, { signal: ctrl() })).resolves.toBeNull();
  });

  it('uses the unified engine for local @ mentions when fd is not available', async () => {
    mkdirSync(join(workDir, 'src', 'components'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'components', 'Button.tsx'), 'export {};');
    writeFileSync(join(workDir, 'README.md'), 'readme');
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));

    const result = await provider.getSuggestions(['@but'], 0, 4, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('@but');
    expect(result!.items.map((item) => item.value)).toContain('@src/components/Button.tsx');
  });

  it('uses the unified engine for additionalDirs when fd is unavailable', async () => {
    const extraDir = createExtraDir();
    mkdirSync(join(extraDir, 'src'), { recursive: true });
    writeFileSync(join(extraDir, 'src', 'Additional.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const result = await provider.getSuggestions(['@add'], 0, 4, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toContain(
      quotedMention(join(extraDir, 'src', 'Additional.ts')),
    );
  });

  it('finds deep matches in additional roots beyond the legacy 2000-entry fallback cap', async () => {
    const extraDir = createExtraDir();
    for (let i = 0; i < 2500; i++) {
      writeFileSync(join(extraDir, `entry-${i}.ts`), 'export {};');
    }
    writeFileSync(join(extraDir, 'target-needle.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const result = await provider.getSuggestions(['@target-needle'], 0, '@target-needle'.length, {
      signal: ctrl(),
    });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toContain(
      quotedMention(join(extraDir, 'target-needle.ts')),
    );
  });

  it('deduplicates engine roots equal to cwd before scanning', async () => {
    for (let i = 0; i < 1500; i++) {
      writeFileSync(join(workDir, `entry-${i}.ts`), 'export {};');
    }
    mkdirSync(join(workDir, 'deep'));
    writeFileSync(join(workDir, 'deep', 'target-needle.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [workDir], () => 'prompt', undefined, engineSuggest(workDir, [workDir]));

    const result = await provider.getSuggestions(['@target-needle'], 0, '@target-needle'.length, {
      signal: ctrl(),
    });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toContain('@deep/target-needle.ts');
  });

  it('scans additionalDirs alongside a large cwd', async () => {
    for (let i = 0; i < 2000; i++) {
      writeFileSync(join(workDir, `filler-${i}.ts`), 'export {};');
    }
    const extraDir = createExtraDir();
    mkdirSync(join(extraDir, 'deep'), { recursive: true });
    writeFileSync(join(extraDir, 'deep', 'target-needle.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const result = await provider.getSuggestions(['@target-needle'], 0, '@target-needle'.length, {
      signal: ctrl(),
    });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toContain(
      quotedMention(join(extraDir, 'deep', 'target-needle.ts')),
    );
  });

  it.runIf(IS_FD_INSTALLED)(
    'uses fd for additionalDirs even when cwd is large enough to exhaust the fallback scanner',
    async () => {
      for (let i = 0; i < 2000; i++) {
        writeFileSync(join(workDir, `filler-${i}.ts`), 'export {};');
      }
      const extraDir = createExtraDir();
      mkdirSync(join(extraDir, 'deep'), { recursive: true });
      writeFileSync(join(extraDir, 'deep', 'target-needle.ts'), 'export {};');
      const provider = new FileMentionProvider([], workDir, FD_PATH!, [extraDir]);

      const result = await provider.getSuggestions(['@target-needle'], 0, '@target-needle'.length, {
        signal: ctrl(),
      });

      expect(result).not.toBeNull();
      expect(result!.items.map((item) => item.value)).toContain(
        quotedMention(join(extraDir, 'deep', 'target-needle.ts')),
      );
    },
  );

  it.runIf(IS_FD_INSTALLED)(
    'treats a bare fd command name as executable and resolves it via PATH',
    async () => {
      for (let i = 0; i < 2000; i++) {
        writeFileSync(join(workDir, `filler-${i}.ts`), 'export {};');
      }
      const extraDir = createExtraDir();
      mkdirSync(join(extraDir, 'deep'), { recursive: true });
      writeFileSync(join(extraDir, 'deep', 'target-needle.ts'), 'export {};');
      const provider = new FileMentionProvider([], workDir, 'fd', [extraDir]);

      const result = await provider.getSuggestions(['@target-needle'], 0, '@target-needle'.length, {
        signal: ctrl(),
      });

      expect(result).not.toBeNull();
      expect(result!.items.map((item) => item.value)).toContain(
        quotedMention(join(extraDir, 'deep', 'target-needle.ts')),
      );
    },
  );

  it('keeps cwd @ mention values relative and additionalDir values absolute', async () => {
    mkdirSync(join(workDir, 'src'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'Cwd.ts'), 'export {};');
    const extraDir = createExtraDir();
    mkdirSync(join(extraDir, 'src'), { recursive: true });
    writeFileSync(join(extraDir, 'src', 'Additional.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const cwdResult = await provider.getSuggestions(['@cwd'], 0, 4, { signal: ctrl() });
    expect(cwdResult).not.toBeNull();
    expect(cwdResult!.items.map((item) => item.value)).toContain('@src/Cwd.ts');

    const additionalResult = await provider.getSuggestions(['@add'], 0, 4, { signal: ctrl() });
    expect(additionalResult).not.toBeNull();
    expect(additionalResult!.items.map((item) => item.value)).toContain(
      quotedMention(join(extraDir, 'src', 'Additional.ts')),
    );
  });

  it('describes engine @ mentions by the path they insert: relative in cwd, absolute in additionalDirs', async () => {
    mkdirSync(join(workDir, 'src'), { recursive: true });
    writeFileSync(join(workDir, 'src', 'beta.ts'), 'export {};');
    const extraDir = createExtraDir();
    writeFileSync(join(extraDir, 'beta-extra.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const result = await provider.getSuggestions(['@beta'], 0, 5, { signal: ctrl() });

    expect(result).not.toBeNull();
    const described = result!.items.map((item) => [item.label, item.description]);
    expect(described).toContainEqual(['beta.ts', 'src/beta.ts']);
    expect(described).toContainEqual(['beta-extra.ts', join(extraDir, 'beta-extra.ts').replaceAll('\\', '/')]);
  });

  it('deduplicates cwd and additionalDir candidates by absolute path', async () => {
    const extraDir = join(workDir, 'extra');
    mkdirSync(join(extraDir, 'src'), { recursive: true });
    writeFileSync(join(extraDir, 'src', 'Overlap.ts'), 'export {};');
    const provider = new FileMentionProvider([], workDir, NO_FD, [extraDir], () => 'prompt', undefined, engineSuggest(workDir, [extraDir]));

    const result = await provider.getSuggestions(['@overlap'], 0, 8, { signal: ctrl() });

    expect(result).not.toBeNull();
    const overlapItems = result!.items.filter((item) => item.label === 'Overlap.ts');
    expect(overlapItems).toHaveLength(1);
    expect(overlapItems[0]?.value).toBe('@extra/src/Overlap.ts');
  });

  it.runIf(IS_FD_INSTALLED)(
    'does not bypass fd filtering with filesystem suggestions when fd returns no matches',
    async () => {
      writeFileSync(join(workDir, 'README.md'), 'readme');
      const provider = new FileMentionProvider([], workDir, FD_PATH!);

      const result = await provider.getSuggestions(['@zzz-no-match-xyz'], 0, '@zzz-no-match-xyz'.length, {
        signal: ctrl(),
      });

      expect(result).toBeNull();
    },
  );

  it('matches @ file mentions regardless of query case and prefers exact-case matches within the same tier', async () => {
    for (const name of [
      'addUser.ts',
      'AddUserService.java',
      'UserController.java',
      'UserAccount.ts',
      'userAccountHelper.ts',
    ]) {
      writeFileSync(join(workDir, name), '');
    }

    const fdPaths = IS_FD_INSTALLED ? [FD_PATH!] : [];
    const providers = [
      ...fdPaths.map((fdPath) => new FileMentionProvider([], workDir, fdPath)),
      new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir)),
    ];
    for (const provider of providers) {
      const add = await provider.getSuggestions(['@Add'], 0, 4, { signal: ctrl() });
      const addValues = add?.items.map((item) => item.value) ?? [];
      expect(addValues).toContain('@addUser.ts');
      expect(addValues).toContain('@AddUserService.java');
      expect(addValues.indexOf('@AddUserService.java')).toBeLessThan(addValues.indexOf('@addUser.ts'));

      const upper = await provider.getSuggestions(['@User'], 0, 5, { signal: ctrl() });
      const upperValues = upper?.items.map((item) => item.value) ?? [];
      expect(upperValues).toContain('@UserAccount.ts');
      expect(upperValues).toContain('@userAccountHelper.ts');
      expect(upperValues.indexOf('@UserAccount.ts')).toBeLessThan(upperValues.indexOf('@userAccountHelper.ts'));

      const lower = await provider.getSuggestions(['@user'], 0, 5, { signal: ctrl() });
      const lowerValues = lower?.items.map((item) => item.value) ?? [];
      expect(lowerValues.indexOf('@userAccountHelper.ts')).toBeLessThan(lowerValues.indexOf('@UserAccount.ts'));
    }
  });

  it('engine-backed @ mentions rank match quality before gitignored status and exclude .git', async () => {
    expect(spawnSync('git', ['init', '--quiet'], { cwd: workDir }).status).toBe(0);
    mkdirSync(join(workDir, 'src'));
    writeFileSync(join(workDir, '.gitignore'), 'ignored.ts\n');
    writeFileSync(join(workDir, 'kept.ts'), 'kept');
    writeFileSync(join(workDir, 'ignored.ts'), 'ignored');
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));

    const result = await provider.getSuggestions(['@ts'], 0, 3, { signal: ctrl() });

    expect(result).not.toBeNull();
    const values = result!.items.map((item) => item.value);
    expect(values).toEqual(['@kept.ts', '@ignored.ts']);
    expect(values.some((value) => value.startsWith('@.git'))).toBe(false);

    writeFileSync(join(workDir, '.gitignore'), '.tmp/**\n');
    mkdirSync(join(workDir, '.tmp'));
    writeFileSync(join(workDir, '.tmp', 'ignored.ts'), 'ignored');
    for (let i = 0; i < 25; i++) writeFileSync(join(workDir, `weak-${i}.tmp.ts`), 'weak');
    const exact = await provider.getSuggestions(['@.tmp'], 0, 5, { signal: ctrl() });
    expect(exact?.items[0]?.value).toBe('@.tmp/');
  });

  it('completes an unclosed quoted @ mention through the engine', async () => {
    mkdirSync(join(workDir, 'actions'));
    mkdirSync(join(workDir, 'activity'));
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));

    const result = await provider.getSuggestions(['@"ac'], 0, 4, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.prefix).toBe('@"ac');
    expect(result!.items.map((item) => item.value)).toEqual(
      expect.arrayContaining(['@"actions/"', '@"activity/"']),
    );
  });

  it('quotes @ mention paths with spaces', async () => {
    mkdirSync(join(workDir, 'my folder'));
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));

    const result = await provider.getSuggestions(['@my'], 0, 3, { signal: ctrl() });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toContain('@"my folder/"');
  });

  it('does not recurse into symlinked directories during @ mention', async () => {
    writeFileSync(join(workDir, 'target.txt'), 'target');
    symlinkSync('.', join(workDir, 'current'), 'dir');
    const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt', undefined, engineSuggest(workDir));

    const result = await provider.getSuggestions(['@target'], 0, 7, { signal: ctrl() });

    expect(result).not.toBeNull();
    const values = result!.items.map((item) => item.value);
    expect(values).toContain('@target.txt');
    expect(values.some((value) => value.startsWith('@current/'))).toBe(false);
  });

  it('delegates path suggestions to pi-tui for regular path completion', async () => {
    mkdirSync(join(workDir, 'src'));
    writeFileSync(join(workDir, 'README.md'), 'readme');
    const provider = new FileMentionProvider([], workDir, NO_FD);

    const result = await provider.getSuggestions([''], 0, 0, { signal: ctrl(), force: true });

    expect(result).not.toBeNull();
    expect(result!.items.map((item) => item.value)).toEqual(['src/', 'README.md']);
  });

  it('applyCompletion delegates file and directory insertion to pi-tui', () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);

    const file = provider.applyCompletion(
      ['hey @read'],
      0,
      9,
      { value: '@README.md', label: 'README.md' },
      '@read',
    );
    expect(file.lines[0]).toBe('hey @README.md ');

    const dir = provider.applyCompletion(
      ['hey @sr'],
      0,
      7,
      { value: '@src/', label: 'src/' },
      '@sr',
    );
    expect(dir.lines[0]).toBe('hey @src/');
  });

  it('does not recut a path item just because the cursor is on an @ token', () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = provider.applyCompletion(
      ['@'],
      0,
      1,
      { value: 'README.md', label: 'README.md' },
      '',
    );

    expect(result.lines[0]).toBe('@README.md');
  });

  it('does not recut a stale @-named path item after the user types @', () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const result = provider.applyCompletion(
      ['@'],
      0,
      1,
      { value: '@scope/', label: '@scope/' },
      '',
    );

    expect(result.lines[0]).toBe('@@scope/');
  });

  it('still applies path completion for a directory whose name starts with @', () => {
    const provider = new FileMentionProvider([], workDir, NO_FD);
    const line = 'cd ';
    const result = provider.applyCompletion(
      [line],
      0,
      line.length,
      { value: '@scope/', label: '@scope/' },
      '',
    );

    expect(result.lines[0]).toBe('cd @scope/');
  });

  describe('applyCompletion live @ token', () => {
    const selectedDir = {
      value: '@/mnt/e/mlbb-android-2.1.46.1156.1_HB/',
      label: 'mlbb-android-2.1.46.1156.1_HB/',
    };

    it('replaces the live @ token when the cached prefix is a stale shorter query', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = ' @/mnt/e/mlbb-simple-android-trunk';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        selectedDir,
        '@/mnt/e/mlbb-simple-and',
      );

      expect(result.lines[0]).toBe(' @/mnt/e/mlbb-android-2.1.46.1156.1_HB/');
      expect(result.cursorCol).toBe(' @/mnt/e/mlbb-android-2.1.46.1156.1_HB/'.length);
    });

    it('replaces the live @ token when the cached prefix is longer than the current token', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@/mnt/e/mlbb-simple-and';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        selectedDir,
        '@/mnt/e/mlbb-simple-android-trunk',
      );

      expect(result.lines[0]).toBe('@/mnt/e/mlbb-android-2.1.46.1156.1_HB/');
    });

    it('replaces the live @ token when the cached prefix is a suffix of a path that contains @', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@packages/@';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        { value: '@src/', label: 'src/' },
        '@',
      );

      expect(result.lines[0]).toBe('@src/');
    });

    it('replaces only the current @ token when earlier text is present', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = 'see @a @/mnt/e/mlbb-simple-android-trunk';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        selectedDir,
        '@/mnt/e/mlbb-simple-and',
      );

      expect(result.lines[0]).toBe('see @a @/mnt/e/mlbb-android-2.1.46.1156.1_HB/');
    });

    it('does not splice when the cursor has already left the @ token', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@/mnt/e/mlbb-simple-and ';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        selectedDir,
        '@/mnt/e/mlbb-simple-and',
      );

      expect(result.lines[0]).toBe(line);
      expect(result.cursorCol).toBe(line.length);
    });

    it('replaces an unclosed quoted @ token when the cached prefix is stale', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@"ac';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        { value: '@"actions/"', label: 'actions/' },
        '@"a',
      );

      expect(result.lines[0]).toBe('@"actions/"');
      expect(result.cursorCol).toBe('@"actions/'.length);
    });

    it('quotes a stale unquoted mention item when the live token is quoted', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@"ac"';
      const result = provider.applyCompletion(
        [line],
        0,
        4,
        { value: '@actions/', label: 'actions/' },
        '@ac',
      );

      expect(result.lines[0]).toBe('@"actions/"');
      expect(result.cursorCol).toBe('@"actions/'.length);
    });

    it('consumes the closing quote after the cursor for a quoted fallback item', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@"ac"';
      const result = provider.applyCompletion(
        [line],
        0,
        4,
        { value: '@"actions/"', label: 'actions/' },
        '@"ac',
      );

      expect(result.lines[0]).toBe('@"actions/"');
      expect(result.cursorCol).toBe('@"actions/'.length);
    });

    it('replaces a quoted @ token that contains spaces when the cached prefix is stale', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD);
      const line = '@"my folder/te';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        { value: '@"my folder/test.txt"', label: 'test.txt' },
        '@"my',
      );

      expect(result.lines[0]).toBe('@"my folder/test.txt" ');
    });
  });

  describe('bash-mode path completion dotfile filtering', () => {
    it('hides dot-prefixed entries (matching /add-dir) in bash mode', async () => {
      mkdirSync(join(workDir, '.hidden'));
      mkdirSync(join(workDir, 'visible'));
      writeFileSync(join(workDir, '.dotfile'), '');
      writeFileSync(join(workDir, 'normal.txt'), '');

      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'bash');
      const text = `cd "${workDir}/`;
      const result = await provider.getSuggestions([text], 0, text.length, {
        signal: ctrl(),
        force: true,
      });

      expect(result).not.toBeNull();
      const labels = result!.items.map((item) => item.label);
      expect(labels).toContain('visible/');
      expect(labels).toContain('normal.txt');
      expect(labels).not.toContain('.hidden/');
      expect(labels).not.toContain('.dotfile');
    });

    it('keeps dot-prefixed entries in prompt mode', async () => {
      mkdirSync(join(workDir, '.hidden'));
      writeFileSync(join(workDir, '.dotfile'), '');

      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt');
      const text = `cd "${workDir}/`;
      const result = await provider.getSuggestions([text], 0, text.length, {
        signal: ctrl(),
        force: true,
      });

      expect(result).not.toBeNull();
      const labels = result!.items.map((item) => item.label);
      expect(labels).toContain('.hidden/');
      expect(labels).toContain('.dotfile');
    });
  });

  describe('native absolute path completion', () => {
    it.each(['bash', 'prompt'] as const)(
      'completes absolute paths written with native separators or forward slashes in %s mode',
      async (mode) => {
        mkdirSync(join(workDir, 'visible'));
        writeFileSync(join(workDir, 'visible', 'notes.md'), '');
        const slashWorkDir = workDir.replaceAll('\\', '/');
        const provider = new FileMentionProvider([], workDir, NO_FD, [], () => mode);
        const cases = [
          { prefix: `${workDir}${sep}`, value: `"${slashWorkDir}/visible/"` },
          { prefix: `${slashWorkDir}/`, value: `"${slashWorkDir}/visible/"` },
          { prefix: `${workDir}${sep}vis`, value: `"${slashWorkDir}/visible/"` },
          { prefix: `${workDir}${sep}visible${sep}no`, value: `"${slashWorkDir}/visible/notes.md"` },
        ];

        for (const { prefix, value } of cases) {
          const text = `cd "${prefix}`;
          const result = await provider.getSuggestions([text], 0, text.length, {
            signal: ctrl(),
            force: true,
          });
          expect(result?.items.map((item) => item.value), text).toEqual([value]);
        }
      },
    );
  });

  describe('bash-mode path applyCompletion', () => {
    it('does not double the leading slash for a bare / path', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'bash');
      const result = provider.applyCompletion(
        ['/'],
        0,
        1,
        { value: '/Applications/', label: 'Applications/' },
        '/',
      );
      expect(result.lines[0]).toBe('/Applications/');
      expect(result.cursorCol).toBe('/Applications/'.length);
    });

    it('replaces the path prefix after a command without a trailing space', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'bash');
      const result = provider.applyCompletion(
        ['cd /App'],
        0,
        7,
        { value: '/Applications/', label: 'Applications/' },
        '/App',
      );
      expect(result.lines[0]).toBe('cd /Applications/');
      expect(result.cursorCol).toBe('cd /Applications/'.length);
    });

    it('keeps the cursor inside the closing quote for a spaced directory', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'bash');
      const result = provider.applyCompletion(
        ['cd /tmp/My'],
        0,
        10,
        { value: '"/tmp/My Dir/"', label: 'My Dir/' },
        '/tmp/My',
      );
      expect(result.lines[0]).toBe('cd "/tmp/My Dir/"');
      expect(result.cursorCol).toBe('cd "/tmp/My Dir/'.length);
    });

    it('keeps pi-tui slash-command behaviour in prompt mode', () => {
      const provider = new FileMentionProvider([], workDir, NO_FD, [], () => 'prompt');
      const result = provider.applyCompletion(
        ['/'],
        0,
        1,
        { value: 'help', label: 'help' },
        '/',
      );
      expect(result.lines[0]).toBe('/help ');
    });
  });

  describe('bash-mode slash argument completion suppression', () => {
    it('does not invoke slash argument completions for an absolute path in bash mode', async () => {
      const getArgumentCompletions = vi.fn(() => [
        { value: '/should-not-appear/', label: 'should-not-appear/' },
      ]);
      const provider = new FileMentionProvider(
        [{ name: 'add-dir', description: 'Add directory', getArgumentCompletions }],
        workDir,
        NO_FD,
        [],
        () => 'bash',
      );

      const text = '/add-dir/tmp/';
      const result = await provider.getSuggestions([text], 0, text.length, {
        signal: ctrl(),
        force: true,
      });

      expect(getArgumentCompletions).not.toHaveBeenCalled();
      expect(result?.items.map((item) => item.label) ?? []).not.toContain('should-not-appear/');
    });

    it('does not invoke slash argument completions for a trailing-space command in bash mode', async () => {
      const getArgumentCompletions = vi.fn(() => [{ value: 'list', label: 'list' }]);
      const provider = new FileMentionProvider(
        [{ name: 'add-dir', description: 'Add directory', getArgumentCompletions }],
        workDir,
        NO_FD,
        [],
        () => 'bash',
      );

      const text = '/add-dir ';
      const result = await provider.getSuggestions([text], 0, text.length, {
        signal: ctrl(),
        force: true,
      });

      expect(getArgumentCompletions).not.toHaveBeenCalled();
      expect(result?.items.map((item) => item.label) ?? []).not.toContain('list');
    });

    it('keeps slash argument completion in prompt mode', async () => {
      const getArgumentCompletions = vi.fn(() => [{ value: '/shared/', label: 'shared/' }]);
      const provider = new FileMentionProvider(
        [{ name: 'add-dir', description: 'Add directory', getArgumentCompletions }],
        workDir,
        NO_FD,
        [],
        () => 'prompt',
      );

      const text = '/add-dir /';
      const result = await provider.getSuggestions([text], 0, text.length, {
        signal: ctrl(),
        force: false,
      });

      expect(getArgumentCompletions).toHaveBeenCalled();
      expect(result?.items.map((item) => item.label)).toContain('shared/');
    });
  });

  describe('skill order', () => {
    function orderedProvider(): FileMentionProvider {
      const commands = [
        { name: 'skill:review', description: 'Review', isSkill: true, skillSource: 'project' as const, workspaceDir: '/work/zeta', skillPath: '/work/zeta/review/SKILL.md' },
        { name: 'skill:review', description: 'Review', isSkill: true, skillSource: 'project' as const, workspaceDir: '/work/alpha', skillPath: '/work/alpha/review/SKILL.md' },
        { name: 'check-docs', description: 'Docs', isSkill: true, skillSource: 'builtin' as const, skillPath: 'builtin://check-docs' },
        { name: 'skill:lint', description: 'Lint', isSkill: true, skillSource: 'project' as const, workspaceDir: workDir, skillPath: `${workDir}/lint/SKILL.md` },
        { name: 'plan', description: 'Toggle plan mode' },
        { name: 'skill:brainstorm', description: 'Brainstorm', isSkill: true, skillSource: 'user' as const, skillPath: '/home/skills/brainstorm/SKILL.md' },
        { name: 'skill:agent-browser', description: 'Browse', isSkill: true, skillSource: 'extra' as const, skillPath: '/extra/agent-browser/SKILL.md' },
      ];
      return new FileMentionProvider(
        commands,
        workDir,
        NO_FD,
        [],
        () => 'prompt',
        new Set(commands.filter((command) => command.isSkill === true).map((command) => command.name)),
      );
    }

    function emptyQueryOrder(): string[] {
      return [
        `${workDir}/lint/SKILL.md`,
        '/work/alpha/review/SKILL.md',
        '/work/zeta/review/SKILL.md',
        '/extra/agent-browser/SKILL.md',
        '/home/skills/brainstorm/SKILL.md',
        'builtin://check-docs',
      ];
    }

    it('lists commands first, then skills by source group with the current folder first', async () => {
      const result = await orderedProvider().getSuggestions(['/'], 0, 1, { signal: ctrl() });

      expect(result?.items[0]?.value).toBe('plan');
      expect(result?.items.slice(1).map((item) => item.data?.['skillPath'])).toEqual(emptyQueryOrder());
    });

    it('orders inline skill suggestions the same way', async () => {
      const line = 'hello /';
      const result = await orderedProvider().getSuggestions([line], 0, line.length, { signal: ctrl() });

      expect(result?.items.map((item) => item.data?.['skillPath'])).toEqual(emptyQueryOrder());
    });

    it('keeps the server default variant first once a query is typed', async () => {
      const result = await orderedProvider().getSuggestions(['/skill:review'], 0, 13, { signal: ctrl() });

      expect(result?.items.map((item) => item.data?.['skillPath'])).toEqual([
        '/work/zeta/review/SKILL.md',
        '/work/alpha/review/SKILL.md',
      ]);
    });
  });

  describe('inline skill completion', () => {
    const REVIEW_COMMAND = {
      name: 'skill:review',
      aliases: [],
      description: 'Review changes',
    };
    const SECURITY_COMMAND = {
      name: 'skill:security',
      aliases: [],
      description: 'Check security',
    };
    const SKILL_NAMES = new Set(['skill:review', 'skill:security']);

    function skillProvider(
      commands: ConstructorParameters<typeof FileMentionProvider>[0] = [
        REVIEW_COMMAND,
        SECURITY_COMMAND,
        HELP_COMMAND,
      ],
    ) {
      return new FileMentionProvider(
        commands,
        workDir,
        NO_FD,
        [],
        () => 'prompt',
        SKILL_NAMES,
      );
    }

    it('offers skill-only suggestions for a `/` after whitespace mid-input', async () => {
      const provider = skillProvider();
      const line = 'hello /';
      const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

      expect(result).not.toBeNull();
      expect(result!.prefix).toBe('/');
      expect(result!.items.map((item) => item.value).toSorted()).toEqual([
        'skill:review',
        'skill:security',
      ]);
    });

    it('filters inline suggestions by the typed prefix', async () => {
      const provider = skillProvider();
      const line = 'hello /rev';
      const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });

      expect(result).not.toBeNull();
      expect(result!.prefix).toBe('/rev');
      expect(result!.items.map((item) => item.value)).toEqual(['skill:review']);
    });

    it('offers the skill picker for a `/` at the start of a later line', async () => {
      const provider = skillProvider();
      const result = await provider.getSuggestions(['first line', '/'], 1, 1, { signal: ctrl() });

      expect(result).not.toBeNull();
      expect(result!.items.map((item) => item.value).toSorted()).toEqual([
        'skill:review',
        'skill:security',
      ]);
    });

    it('stays in skill-only mode while typing a token on a later line', async () => {
      const provider = skillProvider();
      const result = await provider.getSuggestions(['first line', '/rev'], 1, 4, {
        signal: ctrl(),
      });

      expect(result).not.toBeNull();
      expect(result!.prefix).toBe('/rev');
      expect(result!.items.map((item) => item.value)).toEqual(['skill:review']);
    });

    it('offers inline skills on an indented later line', async () => {
      const provider = skillProvider();
      const result = await provider.getSuggestions(['first line', '  /skill:rev'], 1, 12, {
        signal: ctrl(),
      });

      expect(result).not.toBeNull();
      expect(result!.prefix).toBe('/skill:rev');
      expect(result!.items.map((item) => item.value)).toEqual(['skill:review']);
    });

    it('offers inline skills for an indented token on the first line', async () => {
      const provider = skillProvider();
      const result = await provider.getSuggestions(['  /skill:rev'], 0, 12, { signal: ctrl() });

      expect(result).not.toBeNull();
      expect(result!.prefix).toBe('/skill:rev');
      expect(result!.items.map((item) => item.value)).toEqual(['skill:review']);
    });

    it('does not leak built-in commands onto later lines', async () => {
      const provider = skillProvider();
      const result = await provider.getSuggestions(['first line', '/hel'], 1, 4, {
        signal: ctrl(),
      });

      expect(result?.items.map((item) => item.value) ?? []).not.toContain('help');
    });

    it('returns null for a prose slash when no skills are registered', async () => {
      const provider = new FileMentionProvider([HELP_COMMAND], workDir, NO_FD, [], () => 'prompt');
      const line = 'hello /';
      const result = await provider.getSuggestions([line], 0, line.length, { signal: ctrl() });
      expect(result).toBeNull();
    });

    it('keeps slash-command argument completions ahead of inline skills', async () => {
      const provider = skillProvider([ADD_DIR_COMMAND, REVIEW_COMMAND]);
      const line = '/add-dir /';
      const result = await provider.getSuggestions([line], 0, line.length, {
        signal: ctrl(),
        force: false,
      });

      expect(result).not.toBeNull();
      expect(result!.items.map((item) => item.value)).toEqual(['/tmp/shared/']);
    });

    it('applyCompletion preserves the slash and appends a trailing space', () => {
      const provider = skillProvider();
      const line = 'hello /rev';
      const result = provider.applyCompletion(
        [line],
        0,
        line.length,
        { value: 'skill:review', label: 'skill:review', data: { inlineSkill: true } },
        '/rev',
      );

      expect(result.lines[0]).toBe('hello /skill:review ');
      expect(result.cursorCol).toBe('hello /skill:review '.length);
    });
  });
});
