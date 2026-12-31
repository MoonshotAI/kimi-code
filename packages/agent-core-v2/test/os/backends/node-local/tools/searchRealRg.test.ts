import { execFileSync, spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { rgPath } from '@vscode/ripgrep';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { probeHostEnvironmentFromNode } from '#/_base/execEnv/environmentProbe';
import { type GlobInput } from '#/features/files/tools/glob/glob';
import { GlobTool } from '#/features/files/tools/glob/globTool';
import { type GrepInput } from '#/features/files/tools/grep/grep';
import { GrepTool } from '#/features/files/tools/grep/grepTool';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { stubAgentEnvironment } from '../../../../environment/stubs';
import { stubWorkspaceContext } from '../../../../session/workspaceContext/stub-workspace-context';
import { runNativeTool, type NativeToolRunResult } from '../../../../tools/fixtures/execute-tool';

vi.mock('#/os/backends/node-local/tools/rgLocator', () => ({
  ensureRgPath: vi.fn(async () => ({ path: rgPath, source: 'system-path' })),
  rgUnavailableMessage: String,
}));

const signal = new AbortController().signal;
const NO_MATCH = { Glob: 'No matches found', Grep: 'No non-sensitive matches found' } as const;
const isWindows = process.platform === 'win32';
const canReadEverything = process.getuid?.() === 0;

let root: string;
let host: IHostEnvironment;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'search-rg-')));
  host = { _serviceBrand: undefined, ...(await probeHostEnvironmentFromNode()), ready: Promise.resolve() };
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

function environment() {
  return stubAgentEnvironment(
    Object.assign(
      new FakeEnvironment(
        { environmentId: 'local', generation: 'test' },
        { capabilities: ['fs', 'process'], pathClass: host.pathClass },
      ),
      { fs: new HostFileSystem(), process: new HostProcessService(), host },
    ),
  );
}

function textOf({ output }: NativeToolRunResult): string {
  if (typeof output !== 'string') throw new TypeError('expected text output');
  return output;
}

async function grep(args: GrepInput): Promise<{ output: string; isError: boolean }> {
  const tool = new GrepTool(environment(), stubWorkspaceContext(root), noopTelemetryService);
  const result = await runNativeTool(tool, { turnId: 0, toolCallId: 'grep', args, signal });
  return { output: textOf(result), isError: result.isError === true };
}

async function glob(args: GlobInput): Promise<{ output: string; isError: boolean }> {
  const tool = new GlobTool(environment(), stubWorkspaceContext(root), noopTelemetryService);
  const result = await runNativeTool(tool, { turnId: 0, toolCallId: 'glob', args, signal });
  return { output: textOf(result), isError: result.isError === true };
}

async function write(files: Readonly<Record<string, string | Buffer>>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}

function windowsUser(): string {
  return execFileSync('whoami', { encoding: 'utf8' }).trim();
}

async function denyAccess(folder: string): Promise<void> {
  if (isWindows) execFileSync('icacls', [folder, '/deny', `${windowsUser()}:(OI)(CI)(RX)`]);
  else await fs.chmod(folder, 0o000);
}

async function allowAccess(folder: string): Promise<void> {
  if (isWindows) execFileSync('icacls', [folder, '/remove:d', windowsUser()]);
  else await fs.chmod(folder, 0o755);
}

function needles(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, 'needle\n']));
}

/** Finds the same file filter with both tools and returns the files, or the text when there are none. */
async function filesMatching(pattern: string, options: { path?: string; include_ignored?: boolean } = {}) {
  const found = {
    Glob: await glob({ pattern, head_limit: 0, ...options }),
    Grep: await grep({ pattern: 'needle', glob: pattern, head_limit: 0, ...options }),
  };
  const files = (tool: 'Glob' | 'Grep') => {
    const { output, isError } = found[tool];
    if (isError) throw new Error(`${tool} ${pattern}: ${output}`);
    const lines = output.split('\n').filter((line) => line !== NO_MATCH[tool] && !isIgnoredNotice(line));
    return lines.toSorted();
  };
  return { Glob: files('Glob'), Grep: files('Grep'), found };
}

function isIgnoredNotice(line: string): boolean {
  return line.includes('excluded by ignore files such as .gitignore');
}

