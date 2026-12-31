import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { bash, call, edit, glob, grep, read, say, write, type Step } from '@moonshot-ai/testkit/model';
import { rgPath } from '@vscode/ripgrep';
import { delimiter, dirname, join, normalize } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';

import {
  hostEnvironmentServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  useTestkitModel,
} from '../../../../harness';

type Rule = Parameters<typeof permissionRulesServices>[0][number];

const model = useTestkitModel();
const REASON = 'Keys stay private.';
const SECRET = 'MARK-secret';
const PUBLIC = 'MARK-public';
const PROTECTED = ['secrets/plain.txt', 'secrets/.token', 'secrets/.hidden/deep.txt'];
const NAMES = /plain\.txt|\.token|deep\.txt/;

let parent: string;
let root: string;

beforeEach(async () => {
  vi.stubEnv('PATH', `${dirname(rgPath)}${delimiter}${process.env['PATH']}`);
  parent = normalize(await realpath(await mkdtemp(join(tmpdir(), 'protected-files-'))));
  root = join(parent, 'project');
  for (const [file, text] of [...PROTECTED.map((path) => [path, SECRET] as const), ['src/open.ts', PUBLIC] as const, ['docs/guide.md', PUBLIC] as const, ['.github/ci.yml', PUBLIC] as const]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), `${text}\n`);
  }
  await symlink(join(root, 'secrets'), join(root, 'shortcut'), 'junction');
  await symlink(root, join(parent, 'alias'), 'junction');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(parent, { recursive: true, force: true });
});

const rule = (decision: Rule['decision'], pattern: string): Rule => ({ decision, pattern, scope: 'user', reason: REASON });
const deny = (...patterns: string[]) => patterns.map((pattern) => rule('deny', pattern));

async function attemptAll(steps: readonly Step[], rules: readonly Rule[], { cwd = root, home = '/nonexistent', mode = 'yolo' as 'yolo' | 'manual', disallowedTools = [] as string[], seesImages = false } = {}) {
  const session = await openTestAgent(
    permissionModeServices(mode),
    permissionRulesServices([...rules]),
    hostEnvironmentServices(home),
    { model: model(), cwd },
  );
  try {
    session.get(IAgentLoopService).update({ disallowedTools });
    if (seesImages) session.configure({ modelCapabilities: { image_in: true, video_in: false, tool_use: true, thinking: false, maxContextSize: 1_000_000 } });
    model().script(...steps, say('Done.'));
    const approval = session.takeApprovalRequest();
    const ended = session.untilTurnEnd();
    await session.rpc.prompt({ input: [{ type: 'text', text: 'Go.' }] });
    const request = await Promise.race([approval, ended.then(() => undefined)]);
    request?.respond({ decision: 'rejected' });
    await ended;
    const results = model().requests('main').at(-1)!.texts('tool').slice(-steps.length);
    return { results: results.map((text) => text.replace(/^Wall time: .*\n/, '')), asked: request !== undefined };
  } finally {
    await session.dispose();
  }
}

async function attempt(step: Step, rules: readonly Rule[], options?: Parameters<typeof attemptAll>[2]) {
  const { results, asked } = await attemptAll([step], rules, options);
  return { result: results[0]!, asked };
}

