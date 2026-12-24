import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createGitRepository, removeDirectory } from '@moonshot-ai/testkit/fixtures';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import type { IProjectGitService } from '#/project/projectGit/projectGit';
import { ProjectFsService } from '#/project/projectFs/fsService';

const FILES = [
  '.env',
  '.env.example',
  '.github/workflows/ci.txt',
  'app/build/out.txt',
  'app/cache',
  'app/logs/today.log',
  'app/src/lib/util.txt',
  'app/src/main.txt',
  'build/out.txt',
  'cache/tmp.txt',
  'docs/guide.txt',
  'docs/img/build/logo.txt',
  'docs/img/logo.png',
  'docs/readme.md',
  'lib/index.txt',
  'logs/old/today.log',
  'main.txt',
  'node_modules/pkg/index.txt',
  'readme.md',
  'src/build',
  'src/lib/util.txt',
  'src/main.txt',
  'today.log',
];

const COMMON_RULES = {
  'plain folders and files': 'node_modules/\nbuild/\n*.log\n.env*\n!.env.example\n',
  'only one folder let back in': '/*\n!/docs/\n',
  'one folder and one file type let back in': '/*\n!/*.md\n!/docs/\n',
  'every folder and one file type let back in': '*\n!*/\n!*.txt\n',
  'a folder let back in one level at a time': '/*\n!/app/\n/app/*\n!/app/src/\n',
  'one file let back in from a folder': 'docs/*\n!docs/readme.md\n',
  'everything under a folder except a subfolder': 'docs/**\n!docs/img/\n!docs/img/**\n',
  'a nested folder let back in': 'lib/\n!src/lib/\n',
  'a file inside an ignored folder, which stays hidden': 'build/\n!build/out.txt\n',
  'root folders only': '/*/\n!/src/\n',
  'hidden files except some': '.*\n!.github/\n!.gitignore\n',
  'character classes and single wildcards': '[bl]*/\nd?cs/img/\n',
  'any depth': '**/build/**\n**/logs/\n',
  'a folder rule next to a file of the same name': 'cache/\nbuild/\n',
  'comments, blank lines and carriage returns': '# build output\r\n\r\nbuild/\r\n!docs/img/build/\r\n',
  'the last rule wins': '*.txt\n!main.txt\nsrc/main.txt\n',
};

const segment = fc.constantFrom('app', 'build', 'cache', 'docs', 'img', 'lib', 'logs', 'src', '.env', '.*', '*', '*.txt', '*.log', 'b*', 'd?cs', '[bl]*', 'main.txt');
const rule = fc
  .tuple(
    fc.constantFrom('', '', '!'),
    fc.constantFrom('', '', '/', '**/'),
    fc.array(segment, { minLength: 1, maxLength: 3 }),
    fc.constantFrom('', '', '/', '/*', '/**'),
  )
  .map(([negation, anchor, segments, ending]) => `${negation}${anchor}${segments.join('/')}${ending}`);
const generatedRules = fc.array(rule, { minLength: 1, maxLength: 6 }).map((rules) => `${rules.join('\n')}\n`);

describe('files shown in a project that has a .gitignore', () => {
  let root: string;
  const entries = [...new Set(['.gitignore', ...FILES].flatMap((file) => file.split('/').map((_, index, parts) => parts.slice(0, index + 1).join('/'))))];

  beforeAll(async () => {
    root = await createGitRepository(await mkdtemp(join(tmpdir(), 'gitignore-parity-')));
    for (const file of FILES) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), '');
    }
  });

  afterAll(() => removeDirectory(root));

  function visibleToGit(): string[] {
    const { status, stdout, stderr } = spawnSync('git', ['-c', 'core.excludesFile=', 'check-ignore', '-z', '--stdin'], {
      cwd: root,
      input: entries.map((entry) => `${entry}\0`).join(''),
      encoding: 'utf8',
    });
    if (status !== 0 && status !== 1) throw new Error(`git check-ignore failed: ${stderr}`);
    const ignored = new Set(stdout.split('\0'));
    return entries.filter((entry) => !ignored.has(entry)).toSorted();
  }

  function openProject(): ProjectFsService {
    const environment = new FakeEnvironment({ environmentId: 'local', generation: 'test' }, { capabilities: ['process'], pathClass: process.platform === 'win32' ? 'win32' : 'posix' });
    const acquired = { environment, track: <T>(resource: T) => resource, dispose: () => {} };
    const service = new ProjectFsService(
      { workspaceId: 'w', cwd: root },
      { primary: root, additionalDirs: [] },
      new HostFileSystem(),
      { _serviceBrand: undefined, inspect: () => environment, acquire: () => acquired, acquireWhenReady: async () => acquired },
      noopTelemetryService,
      {} as IProjectGitService,
    );
    Object.defineProperty(service, 'fdResolution', { value: null });
    return service;
  }

  async function expectSameAsGit(gitignore: string): Promise<void> {
    await writeFile(join(root, '.gitignore'), gitignore);
    const project = openProject();
    const expected = visibleToGit();

    const listed = await project.list({
      path: '.',
      depth: 10,
      limit: 1000,
      show_hidden: true,
      follow_gitignore: true,
      sort: 'name_asc',
      include_git_status: false,
    });
    const shown = [...listed.items, ...Object.values(listed.children_by_path ?? {}).flat()].map((item) => item.path);
    expect([...new Set(shown)].toSorted(), 'file tree').toEqual(expected);

    const suggested = await project.search({ query: '', limit: 100, follow_gitignore: true });
    expect(suggested.items.map((item) => item.path.replace(/\/$/, '')).toSorted(), 'suggestions before typing').toEqual(
      expected.filter((entry) => !entry.includes('/') && !entry.startsWith('.')),
    );

    const found = await project.search({ query: '.txt', limit: 100, follow_gitignore: true });
    expect(found.items.map((item) => item.path).toSorted(), 'search by name').toEqual(
      expected.filter((entry) => entry.endsWith('.txt')),
    );
  }

  it.each(Object.entries(COMMON_RULES))('are the ones git does not ignore: %s', async (_, gitignore) => {
    await expectSameAsGit(gitignore);
  });

  it('are the ones git does not ignore for generated rules', async () => {
    await fc.assert(fc.asyncProperty(generatedRules, expectSameAsGit), { seed: 6334, numRuns: 100 });
  }, 60_000);
});