describe('file patterns of Grep and Glob (real ripgrep)', () => {
  const TREE = ['top.js', 'a.ts', 'migrations/main/a.js', 'migrations/main/deep/b.js', 'nested/migrations/main/c.js'];

  it.each<[pattern: string, expected: readonly string[]]>([
    ['*.js', ['top.js', 'migrations/main/a.js', 'migrations/main/deep/b.js', 'nested/migrations/main/c.js']],
    ['*.{js,ts}', TREE],
    ['migrations/main/*.js', ['migrations/main/a.js']],
    ['./migrations/main/*.js', ['migrations/main/a.js']],
    ['/migrations/main/*.js', ['migrations/main/a.js']],
    ['<root>/migrations/main/*.js', ['migrations/main/a.js']],
    ['migrations/**/*.js', ['migrations/main/a.js', 'migrations/main/deep/b.js']],
    ['**/migrations/main/*.js', ['migrations/main/a.js', 'nested/migrations/main/c.js']],
    ['/*.js', ['top.js']],
    ['!migrations/**', ['top.js', 'a.ts', 'nested/migrations/main/c.js']],
    ['!./migrations/main/*.js', ['top.js', 'a.ts', 'migrations/main/deep/b.js', 'nested/migrations/main/c.js']],
    ['!*.js', ['a.ts']],
    ['missing/*.js', []],
  ])('reads %s relative to the search path', async (pattern, expected) => {
    await write(needles(TREE));

    const { Glob, Grep } = await filesMatching(pattern.replace('<root>', root.replaceAll('\\', '/')));

    expect(Glob).toEqual(expected.toSorted());
    expect(Grep).toEqual(expected.toSorted());
  });

  it('reads the pattern relative to `path` when only a subdirectory is searched', async () => {
    await write(needles(TREE));

    expect((await grep({ pattern: 'needle', path: 'migrations', glob: 'main/*.js' })).output).toBe('migrations/main/a.js');
    expect((await glob({ pattern: 'main/*.js', path: 'migrations' })).output).toBe('main/a.js');
  });

  it.each<[searched: string, pattern: string, expected: readonly string[]]>([
    ['src', 'src/**/*.ts', ['src/a.ts', 'src/ui/b.ts', 'src/ui/src/c.ts']],
    ['src', './src/ui/*.ts', ['src/ui/b.ts']],
    ['src', '**/src/**/*.ts', ['src/a.ts', 'src/ui/b.ts', 'src/ui/src/c.ts']],
    ['src', '<root>/**/*.ts', ['src/a.ts', 'src/ui/b.ts', 'src/ui/src/c.ts']],
    ['src', '{src,lib}/*.ts', ['src/a.ts']],
    ['src', 'ui/*.ts', ['src/ui/b.ts']],
    ['src', 'lib/*.ts', []],
    ['src', '!src/ui/**', ['src/a.ts', 'src/a.js']],
    ['src/ui', '**/src/*.ts', ['src/ui/src/c.ts']],
    ['src/ui', 'src/*.ts', ['src/ui/src/c.ts']],
    ['src/ui', 'src/*/*.ts', ['src/ui/b.ts']],
    ['src/ui', 'src/**/*.ts', ['src/ui/b.ts', 'src/ui/src/c.ts']],
    ['packages/[id]', 'packages/[[]id]/*.ts', ['packages/[id]/d.ts']],
    ['packages/[id]', '**/packages/**/*.ts', ['packages/[id]/d.ts']],
    ['.', 'src/*.ts', ['src/a.ts']],
  ])('in %s, also reads the Grep glob %s from the workspace', async (searched, pattern, expected) => {
    await write(needles(['src/a.ts', 'src/a.js', 'src/ui/b.ts', 'src/ui/src/c.ts', 'lib/a.ts', 'packages/[id]/d.ts']));

    const { output } = await grep({ pattern: 'needle', path: searched, glob: pattern.replace('<root>', root.replaceAll('\\', '/')) });

    expect(output.split('\n').toSorted()).toEqual(expected.length === 0 ? [NO_MATCH.Grep] : expected.toSorted());
  });

  it('keeps ignore rules and sensitive files when the Grep glob repeats the search path', async () => {
    await write({
      ...needles(['app/src/a.ts', 'app/src/gen/b.ts', 'app/src/.env', 'app/node_modules/dep/c.ts']),
      '.gitignore': 'gen/\nnode_modules/\n',
      '.git/HEAD': '',
    });

    expect((await grep({ pattern: 'needle', path: 'app/src', glob: '**/src/**' })).output.split('\n'))
      .toEqual(['app/src/a.ts', expect.stringContaining('1 matching file is excluded by ignore files')]);
    expect((await grep({ pattern: 'needle', path: 'app', glob: 'app/node_modules/dep/*.ts' })).output).toBe('app/node_modules/dep/c.ts');
    expect((await grep({ pattern: 'needle', path: 'app/node_modules/dep', glob: 'app/node_modules/dep/*.ts' })).output)
      .toBe('app/node_modules/dep/c.ts');
  });

  it('searches an ignored folder that the Grep glob names in one of its readings', async () => {
    await write({
      ...needles(['src/b.ts', 'src/src/a.ts', 'src/c.ts/src/d.ts']),
      '.gitignore': '/src/src/\n',
      'src/src/.gitignore': '*\n',
      '.git/HEAD': '',
    });

    const { output } = await grep({ pattern: 'needle', path: 'src', glob: 'src/**/*.ts' });
    expect(output.split('\n').toSorted()).toEqual(['src/b.ts', 'src/c.ts/src/d.ts', 'src/src/a.ts']);
    expect((await grep({ pattern: 'needle', path: 'src', glob: 'src/**/*.ts', output_mode: 'count_matches' })).output)
      .toBe('Found 3 total occurrences across 3 files.\nsrc/b.ts:1\nsrc/c.ts/src/d.ts:1\nsrc/src/a.ts:1');
    expect((await grep({ pattern: 'needle', path: 'src', glob: 'src/*.ts', output_mode: 'content', '-C': 1 })).output)
      .toBe('src/b.ts:1:needle\n--\nsrc/src/a.ts:1:needle');
  });

  it.skipIf(isWindows)('reads the Grep glob in a long folder below a link', async () => {
    const real = path.join(root, 'real');
    const long = path.join(...Array.from({ length: 3 }, () => 'd'.repeat(100)));
    await write(needles([`real/${long}/deep/a.ts`]));
    await fs.symlink(real, path.join(root, 'link'));
    const workspace = root;
    root = path.join(root, 'link');
    try {
      expect((await grep({ pattern: 'needle', path: long, glob: '*/a.ts' })).output).toBe(`${long}/deep/a.ts`);
    } finally {
      root = workspace;
    }
  });

  it('reads the Grep glob from the repository or the parent of a folder outside the workspace', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'search-rg-outside-')));
    try {
      await fs.mkdir(path.join(outside, 'packages/app/src'), { recursive: true });
      await fs.writeFile(path.join(outside, 'packages/app/src/a.ts'), 'needle\n');
      const found = path.join(outside, 'packages/app/src/a.ts').replaceAll('\\', '/');
      const src = path.join(outside, 'packages/app/src');

      expect((await grep({ pattern: 'needle', path: src, glob: 'src/*.ts' })).output).toBe(found);
      await fs.mkdir(path.join(outside, '.git'));
      expect((await grep({ pattern: 'needle', path: src, glob: 'packages/*/src/*.ts' })).output).toBe(found);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('reads the pattern relative to a search path that is a link', async () => {
    await write(needles(TREE.map((name) => `real/${name}`)));
    await fs.symlink(path.join(root, 'real'), path.join(root, 'link'), 'junction');

    expect((await grep({ pattern: 'needle', path: 'link', glob: 'migrations/main/*.js' })).output)
      .toBe('link/migrations/main/a.js');
    expect((await glob({ pattern: 'migrations/main/*.js', path: 'link' })).output).toBe('migrations/main/a.js');
  });

  it('searches a file named by `path` even when it is ignored', async () => {
    await write({ ...needles(['build.log', 'other.log']), '.gitignore': '*.log\n' });

    expect(await grep({ pattern: 'needle', path: 'build.log', glob: '*.log' })).toEqual({ output: 'build.log', isError: false });
  });

  it('rejects a malformed pattern and a missing path instead of reporting no matches', async () => {
    await write(needles(['a.ts']));

    expect((await grep({ pattern: 'needle', glob: '{a' })).isError).toBe(true);
    expect((await glob({ pattern: '{a' })).isError).toBe(true);
    expect(await grep({ pattern: 'needle', path: 'missing' })).toMatchObject({ isError: true, output: expect.stringContaining('does not exist') });
  });

  it('treats an empty glob or type as not given', async () => {
    await write(needles(['a.ts', 'b.md']));

    const { output, isError } = await grep({ pattern: 'needle', glob: '', type: '' });

    expect(isError).toBe(false);
    expect(output.split('\n').toSorted()).toEqual(['a.ts', 'b.md']);
  });
});