describe('a folder that Read rules protect', () => {
  const rules = deny('Read(secrets/**)');

  it.each(PROTECTED)('refuses to read %s', async (path) => {
    const { result } = await attempt(read(path), rules);
    expect(result).toContain(REASON);
    expect(result).not.toContain(SECRET);
  });

  it('leaves other files readable', async () => {
    expect((await attempt(read('src/open.ts'), rules)).result).toContain(PUBLIC);
  });

  it.each([
    ['the whole project', {}],
    ['the folder itself', { path: 'secrets' }],
    ['one of its files', { path: 'secrets/plain.txt' }],
    ['a hidden file', { path: 'secrets/.token' }],
    ['a glob', { glob: 'secrets/**' }],
    ['ignored files too', { include_ignored: true }],
    ['a link to the folder', { path: 'shortcut' }],
  ])('keeps its text and file names out of a search of %s', async (_name, where) => {
    const modes = ['content', 'files_with_matches', 'count_matches'] as const;
    const { results } = await attemptAll(modes.map((output_mode) => grep({ pattern: 'MARK', output_mode, ...where })), rules);
    expect(results).toHaveLength(modes.length);
    for (const result of results) {
      expect(result).not.toContain(SECRET);
      expect(result).not.toMatch(NAMES);
      expect(result).toContain('never included in the results');
    }
  });

  it('still finds matches elsewhere', async () => {
    const { result } = await attempt(grep({ pattern: 'MARK', output_mode: 'content' }), rules);
    expect(result).toContain(`src/open.ts:1:${PUBLIC}`);
    expect(result).toContain(`.github/ci.yml:1:${PUBLIC}`);
  });

  it.each([
    ['NFC', 'NFD'],
    ['NFD', 'NFC'],
  ] as const)('covers a folder that the rule writes in %s and the disk in %s', async (inRule, onDisk) => {
    const folder = 'cl\u00E9s';
    await mkdir(join(root, folder.normalize(onDisk)));
    await writeFile(join(root, folder.normalize(onDisk), 'key.txt'), `${SECRET}\n`);
    const { results } = await attemptAll([
      read(`${folder.normalize(onDisk)}/key.txt`), grep({ pattern: 'MARK', output_mode: 'content' }), glob('**'),
    ], [...rules, ...deny(`Read(${folder.normalize(inRule)}/**)`)]);
    for (const result of results) expect(result).not.toMatch(/MARK-secret|key\.txt/);
    expect(results[1]).toContain(PUBLIC);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps names that cannot be read out of warnings', async () => {
    const locked = ['secrets/plain.txt', 'secrets/.hidden', 'src/locked'];
    await mkdir(join(root, 'src/locked'));
    await Promise.all(locked.map((path) => chmod(join(root, path), 0)));
    const { results: [found, listed, inside] } = await attemptAll([
      grep({ pattern: 'MARK', output_mode: 'content' }), glob('**'), grep({ pattern: 'MARK', path: 'secrets' }),
    ], rules);
    await Promise.all(locked.map((path) => chmod(join(root, path), 0o755)));
    for (const result of [found, listed]) {
      expect(result).toContain('src/locked');
      expect(result).not.toMatch(/plain\.txt|\.hidden/);
    }
    expect(inside).toBe('No non-sensitive matches found\nFiles covered by a Read deny rule are never included in the results.');
  });

  it.skipIf(process.platform === 'win32')('covers names that contain a line break', async () => {
    await writeFile(join(root, 'secrets/first\nsecond.txt'), `${SECRET}\n`);
    await writeFile(join(root, 'src/first\nthird.ts'), `${PUBLIC}\n`);
    const { results } = await attemptAll([
      ...(['content', 'count_matches', 'files_with_matches'] as const).map((output_mode) => grep({ pattern: 'MARK', output_mode })), glob('**'), read('secrets/first\nsecond.txt'),
    ], rules);
    expect(results.pop()).toContain(REASON);
    for (const result of results) {
      expect(result).not.toMatch(/MARK-secret|second/);
      expect(result).toContain('third.ts');
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps an unreadable name with a line break out of warnings', async () => {
    const path = join(root, 'secrets/first\nsecond.txt');
    await writeFile(path, SECRET);
    await chmod(path, 0);
    const { result } = await attempt(grep({ pattern: 'MARK' }), rules);
    expect(result).not.toMatch(/first|second/);
    expect(result).toContain('src/open.ts');
  });

  it('does not tell whether a protected file exists', async () => {
    const paths = ['secrets/plain.txt', 'secrets/absent.txt', 'secrets/.hidden'];
    const { results } = await attemptAll([...paths.map((path) => grep({ pattern: 'zzz', path })), ...paths.map((path) => glob({ pattern: '*', path }))], rules);
    expect(new Set(results.slice(0, 3)).size).toBe(1);
    expect(new Set(results.slice(3)).size).toBe(1);
  });

  it('does not let protected matches fill up the output', async () => {
    const line = `FILL${'a'.repeat(995)}\n`;
    await writeFile(join(root, 'secrets/large.txt'), line.repeat(11_000));
    const { result } = await attempt(grep({ pattern: 'FILL|MARK', output_mode: 'content' }), rules);
    expect(result).toContain(`src/open.ts:1:${PUBLIC}`);
    expect(result).not.toContain('truncated');
  });

  it.each([
    ['a plain file', 'secrets/plain.txt', ''],
    ['an ignored file', 'secrets/plain.txt', 'secrets/\n'],
    ['a file that is always hidden', 'secrets/.env', ''],
  ])('answers the same whether or not %s holds the searched text', async (_name, file, ignored) => {
    await writeFile(join(root, file), 'password=hunter2\n');
    await writeFile(join(root, '.gitignore'), ignored);
    const { results: [right, wrong] } = await attemptAll([grep('password=hunter2'), grep('password=wrong')], rules);
    expect(right).toBeTruthy();
    expect(right).toBe(wrong);
  });

  it.each([{ pattern: '**' }, { pattern: 'secrets/**' }, { pattern: '[s]ecrets/**' }, { pattern: '**', path: 'secrets' }, { pattern: '**', path: 'shortcut' }])(
    'keeps its file names out of the file search %j',
    async (args) => {
      const { result } = await attempt(glob(args), rules);
      expect(result).not.toMatch(NAMES);
      expect(result).toContain('never included in the results');
    },
  );
});

describe('a folder that Glob rules protect', () => {
  const rules = deny('Glob(secrets/**)');

  it.each([{ pattern: '**' }, { pattern: '[s]ecrets/**' }, { pattern: '**', path: 'secrets' }, { pattern: '**', path: 'shortcut' }])(
    'keeps its file names out of the file search %j',
    async (args) => { expect((await attempt(glob(args), rules)).result).not.toMatch(NAMES); },
  );

  it('does not tell how many file names a search left out', async () => {
    const { results: [present, absent] } = await attemptAll([glob('[s]ecrets/plain*'), glob('[s]ecrets/absent*')], rules);
    expect(present).toBeTruthy();
    expect(present).toBe(absent);
  });

  it('still lists other files, and can still be read', async () => {
    const { results: [listed, text] } = await attemptAll([glob('**'), read('secrets/plain.txt')], rules);
    expect(listed).toContain('src/open.ts');
    expect(text).toContain(SECRET);
  });
});

describe('a path that goes through a link', () => {
  const rules = deny('Read(secrets/**)', 'Write(secrets/**)', 'Edit(secrets/**)');

  it.each([
    ['read', read('shortcut/plain.txt')],
    ['write', write({ path: 'shortcut/new.txt', content: 'new' })],
    ['edit', edit({ path: 'shortcut/plain.txt', old_string: SECRET, new_string: 'new' })],
  ])('cannot %s a protected file', async (_name, step) => {
    const { result } = await attempt(step, rules);
    expect(result).toContain(REASON);
    expect(await readFile(join(root, 'secrets/plain.txt'), 'utf8')).toBe(`${SECRET}\n`);
    await expect(readFile(join(root, 'secrets/new.txt'))).rejects.toThrow();
  });

  it.skipIf(process.platform === 'win32')('cannot create a protected file through a link whose target is missing', async () => {
    await symlink('secrets/new.txt', join(root, 'dangling'));
    const { result } = await attempt(write({ path: 'dangling', content: 'new' }), rules);
    expect(result).toContain('was denied by permission rule. Reason: It is unclear which file this path leads to');
    expect(result).not.toContain(REASON);
    await expect(readFile(join(root, 'secrets/new.txt'))).rejects.toThrow();
  });

  it.skipIf(process.platform === 'win32')('cannot read or search a protected file through a link to it', async () => {
    await symlink('secrets/plain.txt', join(root, 'note.txt'));
    const { results: [text, found] } = await attemptAll([read('note.txt'), grep({ pattern: 'MARK', path: 'note.txt', output_mode: 'content' })], rules);
    expect(text).toContain(REASON);
    expect(found).not.toContain(SECRET);
  });

  it('cannot open a protected picture', async () => {
    await writeFile(join(root, 'secrets/key.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const { result } = await attempt(call('ReadMediaFile', { path: 'shortcut/key.png' }), deny('ReadMediaFile(secrets/**)'), { disallowedTools: ['Read'], seesImages: true });
    expect(result).toContain(REASON);
  });

  it('is covered by a rule that names the link', async () => {
    const { results } = await attemptAll([read('secrets/plain.txt'), read('src/open.ts'), grep({ pattern: 'MARK', output_mode: 'content' })], deny('Read(shortcut/**)'));
    expect(results[0]).toContain(REASON);
    expect(results[1]).toContain(PUBLIC);
    expect(results[2]).not.toContain(SECRET);
  });

  it('asks when the rule asks', async () => {
    expect((await attempt(read('shortcut/plain.txt'), [rule('ask', 'Read(secrets/**)')])).asked).toBe(true);
  });

  it('asks before writing when the rule asks', async () => {
    const step = write({ path: 'shortcut/new.txt', content: 'new' });
    expect((await attempt(step, [rule('ask', 'Write(secrets/**)')])).asked).toBe(true);
  });

  it.each([['secrets/**', true], ['shortcut/**', false]])('asks before writing when only %s is allowed: %s', async (pattern, asks) => {
    const step = write({ path: 'shortcut/new.txt', content: 'new' });
    expect((await attempt(step, [rule('allow', `Write(${pattern})`)], { mode: 'manual' })).asked).toBe(asks);
  });
});

describe('a project or home folder that is itself a link', () => {
  const opened = () => ({ cwd: join(parent, 'alias') });

  it('protects its files under either name', async () => {
    const rules = deny('Read(secrets/**)');
    const paths = ['secrets/plain.txt', 'shortcut/plain.txt', join(root, 'secrets/plain.txt')];
    const { results } = await attemptAll([...paths.map((path) => read(path)), grep({ pattern: 'MARK', path: parent, output_mode: 'content' })], rules, opened());
    for (const result of results.slice(0, -1)) expect(result).toContain(REASON);
    expect(results.at(-1)).toContain(PUBLIC);
    expect(results.at(-1)).not.toContain(SECRET);
  });

  it.each(['!src/**', '!<alias>/src/**'])('keeps %s usable as the only readable folder', async (pattern) => {
    const rules = deny(`Read(${pattern.replace('<alias>', join(parent, 'alias'))})`);
    const { results: [open, secret] } = await attemptAll([read('src/open.ts'), read('secrets/plain.txt')], rules, opened());
    expect(open).toContain(PUBLIC);
    expect(secret).toContain(REASON);
  });

  it.runIf(process.platform === 'darwin')('recognizes a protected file by any name macOS has for it', async () => {
    const rules = deny('Read(secrets/**)', 'Write(secrets/**)', 'Edit(secrets/**)');
    const [folder, file, project] = await Promise.all(['secrets', 'secrets/plain.txt', '.'].map((path) => stat(join(root, path))));
    const byNumber = (item = file!) => `/.vol/${String(item.dev)}/${String(item.ino)}`;
    const places = ['/System/Volumes/Data', '/.nofollow', '/.resolve/0', `/.vol/${String(folder!.dev)}/2`].map((prefix) => prefix + root);
    const roots = [...places, byNumber(folder), byNumber(project), '/System/Volumes/Data' + dirname(parent)];
    const { results } = await attemptAll([
      ...places.map((place) => read(`${place}/src/open.ts`)),
      ...places.flatMap((place) => [read(`${place}/secrets/plain.txt`), read(`${place}/shortcut/plain.txt`), write({ path: `${place}/secrets/new.txt`, content: 'new' }), edit({ path: `${place}/secrets/plain.txt`, old_string: SECRET, new_string: 'new' })]),
      ...[byNumber(), `${byNumber(folder)}/plain.txt`, `${byNumber(project)}/secrets/plain.txt`, `/.nofollow${byNumber()}`].map((path) => read(path)),
      write({ path: `${byNumber(folder)}/new.txt`, content: 'new' }),
      ...roots.flatMap((path) => [grep({ pattern: SECRET, path, output_mode: 'content' }), glob({ pattern: '[p]lain.txt', path })]),
    ], rules);
    for (const result of results.splice(0, places.length)) expect(result).toContain(PUBLIC);
    for (const result of results) expect(result).not.toContain(SECRET);
    for (const result of results.slice(-2 * roots.length)) expect(result).not.toContain('plain.txt');
    expect(await readFile(join(root, 'secrets/plain.txt'), 'utf8')).toBe(`${SECRET}\n`);
    await expect(readFile(join(root, 'secrets/new.txt'))).rejects.toThrow();
  });

  it.runIf(process.platform === 'darwin')('knows that macOS keeps /var in /private/var', async () => {
    const file = join(root, 'src/open.ts');
    expect(file).toMatch(/^\/private\/var\//);
    const rules = deny('Read(/var/**/src/**)', 'Read(!/var/**)');
    const { results: [refused, other] } = await attemptAll([read(file), read(join(root, 'docs/guide.md').replace('/private', ''))], rules);
    expect(refused).toContain(REASON);
    expect(other).toContain(PUBLIC);
  });

  it('protects the home folder under its real name', async () => {
    const options = { home: join(parent, 'alias') };
    expect((await attempt(read(join(root, 'secrets/plain.txt')), deny('Read(~/secrets/**)'), options)).result).toContain(REASON);
  });
});

it.each([
  ['deny', 'Write(**)', '.github/ci.yml'],
  ['ask', 'Write(**)', '.github/ci.yml'],
  ['deny', 'Write(secrets/**)', 'secrets/.token'],
  ['ask', 'Write(secrets/**)', 'secrets/.token'],
] as const)('%s %s covers %s', async (decision, pattern, path) => {
  const before = await readFile(join(root, path), 'utf8');
  const { result, asked } = await attempt(write({ path, content: 'new' }), [rule(decision, pattern)]);
  expect(asked).toBe(decision === 'ask');
  expect(result).not.toContain('Wrote');
  expect(await readFile(join(root, path), 'utf8')).toBe(before);
});

it('a rule about commands covers hidden files in their arguments', async () => {
  const { result } = await attempt(bash('rm secrets/.token'), deny('Bash(rm secrets/*)'));
  expect(result).toContain(REASON);
});
