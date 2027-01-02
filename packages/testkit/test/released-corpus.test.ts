import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { expect, it, onTestFinished } from 'vitest';

import {
  corpusDirectory,
  corpusProblems,
  createTestHome,
  installCorpus,
  installedCorpusText,
  latestRichCorpus,
  recipeOf,
  releasedCorpora,
  releasedCorpus,
  snapshotDirectory,
  type CorpusRecipe,
  type ReleasedCorpus,
} from '#/fixtures/index';

it('discovers unchanged released corpora through the fixtures entry point and selects a version', async () => {
  const corpora = await releasedCorpora();
  expect(corpora.length).toBeGreaterThan(0);
  for (const corpus of corpora) {
    expect(corpus.dir).toBe(corpusDirectory(corpus.version));
    expect(await corpusProblems(corpus), corpus.manifest.writer).toEqual([]);
    expect(await releasedCorpus(corpus.version)).toEqual(corpus);
  }
  const missing = '0.0.0';
  await expect(releasedCorpus(missing)).rejects.toThrow(`No released corpus for version ${missing}. Available versions: ${corpora.map((corpus) => corpus.version).join(', ')}`);
  expect(recipeOf(await latestRichCorpus())).toBe('rich');
});

it('installs released product data with relocated paths and keeps expected snapshots out of the home', async () => {
  const corpus = await latestRichCorpus();
  const home = await createTestHome('released-corpus');
  onTestFinished(() => home.remove());
  await installCorpus(corpus, home);
  const projects = JSON.parse(await readFile(join(home.dataDir, 'projects.json'), 'utf8')) as { projects: Record<string, { root: string }> };
  expect(Object.values(projects.projects).map((project) => project.root)).toEqual([home.workspace]);
  const installed = Object.keys(await snapshotDirectory(home.dataDir));
  expect(installed).toContain('projects.json');
  expect(installed.some((file) => file.endsWith('/agents/main/wire.jsonl'))).toBe(true);
  expect(installed.some((file) => file.startsWith('expected/'))).toBe(false);
  const expected = await installedCorpusText(corpus, 'expected/last-sent.json', home);
  expect(JSON.parse(expected)).toBeInstanceOf(Array);
  expect(expected).not.toMatch(/\{\{(?:DATA_DIR|WORKSPACE|HOME)\}\}/);
  expect(expected).toContain(JSON.stringify(home.dataDir).slice(1, -1));
});

it('writes a Windows path into recorded tool arguments so that they stay valid JSON', async () => {
  const corpus = await releasedCorpus('2.10.2');
  const home = await createTestHome('released-corpus-windows');
  onTestFinished(() => home.remove());
  const dataDir = String.raw`D:\a\_temp\kimi-code-home`;
  const requests = JSON.parse(await installedCorpusText(corpus, 'expected/last-sent.json', { ...home, dataDir })) as { calls?: { arguments: string }[] }[];
  const paths = requests.flatMap((message) => message.calls ?? []).map((sent) => (JSON.parse(sent.arguments) as { path?: string }).path ?? '');
  expect(paths.filter((path) => path.startsWith(dataDir))).toHaveLength(1);
});

it('names the installed project after its folder, as the product did when it wrote the session', async () => {
  for (const corpus of await releasedCorpora()) {
    const home = await createTestHome('released-corpus-name');
    onTestFinished(() => home.remove());
    await installCorpus(corpus, home);
    const list = Object.keys(corpus.manifest.files).find((file) => file === 'projects.json' || file === 'workspaces.json');
    if (list === undefined) throw new Error(`Released corpus ${corpus.version} has no project list`);
    const written = JSON.parse(await readFile(join(home.dataDir, list), 'utf8')) as Record<'projects' | 'workspaces', Record<string, { root: string; name: string }> | undefined>;
    const projects = Object.values(written.projects ?? written.workspaces ?? {}).map(({ root, name }) => ({ root, name }));
    expect(projects, corpus.version).toEqual([{ root: home.workspace, name: basename(home.workspace) }]);
  }
});

function corpusOf(version: string, recipe?: CorpusRecipe): ReleasedCorpus {
  return {
    version,
    dir: corpusDirectory(version),
    manifest: { writer: `@moonshot-ai/kimi-code@${version}`, integrity: 'sha512-AA==', sessionId: 'session_00000000', ...(recipe === undefined ? {} : { recipe }), files: {} },
  };
}

it.each([
  { versions: ['2.9.0', '2.10.0', '2.10.1'], latest: '2.10.1' },
  { versions: ['2.99.0', '3.0.0'], latest: '3.0.0' },
  { versions: ['2.9.9', '2.9.10'], latest: '2.9.10' },
])('selects rich version $latest by numeric segments and excludes newer greeting corpora', async ({ versions, latest }) => {
  const corpora = [...versions.map((version) => corpusOf(version, 'rich')), corpusOf('99.0.0')];
  expect((await latestRichCorpus(corpora)).version).toBe(latest);
});

it('reports when no rich released corpus exists', async () => {
  await expect(latestRichCorpus([corpusOf('2.6.3')])).rejects.toThrow('No rich released corpus is available');
});