describe('ignored files in Grep and Glob (real ripgrep)', () => {
  const ALLOWED = ['a.ts', 'package.json', '.github/ci.yml', 'out/keep.txt', 'packages/app/index.ts', 'packages/app/build/index.ts'];
  const IGNORED = ['debug.log', 'src/app.gen.ts', 'out/bundle.js', 'node_modules/dep/index.ts', 'packages/app/node_modules/dep/index.ts', 'packages/app/local.ts', 'packages/lib/build/index.ts'];
  const RULES = {
    '.gitignore': 'node_modules/\n*.log\n*.gen.ts\nout/*\n!out/keep.txt\n',
    'packages/app/.gitignore': '/local.ts\n',
    '.ignore': 'packages/lib/build/\n',
  };
  const INTERNALS = ['.git/config', '.hg/store/data', 'packages/app/.svn/entries'];

  beforeEach(async () => {
    await write({ ...needles([...ALLOWED, ...IGNORED, ...INTERNALS]), ...RULES });
  });

  const isRuleFile = (name: string) => /(?:^|\/)\.(?:git)?ignore$/.test(name);
  const allowedOnly = (names: readonly string[]) => names.filter((name) => !isRuleFile(name));

  it.each<[pattern: string, expected: readonly string[]]>([
    ['*', ALLOWED],
    ['**', ALLOWED],
    ['**/*', ALLOWED],
    ['./**/*', ALLOWED],
    ['packages/**', ['packages/app/index.ts', 'packages/app/build/index.ts']],
    ['packages/**/*.ts', ['packages/app/index.ts', 'packages/app/build/index.ts']],
    ['out/*', ['out/keep.txt']],
    ['*.log', []],
    ['*.gen.ts', []],
    ['**/node_modules/**/*.ts', []],
    ['*.{ts,log}', ['a.ts', 'packages/app/index.ts', 'packages/app/build/index.ts']],
    ['.github/**', ['.github/ci.yml']],
    ['.git/**', []],
    ['**/.svn/**', []],
    ['!*.ts', ['package.json', '.github/ci.yml', 'out/keep.txt']],
  ])('keeps ignored files and version control internals out of %s', async (pattern, expected) => {
    const { Glob, Grep } = await filesMatching(pattern);

    expect(allowedOnly(Glob)).toEqual(expected.toSorted());
    expect(Grep).toEqual(expected.toSorted());
  });

  it('says that ignored files match, and lists them with include_ignored but without version control internals', async () => {
    const hidden = await filesMatching('*.log');
    const shown = await filesMatching('*.log', { include_ignored: true });
    const everything = await filesMatching('**/*', { include_ignored: true });

    for (const { output } of Object.values(hidden.found)) {
      expect(output).toContain('1 matching file is excluded by ignore files such as .gitignore; set include_ignored to include it.');
    }
    expect(shown.Glob).toEqual(['debug.log']);
    expect(shown.Grep).toEqual(['debug.log']);
    expect(allowedOnly(everything.Glob)).toEqual([...ALLOWED, ...IGNORED].toSorted());
    expect(everything.Grep).toEqual([...ALLOWED, ...IGNORED].toSorted());
  });

  it('drops ignored files from content and counts', async () => {
    const content = await grep({ pattern: 'needle', glob: 'out/*', output_mode: 'content' });
    const counts = await grep({ pattern: 'needle', glob: 'out/*', output_mode: 'count_matches' });

    expect(content.output.split('\n')[0]).toBe('out/keep.txt:1:needle');
    expect(content.output).not.toContain('bundle.js');
    expect(counts.output).toContain('Found 1 total occurrence across 1 file.\nout/keep.txt:1');
  });

  it('returns exactly the allowed files that the file system matches', async () => {
    await write(needles(['src/main.ts']));
    const segment = fc.constantFrom('packages', 'app', 'out', 'src', 'build', '{node_modules,src}', '*', '**', '*.ts', '*.{ts,js}', '{out,src}', 'index.*');
    const patterns = fc.array(segment, { minLength: 2, maxLength: 4 }).map((parts) => parts.join('/'));
    const visible = [...ALLOWED, 'src/main.ts'].filter((name) => !name.startsWith('.'));
    await fc.assert(
      fc.asyncProperty(patterns, async (pattern) => {
        const existing = new Set(globSync(pattern, { cwd: root }).map((name) => name.replaceAll('\\', '/')));
        const expected = visible.filter((name) => existing.has(name)).toSorted();
        const { Glob, Grep } = await filesMatching(pattern);
        const shown = (names: readonly string[]) => names.filter((name) => !name.split('/').some((part) => part.startsWith('.')));
        expect(shown(Glob), `Glob ${pattern}`).toEqual(expected);
        expect(shown(Grep), `Grep ${pattern}`).toEqual(expected);
      }),
      { seed: 1244, numRuns: 100 },
    );
  }, 60_000);
});

describe('ignored folders that the search names (real ripgrep)', () => {
  beforeEach(async () => {
    await write({
      ...needles(['src/a.ts', 'src/node_modules/x/b.ts', 'node_modules/dep/index.ts', '.venv/lib/v.ts', 'dist/bundle.ts', 'gen/one.ts', 'gen/two.log']),
      '.git/HEAD': 'ref: refs/heads/main\n',
      '.gitignore': 'node_modules/\n/dist/*\n!/dist/.gitkeep\n*.log\n',
      '.venv/.gitignore': '*\n',
      'dist/.gitkeep': '',
    });
  });

  it.each<[folder: string, pattern: string, expected: string]>([
    ['node_modules/dep', '*.ts', 'node_modules/dep/index.ts'],
    ['.venv/lib', '*.ts', '.venv/lib/v.ts'],
    ['.venv', '**/*.ts', '.venv/lib/v.ts'],
    ['dist', '*.ts', 'dist/bundle.ts'],
  ])('finds the files of %s by path and by pattern', async (folder, pattern, expected) => {
    const byPath = [
      await grep({ pattern: 'needle', path: folder, glob: pattern }),
      await grep({ pattern: 'needle', path: folder }),
      await grep({ pattern: 'needle', glob: `${folder}/${pattern}` }),
    ];

    expect(byPath.map(({ output }) => output)).toEqual([expected, expected, expected]);
    expect((await glob({ pattern, path: folder })).output).toBe(expected.slice(folder.length + 1));
    expect((await glob({ pattern: `${folder}/${pattern}` })).output).toBe(expected);
  });

  it('finds the build output of a dependency although the project ignores such folders everywhere', async () => {
    await write({ ...needles(['node_modules/react/index.ts', 'node_modules/react/dist/a.ts', 'node_modules/react/node_modules/b/c.ts']), '.gitignore': 'node_modules/\ndist/\n' });

    const { Glob, Grep } = await filesMatching('node_modules/react/**/*.ts');

    for (const files of [Glob, Grep]) expect(files).toEqual(['node_modules/react/dist/a.ts', 'node_modules/react/index.ts', 'node_modules/react/node_modules/b/c.ts']);
  });

  it('applies the rules of a repository inside an ignored folder', async () => {
    await write({ ...needles(['vendor/tool/src/a.ts', 'vendor/tool/src/b.log']), 'vendor/tool/.git/HEAD': 'ref: refs/heads/main\n', 'vendor/tool/.gitignore': '*.log\n', '.gitignore': 'vendor/\n' });

    const { Glob, Grep } = await filesMatching('vendor/tool/src/*');

    expect([Glob, Grep]).toEqual([['vendor/tool/src/a.ts'], ['vendor/tool/src/a.ts']]);
  });

  it('still leaves out ignored files inside a named folder that has other files', async () => {
    const { Glob, Grep, found } = await filesMatching('gen/*');
    const inSource = await filesMatching('src/**/*.ts');

    expect([Glob, Grep]).toEqual([['gen/one.ts'], ['gen/one.ts']]);
    expect(found.Glob.output).toContain('1 matching file is excluded');
    expect([inSource.Glob, inSource.Grep]).toEqual([['src/a.ts'], ['src/a.ts']]);
  });

  it.each(['*.ts', '**/*.ts', '**/dep/*.ts', '{node_modules,src}/**/*.ts'])('does not enter ignored folders for the broad pattern %s', async (pattern) => {
    const { Glob, Grep } = await filesMatching(pattern);

    for (const files of [Glob, Grep]) expect(files.filter((name) => /node_modules|\.venv|dist/.test(name))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('does not follow a link that a pattern names out of the searched folder', async () => {
    await write(needles(['project/a.ts', 'outside/secret.ts']));
    await fs.symlink(path.join(root, 'outside'), path.join(root, 'project/link'));

    const found = [
      await glob({ pattern: 'link/**', path: 'project' }),
      await glob({ pattern: 'link/*.ts', path: 'project' }),
      await grep({ pattern: 'needle', glob: 'link/**', path: 'project' }),
    ];

    for (const { output } of found) expect(output).not.toContain('secret.ts');
  });

  it('keeps version control internals and sensitive files out of a named folder', async () => {
    await write(needles(['node_modules/dep/.env', 'node_modules/dep/.git/config', '.aws/credentials']));

    for (const pattern of ['.git/**', 'node_modules/dep/.git/*', 'node_modules/dep/.env', '.aws/*']) {
      const { Glob, Grep } = await filesMatching(pattern);
      expect([...Glob, ...Grep].filter((line) => /config$|HEAD$|^(?!No |Filtered ).*(?:\.env|credentials)$/.test(line)), pattern).toEqual([]);
    }
  });
});

describe('random projects (real ripgrep, compared with git and the file system)', () => {
  const folder = fc.constantFrom('src', 'lib', 'a b', 'out', 'node_modules');
  const name = fc.constantFrom('x.ts', 'y.js', 'x.gen.ts', 'z.log', '[id].ts', '-flag.ts', 'ä é.ts', "it's.js", '{x}.ts', '#n.ts', '!n.ts');
  const file = fc.tuple(fc.array(folder, { maxLength: 3 }), name).map(([folders, last]) => [...folders, last].join('/'));
  const rule = fc.constantFrom('*.log', '*.gen.ts', 'out/', '/out', 'out/*', 'node_modules', '!x.gen.ts', '!out/x.ts', 'lib/**/x.ts', 'a b/', '**/lib', '\\#n.ts', '\\!n.ts', '[xy].js', '*');
  const rules = fc.array(rule, { maxLength: 4 }).map((lines) => lines.join('\n'));
  const pattern = fc.constantFrom('**/*', '*', '*.ts', '*.{ts,js}', '**/*.ts', '**/lib/**', '**/out/*', '{src,out,lib}/**/*.ts', '*/*.ts', '**/x.*', '[so]*/**', '?.ts', '**/node_modules/**/*.ts');

  it('finds exactly the files that match the pattern and that git does not ignore', async () => {
    let run = 0;
    const base = root;
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(file, { minLength: 4, maxLength: 14 }), rules, rules, pattern, async (files, topRules, nestedRules, search) => {
        root = path.join(base, String((run += 1)));
        try {
          await write({ ...needles(files), '.gitignore': topRules, 'src/.gitignore': nestedRules });
          const git = (...args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=', ...args], { cwd: root, encoding: 'utf8' });
          git('init', '-q');
          const allowed = new Set(git('ls-files', '-z', '--others', '--exclude-standard').split('\0'));
          const matching = new Set(globSync(search, { cwd: root }).map((found) => found.replaceAll('\\', '/')));
          const anyDepth = !search.includes('/');
          const matches = (found: string) => (anyDepth && !['*', '**'].includes(search) ? new Set(globSync(`**/${search}`, { cwd: root }).map((entry) => entry.replaceAll('\\', '/'))).has(found) : search === '*' || matching.has(found));
          const expected = files.filter((found) => allowed.has(found) && matches(found)).toSorted();
          const { Glob, Grep } = await filesMatching(search);
          const own = (lines: readonly string[]) => lines.filter((line) => !line.endsWith('.gitignore'));
          expect(own(Glob), `Glob ${search}`).toEqual(expected);
          expect(own(Grep), `Grep ${search}`).toEqual(expected);
        } finally {
          root = base;
        }
      }),
      { seed: 6887, numRuns: 60 },
    );
  }, 60_000);

  it('finds the files of a named folder, ignored ones only when the folder is ignored or has no others', async () => {
    let run = 0;
    const base = root;
    const named = fc.tuple(fc.constantFrom('src', 'lib', 'out', 'node_modules', 'src/out', 'a b'), fc.constantFrom('**/*.ts', '*.ts', '**/*.{ts,js}'));
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(file, { minLength: 4, maxLength: 14 }), rules, rules, named, async (files, topRules, nestedRules, [directory, search]) => {
        root = path.join(base, String((run += 1)));
        try {
          await write({ ...needles(files), '.gitignore': topRules, 'src/.gitignore': nestedRules });
          const git = (...args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=', ...args], { cwd: root, encoding: 'utf8' });
          git('init', '-q');
          const allowed = new Set(git('ls-files', '-z', '--others', '--exclude-standard').split('\0'));
          const inside = files.filter((found) => found.startsWith(`${directory}/`));
          const excluded = git('ls-files', '--others', '--ignored', '--exclude-standard', '--directory').split('\n').some((entry) => entry.endsWith('/') && `${directory}/`.startsWith(entry.replaceAll('"', '')));
          const visible = !excluded && inside.some((found) => allowed.has(found));
          const matching = new Set(globSync(`${directory}/${search}`, { cwd: root }).map((found) => found.replaceAll('\\', '/')));
          const expected = inside.filter((found) => matching.has(found) && (allowed.has(found) || !visible)).toSorted();
          const { Glob, Grep } = await filesMatching(`${directory}/${search}`);
          expect(Glob, 'Glob').toEqual(expected);
          expect(Grep, 'Grep').toEqual(expected);
        } finally {
          root = base;
        }
      }),
      { seed: 6887, numRuns: 60 },
    );
  }, 60_000);

  it('pages through results without losing or repeating any', async () => {
    const lines = fc.array(fc.constantFrom('needle', 'other', 'needle needle', '', 'x:1:needle', '--'), { maxLength: 12 });
    let run = 0;
    const base = root;
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(file, { minLength: 1, maxLength: 6 }), fc.array(lines, { minLength: 6, maxLength: 6 }), fc.integer({ min: 1, max: 5 }), fc.constantFrom('content' as const, 'files_with_matches' as const, 'count_matches' as const), async (files, contents, size, mode) => {
        root = path.join(base, String((run += 1)));
        try {
          await write(Object.fromEntries(files.map((name, index) => [name, contents[index]!.join('\n')])));
          const expected = files.flatMap((name, index) => {
            const hits = contents[index]!.flatMap((line, at) => (line.includes('needle') ? [`${name}:${String(at + 1)}:${line}`] : []));
            const total = contents[index]!.join('\n').split('needle').length - 1;
            if (mode === 'content') return hits;
            return total === 0 ? [] : [mode === 'count_matches' ? `${name}:${String(total)}` : name];
          });
          const seen: string[] = [];
          for (let offset = 0; offset < expected.length; offset += size) {
            const { output } = await grep({ pattern: 'needle', output_mode: mode, head_limit: size, offset });
            const page = output.split('\n').filter((line) => expected.includes(line));
            expect(page.length, output).toBe(Math.min(size, expected.length - offset));
            seen.push(...page);
          }
          expect(seen.toSorted()).toEqual(expected.toSorted());
        } finally {
          root = base;
        }
      }),
      { seed: 6887, numRuns: 40 },
    );
  }, 60_000);
});

describe('ignore files outside the search path (real ripgrep)', () => {
  const PROJECT = { 'project/src/a.ts': 'needle\n', 'project/src/a.log': 'needle\n', 'project/.gitignore': '*.log\n' };

  async function searchProject(folder: string) {
    const workspace = stubWorkspaceContext(path.join(root, 'project'));
    const args = { path: path.join(root, 'project', folder), head_limit: 0 };
    const run = { turnId: 0, toolCallId: 'search', signal };
    const [grepResult, globResult] = await Promise.all([
      runNativeTool(new GrepTool(environment(), workspace, noopTelemetryService), { ...run, args: { ...args, pattern: 'needle' } }),
      runNativeTool(new GlobTool(environment(), workspace, noopTelemetryService), { ...run, args: { ...args, pattern: 'a.*' } }),
    ]);
    return { grep: textOf(grepResult), glob: textOf(globResult).split('\n')[0] };
  }

  it.each([
    ['a repository', '', { grep: 'src/a.ts', glob: 'src/a.ts' }],
    ['a folder of a repository', 'src', { grep: 'src/a.ts', glob: 'a.ts' }],
  ])('finds the files of %s below a home directory that ignores everything', async (_, folder, expected) => {
    await write({ ...PROJECT, '.gitignore': '*\n', 'project/.git/HEAD': 'ref: refs/heads/main\n' });

    expect(await searchProject(folder)).toEqual(expected);
  });

  it('finds the files of a plain folder below a home directory that ignores everything', async () => {
    await write({ ...PROJECT, '.gitignore': '*\n' });

    const { grep: output } = await searchProject('');

    expect(output.split('\n')).toContain('src/a.ts');
  });

  it.each([
    ['', { grep: 'src/a.ts', glob: 'src/a.ts' }],
    ['src', { grep: 'src/a.ts', glob: 'a.ts' }],
  ])('applies the .gitignore of a workspace that is not a repository when searching "%s"', async (folder, expected) => {
    await write(PROJECT);

    expect(await searchProject(folder)).toEqual(expected);
  });
});

describe('Grep content (real ripgrep)', () => {
  it('ignores the ripgrep configuration of the user', async () => {
    await write({ ...needles(['a.ts']), rgrc: '--fixed-strings\n--glob=!*.ts\n' });
    vi.stubEnv('RIPGREP_CONFIG_PATH', path.join(root, 'rgrc'));

    expect((await grep({ pattern: 'nee.le' })).output).toBe('a.ts');
    expect((await glob({ pattern: '*.ts' })).output).toBe('a.ts');
  });

  it.each([
    ['needle$', 'a.txt:1:one needle'],
    ['^two$', 'a.txt:2:two'],
  ])('matches %s at the end of a line that ends with CRLF', async (pattern, expected) => {
    await write({ 'a.txt': 'one needle\r\ntwo\r\n' });

    expect((await grep({ pattern, output_mode: 'content' })).output).toBe(expected);
  });

  it.each([String.raw`\r$`, String.raw`\r`, String.raw`\x0D$`, String.raw`\x{d}$`, '\r'])('finds the files with CRLF line endings by searching for %j', async (pattern) => {
    await write({ 'crlf.txt': 'one\r\ntwo\r\n', 'lf.txt': 'one\ntwo\n' });

    expect(await grep({ pattern })).toEqual({ output: 'crlf.txt', isError: false });
  });

  it('keeps the results of other files when one becomes binary in the middle', async () => {
    const binary = Buffer.concat([Buffer.from(`needle\n${'x'.repeat(99)}\n`.repeat(1000)), Buffer.from('\0needle\n')]);
    await write({ 'm.dat': binary, ...needles(['a.txt', 'z.txt']) });

    const { output } = await grep({ pattern: 'needle', output_mode: 'content', head_limit: 0 });

    const lines = output.split('\n');
    expect(lines[0]).toBe('a.txt:1:needle');
    expect(lines.at(-1)).toBe('z.txt:1:needle');
    expect(lines.filter((line) => line.includes('binary file'))).toHaveLength(1);
    expect(lines.every((line) => /^(?:[amz]\.\w+):/.test(line))).toBe(true);
  });

  it('reads UTF-16 files and keeps lines that are not valid UTF-8', async () => {
    await write({
      'utf16.txt': Buffer.from('\uFEFFneedle 你好\n', 'utf16le'),
      'latin1.txt': Buffer.from('needle caf\u00E9\n', 'latin1'),
    });

    const { output } = await grep({ pattern: 'needle', output_mode: 'content' });

    expect(output.split('\n')).toEqual(['latin1.txt:1:needle caf\uFFFD', 'utf16.txt:1:needle 你好']);
  });

  it.each(['--files', '-e', '--pre=touch'])('searches for the text %s instead of passing an option', async (pattern) => {
    await write({ 'a.txt': `use ${pattern} here\n`, 'b.txt': 'other\n' });

    expect((await grep({ pattern })).output).toBe('a.txt');
  });
});

describe('unreadable paths in Grep and Glob (real ripgrep)', () => {
  const locked = ['locked-0', 'locked-1', 'locked-2', 'locked-3', 'locked-4', 'locked-5', 'locked-6'];

  beforeEach(async () => {
    await write(needles(['a.ts', 'src/b.ts', ...locked.map((name) => `${name}/c.ts`)]));
    for (const name of locked) await denyAccess(path.join(root, name));
  });

  afterEach(async () => {
    for (const name of locked) await allowAccess(path.join(root, name));
  });

  it.skipIf(canReadEverything).each<[mode: GrepInput['output_mode'], expected: readonly string[]]>([
    ['files_with_matches', ['a.ts', 'src/b.ts']],
    ['content', ['a.ts:1:needle', 'src/b.ts:1:needle']],
    ['count_matches', ['a.ts:1', 'src/b.ts:1']],
  ])('keeps Grep %s results and names a few of the skipped paths', async (output_mode, expected) => {
    const { output, isError } = await grep({ pattern: 'needle', output_mode });

    expect(isError).toBe(false);
    expect(output.split('\n')).toEqual(expect.arrayContaining([...expected]));
    expect(output).toContain('Some paths could not be read and were not searched:');
    expect(output.match(isWindows ? /os error 5\b/g : /Permission denied/g)).toHaveLength(5);
    expect(output).toContain('(+2 more)');
  });

  it.skipIf(canReadEverything)('keeps Glob results, and says that the search is incomplete when nothing matched', async () => {
    const found = await glob({ pattern: 'src/*.ts' });
    const missing = await glob({ pattern: '*.py' });

    expect(found).toMatchObject({ isError: false, output: expect.stringContaining('src/b.ts') });
    expect(missing).toMatchObject({ isError: false, output: expect.stringContaining('No matches collected; search incomplete.') });
    expect(missing.output).toContain('(+2 more)');
  });

  it.skipIf(canReadEverything)('still separates ignored files when part of the tree is unreadable', async () => {
    await write({ '.gitignore': '*.gen.ts\n', ...needles(['x.gen.ts']) });

    const { output } = await grep({ pattern: 'needle', glob: '*.ts' });

    expect(output.split('\n')).toEqual(expect.arrayContaining(['a.ts', 'src/b.ts']));
    expect(output).not.toContain('x.gen.ts');
  });
});

describe.runIf(isWindows)('Windows paths (real ripgrep)', () => {
  const FILES = ['src/a.ts', 'src/deep/b.ts', 'src/[id]/c.ts', 'node_modules/dep/dist/d.ts', 'Top.ts'];

  beforeEach(async () => {
    await write({ ...needles(FILES), '.git/HEAD': 'ref: refs/heads/main\n', '.gitignore': 'node_modules/\r\ndist/\r\n' });
  });

  const shellForm = (target: string) => `/${target[0]!.toLowerCase()}${target.slice(2).replaceAll('\\', '/')}`;
  const otherDriveCase = (target: string) => (target[0] === target[0]!.toLowerCase() ? target[0]!.toUpperCase() : target[0]!.toLowerCase()) + target.slice(1);

  it.each<[pattern: string, expected: readonly string[]]>([
    ['src\\*.ts', ['src/a.ts']],
    ['src\\**\\*.ts', ['src/[id]/c.ts', 'src/a.ts', 'src/deep/b.ts']],
    ['.\\src\\*.ts', ['src/a.ts']],
    ['**\\deep\\*.ts', ['src/deep/b.ts']],
    ['!src\\**', ['.gitignore', 'Top.ts']],
    ['src/\\[id\\]/*.ts', ['src/[id]/c.ts']],
    ['node_modules\\dep\\**', ['node_modules/dep/dist/d.ts']],
    ['<root>\\src\\*.ts', ['src/a.ts']],
    ['<root>\\node_modules\\dep\\**\\*.ts', ['node_modules/dep/dist/d.ts']],
  ])('finds the files of %s', async (pattern, expected) => {
    const { Glob, Grep } = await filesMatching(pattern.replace('<root>', root));

    expect(Glob).toEqual(expected);
    expect(Grep).toEqual(expected.filter((name) => name !== '.gitignore'));
  });

  it.each<[name: string, form: (target: string) => string]>([
    ['backslashes', (target) => target],
    ['slashes', (target) => target.replaceAll('\\', '/')],
    ['the other case of the drive letter', otherDriveCase],
    ['a trailing backslash', (target) => `${target}\\`],
    ['the form of Git Bash', shellForm],
    ['upper case', (target) => target.toUpperCase()],
  ])('searches a folder and a file given with %s', async (_name, form) => {
    const folder = form(path.join(root, 'src'));

    expect((await glob({ pattern: '*.ts', path: folder })).output.split('\n').toSorted()).toEqual(['[id]/c.ts', 'a.ts', 'deep/b.ts']);
    expect((await grep({ pattern: 'needle', path: folder, glob: 'deep/*.ts' })).output.toLowerCase()).toBe('src/deep/b.ts');
    expect((await grep({ pattern: 'needle', path: form(path.join(root, 'src', '[id]')), output_mode: 'content' })).output.toLowerCase()).toBe('src/[id]/c.ts:1:needle');
    expect((await glob({ pattern: '**/*.ts', path: form(path.join(root, 'node_modules', 'dep')) })).output).toBe('dist/d.ts');
  });

  it('does not leave the searched folder through a junction that a pattern names', async () => {
    await write(needles(['project/a.ts', 'outside/secret.ts']));
    await fs.symlink(path.join(root, 'outside'), path.join(root, 'project', 'link'), 'junction');

    for (const pattern of ['**/*.ts', 'link/**', 'link\\*.ts']) {
      const { Glob, Grep } = await filesMatching(pattern, { path: 'project' });
      expect([...Glob, ...Grep].filter((line) => line.includes('secret')), pattern).toEqual([]);
    }
    expect((await glob({ pattern: '*.ts', path: 'project/link' })).output).toBe('secret.ts');
    expect((await grep({ pattern: 'needle', path: 'project/link', glob: '*.ts' })).output).toBe('project/link/secret.ts');
  });

  it('keeps the other results when a folder denies access', async () => {
    const denied = path.join(root, 'src', 'deep');
    await denyAccess(denied);
    try {
      expect(() => globSync('*', { cwd: denied }).length + execFileSync('cmd', ['/c', 'type', path.join(denied, 'b.ts')], { stdio: 'pipe' }).length).toThrow();

      const found = await grep({ pattern: 'needle', glob: '*.ts' });
      const listed = await glob({ pattern: 'src/*.ts' });

      expect(found.isError, found.output).toBe(false);
      expect(found.output).toContain('src/a.ts');
      expect(found.output).toMatch(/deep.*os error 5/);
      expect(listed.output).toContain('a.ts');
    } finally {
      await allowAccess(denied);
    }
  });

  it('keeps the other results when a program holds a file open', async () => {
    const locked = path.join(root, 'src', 'deep', 'b.ts');
    const holder = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${locked}','Open','ReadWrite','None'); 'locked'; [Console]::In.ReadLine() | Out-Null; $f.Close()`]);
    try {
      await new Promise((resolve, reject) => {
        holder.stdout.once('data', resolve);
        holder.once('exit', () => reject(new Error('could not lock the file')));
      });

      const found = await grep({ pattern: 'needle', glob: '*.ts' });

      expect(found.isError, found.output).toBe(false);
      expect(found.output).toContain('src/a.ts');
      expect(found.output).toMatch(/b\.ts.*os error 32/);
    } finally {
      holder.removeAllListeners('exit');
      const closed = new Promise((resolve) => holder.once('exit', resolve));
      holder.stdin.end('\n');
      await closed;
    }
  });

  it('finds files below a path longer than 260 characters', async () => {
    const long = `long/${Array.from({ length: 6 }, (_, index) => `${String(index)}${'x'.repeat(50)}`).join('/')}`;
    await write(needles([`${long}/a.ts`, `${long}/dist/b.ts`]));

    expect((await grep({ pattern: 'needle', path: long, glob: '*.ts' })).output).toContain(`${long}/a.ts`);
    expect((await glob({ pattern: '*.ts', path: long })).output).toContain('a.ts');
    expect((await glob({ pattern: `${long}/*.ts` })).output).toContain(`${long}/a.ts`);
    expect((await glob({ pattern: '*.ts', path: `${long}/dist` })).output).toBe('b.ts');
  });

  it('reads ignore rules, matches and context in files with CRLF line endings', async () => {
    await write({ 'crlf/one.ts': 'before\r\nneedle\r\nafter\r\n', 'crlf/skip.log': 'needle\r\n', 'crlf/.gitignore': '*.log\r\n' });

    const { output } = await grep({ pattern: '^needle$', path: 'crlf', output_mode: 'content', '-C': 1 });
    const { Glob } = await filesMatching('crlf/*');

    expect(output).toBe('crlf/one.ts-1-before\ncrlf/one.ts:2:needle\ncrlf/one.ts-3-after');
    expect(Glob).toEqual(['crlf/.gitignore', 'crlf/one.ts']);
  });
});
