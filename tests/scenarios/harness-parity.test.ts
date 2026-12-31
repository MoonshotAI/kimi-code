import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { createServerLogger, startServer, type RunningServer } from '@moonshot-ai/kap-server';
import { createNormalizer, TIMEOUTS, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { kapNormalizer, type KapFrame, type KapSession } from '@moonshot-ai/testkit/kap';
import { held, say, write } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { httpEntry, startInProcessEntry, waitForInteraction, waitIdle, type EntryWatch, type KapEntry } from './support/entries';

const CONFIG: KimiConfig = { defaultPermissionMode: 'yolo' };
const ENV = { KIMI_CODE_PLUGIN_MARKETPLACE_URL: fileURLToPath(new URL('./support/plugin-marketplace.json', import.meta.url)) };
const GENERATED_ID = /\b([a-z]+)_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g;
const MISSING_WORKSPACE = 'wd_missing_000000000000';
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface ParityFixtures extends KapFixtures<RunningServer> {
  readonly entries: readonly KapEntry[];
}

const test = base.extend<ParityFixtures>({
  ...kapFixtures({ startServer, createServerLogger, config: CONFIG, env: ENV }),
  entries: async ({ kap, model }, use) => {
    const inProcess = await startInProcessEntry(CONFIG, ENV);
    try {
      await use([httpEntry(kap, model), inProcess]);
      inProcess.model.verify();
    } finally {
      await inProcess.close();
    }
  },
});

interface Ledger {
  readonly scenarios: readonly { readonly id: string; readonly behavior: string }[];
  readonly divergences: Readonly<Record<string, string>>;
}

type RecordStep = (step: string, value: unknown) => void;
type Scenario = (entry: KapEntry, record: RecordStep) => Promise<void>;

const ledger = JSON.parse(await readFile(new URL('./capabilities/harness.json', import.meta.url), 'utf8')) as Ledger;

async function attempt(entry: KapEntry, run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: await run() };
  } catch (error) {
    const failure = entry.failure(error);
    if (failure === undefined) throw error;
    return { refused: failure };
  }
}

const WAIT = { timeout: TIMEOUTS.request, interval: 25 };

async function settled(watch: EntryWatch, turnsEnded: number): Promise<void> {
  await vi.waitFor(() => {
    expect(watch.frames().filter((frame) => frame.type === 'turn.ended')).toHaveLength(turnsEnded);
  }, WAIT);
}

function sessionShowing(entry: KapEntry, sessionId: string, lastPrompt: string): Promise<KapSession> {
  return vi.waitFor(async () => {
    const session = await entry.session(sessionId);
    expect(session).toMatchObject({ last_prompt: lastPrompt });
    expect(session.title).not.toBe('');
    return session;
  }, WAIT);
}

function definedKeys(value: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .map(([key]) => key)
    .toSorted();
}

function expectOrderedTimes(frames: readonly KapFrame[]): void {
  const times = frames.map((frame) => String(frame['event_created_at']));
  for (const time of times) expect(time).toMatch(ISO_TIME);
  expect(times).toEqual(times.toSorted());
}

function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => comparable(item));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'debug')
      .map(([key, entry]) => [key, key === 'usage' && typeof entry === 'object' && entry !== null ? Object.keys(entry).toSorted() : comparable(entry)]),
  );
}

function withNamedIds(value: unknown, names: Map<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replaceAll(GENERATED_ID, (id, kind: string) => {
      const name = names.get(id) ?? `<${kind}:${names.size + 1}>`;
      names.set(id, name);
      return name;
    });
  }
  if (Array.isArray(value)) return value.map((item) => withNamedIds(item, names));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withNamedIds(entry, names)]));
}

function normalized(entry: KapEntry, steps: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const paths = createNormalizer({ paths: { '<root>': entry.home.root }, uuid: false, ulid: false, isoTime: false });
  const named = withNamedIds(comparable(structuredClone(steps)), new Map());
  return kapNormalizer()(paths(named)) as Record<string, unknown>;
}

const scenarios: Readonly<Record<string, Scenario>> = {
  'create-and-submit': async (entry, record) => {
    entry.model.script(say(['Hel', 'lo']));
    const session = await entry.createSession({ cwd: entry.home.workspace, title: 'Parity' });
    record('created session', session);
    const watch = await entry.watch(session.id);
    record('first page', watch.frames());
    record('receipt', await entry.submit(session.id, 'prompt-1', 'hi'));
    await waitIdle(entry, session.id);
    await settled(watch, 1);
    record('session after the turn', await sessionShowing(entry, session.id, 'hi'));
    expectOrderedTimes(watch.frames());
    record('message kinds', watch.frames().map((frame) => frame.type));
    record('turns', watch.turns());
    record('prompts after the turn', await entry.prompts(session.id));
    record('same prompt again', await attempt(entry, () => entry.submit(session.id, 'prompt-1', 'hi')));
    record('unknown session', await attempt(entry, () => entry.session('missing')));
    record('unknown workspace', await attempt(entry, () => entry.createSession({ workspace_id: MISSING_WORKSPACE })));
    record('malformed workspace id', await attempt(entry, () => entry.createSession({ workspace_id: 'missing' })));
    record('prompt to an unknown session', await attempt(entry, () => entry.submit('missing', 'prompt-1', 'hi')));
    record('cancel with nothing running', await attempt(entry, () => entry.cancel(session.id)));
  },

  'queue-and-cancel': async (entry, record) => {
    entry.model.script(held('first', say('first answer')), say('second answer'));
    const session = await entry.createSession({ cwd: entry.home.workspace });
    const watch = await entry.watch(session.id);
    record('first receipt', await entry.submit(session.id, 'prompt-1', 'first'));
    const hold = entry.model.hold('first');
    await hold.reached();
    try {
      record('second receipt', await entry.submit(session.id, 'prompt-2', 'second'));
      record('third receipt', await entry.submit(session.id, 'prompt-3', 'third'));
      record('queue', await entry.prompts(session.id));
      record('withdraw the third', await entry.abort(session.id, 'prompt-3'));
      record('withdraw it again', await attempt(entry, () => entry.abort(session.id, 'prompt-3')));
      record('queue after withdrawing', await entry.prompts(session.id));
      record('cancel', await entry.cancel(session.id));
    } finally {
      hold.release();
    }
    await settled(watch, 2);
    await waitIdle(entry, session.id);
    record('session after both turns', await sessionShowing(entry, session.id, 'second'));
    record('queue after both turns', await entry.prompts(session.id));
    expectOrderedTimes(watch.frames());
    record('message kinds', watch.frames().map((frame) => frame.type));
    record('turns', watch.turns());
  },

  'view-convergence': async (entry, record) => {
    const file = join(entry.home.workspace, 'note.txt');
    entry.model.script(write({ path: file, content: 'kept\n' }), say('Wrote the note.'));
    const session = await entry.createSession({ cwd: entry.home.workspace });
    const watch = await entry.watch(session.id);
    await entry.submit(session.id, 'prompt-1', 'write the note');
    await waitIdle(entry, session.id);
    await settled(watch, 1);
    const late = await entry.watch(session.id);
    expect(late.frames().map((frame) => frame.type)).toEqual(['turns']);
    expect(late.turns()).toEqual(watch.turns());
    expectOrderedTimes(watch.frames());
    record('turns', watch.turns());
    record('file', await readFile(file, 'utf8'));
  },

  interactions: async (entry, record) => {
    const rejected = join(entry.home.workspace, 'rejected.txt');
    const approved = join(entry.home.workspace, 'approved.txt');
    entry.model.script(
      write({ path: rejected, content: 'no\n' }),
      say('Left it alone.'),
      write({ path: approved, content: 'yes\n' }),
      say('Wrote it.'),
    );
    const session = await entry.createSession({ cwd: entry.home.workspace });
    const watch = await entry.watch(session.id);

    await entry.submit(session.id, 'prompt-1', 'write the first file', { permissionMode: 'manual' });
    const first = await waitForInteraction(entry, session.id);
    record('pending approval', await entry.interactions(session.id));
    record('session while waiting', await sessionShowing(entry, session.id, 'write the first file'));
    record('answer of the wrong kind', await attempt(entry, () => entry.respond(session.id, first.interaction_id, { kind: 'question', dismissed: true })));
    record('rejection', await entry.respond(session.id, first.interaction_id, { kind: 'approval', decision: 'rejected', feedback: 'not this one' }));
    record('answering it again', await attempt(entry, () => entry.respond(session.id, first.interaction_id, { kind: 'approval', decision: 'approved' })));
    await waitIdle(entry, session.id);
    record('nothing pending', await entry.interactions(session.id));
    record('rejected file exists', existsSync(rejected));

    await entry.submit(session.id, 'prompt-2', 'write the second file', { permissionMode: 'manual' });
    const second = await waitForInteraction(entry, session.id);
    record('approval', await entry.respond(session.id, second.interaction_id, { kind: 'approval', decision: 'approved' }));
    await waitIdle(entry, session.id);
    await settled(watch, 2);
    record('approved file', await readFile(approved, 'utf8'));
    record('unknown interaction', await attempt(entry, () => entry.respond(session.id, 'missing', { kind: 'approval', decision: 'approved' })));
    record('interactions of an unknown session', await attempt(entry, () => entry.interactions('missing')));
    record('turns', watch.turns());
  },

  'session-housekeeping': async (entry, record) => {
    entry.model.script(say('first answer'));
    const session = await entry.createSession({ cwd: entry.home.workspace, title: 'Original' });
    const watch = await entry.watch(session.id);
    await entry.submit(session.id, 'prompt-1', 'hello');
    await waitIdle(entry, session.id);
    await settled(watch, 1);
    await sessionShowing(entry, session.id, 'hello');
    const titles = async (query?: Readonly<Record<string, string>>): Promise<string[]> => {
      const page = (await entry.list(query)) as { readonly items: readonly { readonly title: string }[] };
      return page.items.map((item) => item.title).toSorted();
    };

    const renamed = (await entry.rename(session.id, 'Renamed')) as {
      readonly session: unknown;
      readonly agent: Readonly<Record<string, unknown>>;
    };
    expect(renamed.agent['profile_revision']).toEqual(expect.any(Number));
    record('renamed', { session: renamed.session, agent: { ...renamed.agent, profile_revision: '<revision>' } });
    record('waiting on an idle session', await entry.wait(session.id));
    record('warnings', await entry.warnings(session.id));
    const fork = await entry.fork(session.id, 'Fork');
    record('fork', fork);
    record('listed', await titles());
    record('archived', await entry.archive(fork.id));
    record('listed without the archived one', await titles());
    record('only archived', await titles({ archived: 'true' }));
    record('restored in a batch', await entry.restoreAll([fork.id, 'missing']));
    record('listed again', await titles());
    record('undo', await entry.undo(session.id, watch.turns()[0]?.turn_id ?? ''));
    record('undo of an unknown turn', await attempt(entry, () => entry.undo(session.id, 'missing')));
    record('deleted', await entry.remove(fork.id));
    record('listed after deleting', await titles());
    record('fork of an unknown session', await attempt(entry, () => entry.fork('missing', 'Nope')));
    record('rename of an unknown session', await attempt(entry, () => entry.rename('missing', 'Nope')));
    record('archive of an unknown session', await attempt(entry, () => entry.archive('missing')));
    record('wait on an unknown session', await attempt(entry, () => entry.wait('missing')));
    record('warnings of an unknown session', await attempt(entry, () => entry.warnings('missing')));
  },

  'workspaces-and-context': async (entry, record) => {
    const root = entry.home.workspace;
    const named = async (): Promise<string[]> => {
      const { items } = (await entry.workspaces()) as { readonly items: readonly { readonly name: string }[] };
      return items.map((item) => item.name).toSorted();
    };

    const created = (await entry.createWorkspace({ root, name: 'Main' })) as { readonly id: string };
    record('created', created);
    record('listed', await named());
    record('renamed', await entry.updateWorkspace(created.id, { name: 'Renamed' }));
    record('trust at first', await entry.workspaceTrust(created.id));
    record('trusted', await entry.workspaceTrust(created.id, 'trust'));
    record('trust revoked', await entry.workspaceTrust(created.id, 'untrust'));
    record('branches outside a repository', await entry.workspaceBranches(created.id));
    record('same folder twice', await attempt(entry, () => entry.updateWorkspace(created.id, { additional_dirs: [root] })));
    record('relative root', await attempt(entry, () => entry.createWorkspace({ root: 'relative/path' })));
    record('root that is not there', await attempt(entry, () => entry.createWorkspace({ root: join(root, 'missing') })));
    record('unknown workspace renamed', await attempt(entry, () => entry.updateWorkspace(MISSING_WORKSPACE, { name: 'Nope' })));
    record('unknown workspace trusted', await attempt(entry, () => entry.workspaceTrust(MISSING_WORKSPACE, 'trust')));
    record('unknown workspace branches', await attempt(entry, () => entry.workspaceBranches(MISSING_WORKSPACE)));

    entry.model.script(say('an answer'));
    const session = await entry.createSession({ cwd: root });
    const watch = await entry.watch(session.id);
    await entry.submit(session.id, 'prompt-1', 'hello');
    await waitIdle(entry, session.id);
    await settled(watch, 1);
    const summary = (await entry.contextSummary(session.id)) as Readonly<Record<string, unknown>>;
    record('context summary fields', definedKeys(summary));
    const outline = (await entry.contextItems(session.id)) as {
      readonly items: readonly { readonly id: string; readonly role: string }[];
      readonly total: number;
      readonly has_more: boolean;
    };
    record('context outline', { roles: outline.items.map((item) => item.role), total: outline.total, has_more: outline.has_more });
    const users = (await entry.contextItems(session.id, { role: 'user' })) as typeof outline;
    record('only what the user said', users.items.map((item) => item.role));
    const first = (await entry.contextItem(session.id, outline.items[0]?.id ?? '')) as Readonly<Record<string, unknown>>;
    record('one item in full', definedKeys(first));
    record('unknown context item', await attempt(entry, () => entry.contextItem(session.id, 'missing')));
    record('context of an unknown session', await attempt(entry, () => entry.contextSummary('missing')));
    record('files changed by the turn', await entry.fileChanges(session.id, 1));
    record('files changed in an unknown session', await attempt(entry, () => entry.fileChanges('missing', 1)));

    record('removed', await entry.removeWorkspace(created.id));
    record('unknown workspace removed', await attempt(entry, () => entry.removeWorkspace(MISSING_WORKSPACE)));
  },

  'workspace-files': async (entry, record) => {
    const root = entry.home.workspace;
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'docs'), { recursive: true });
    await writeFile(join(root, 'src', 'main.ts'), 'export const answer = 42;\n');
    await writeFile(join(root, 'docs', 'guide.md'), '# Guide\n');
    type Entries = { readonly items: readonly { readonly path: string; readonly kind: string }[]; readonly truncated: boolean };
    const shown = (listing: unknown): unknown => {
      const { items, truncated } = listing as Entries;
      return { entries: items.map((item) => `${item.kind} ${item.path}`).toSorted(), truncated };
    };

    record('folder without a session', shown(await entry.workspaceFiles('list', root)));
    record('subfolder without a session', shown(await entry.workspaceFiles('list', root, { path: 'src' })));
    record('candidates in a folder', shown(await entry.workspaceFiles('suggest', root, { query: 'guide' })));
    record('candidates across roots', shown(await entry.suggestInRoots([join(root, 'docs'), join(root, 'src')], 'main')));
    record('unknown workspace listed', await attempt(entry, () => entry.workspaceFiles('list', MISSING_WORKSPACE)));
    record('unknown workspace searched', await attempt(entry, () => entry.workspaceFiles('search', MISSING_WORKSPACE, { query: 'main' })));
    record('unknown workspace completed', await attempt(entry, () => entry.workspaceFiles('suggest', MISSING_WORKSPACE, { query: 'main' })));
    record('listing outside the folder', await attempt(entry, () => entry.workspaceFiles('list', root, { path: '../elsewhere' })));
    record('relative root', await attempt(entry, () => entry.suggestInRoots([join(root, 'docs'), 'src'], 'main')));
    record('root that is not there', await attempt(entry, () => entry.suggestInRoots([join(root, 'absent')], 'main')));
    record('root that is a file', await attempt(entry, () => entry.suggestInRoots([join(root, 'src', 'main.ts')], 'main')));

    const session = await entry.createSession({ cwd: root });
    const stat = (await entry.sessionFs(session.id, 'stat', { path: 'src/main.ts' })) as Readonly<Record<string, unknown>>;
    record('one file', { path: stat['path'], name: stat['name'], kind: stat['kind'], size: stat['size'] });
    const read = (await entry.sessionFs(session.id, 'read', { path: 'src/main.ts' })) as Readonly<Record<string, unknown>>;
    record('its content', { content: read['content'], encoding: read['encoding'], truncated: read['truncated'], is_binary: read['is_binary'] });
    const made = (await entry.sessionFs(session.id, 'mkdir', { path: 'out' })) as Readonly<Record<string, unknown>>;
    record('new folder', { path: made['path'], kind: made['kind'] });
    record('session folder', shown(await entry.sessionFs(session.id, 'list')));
    const several = (await entry.sessionFs(session.id, 'stat_many', { paths: ['docs', 'absent'] })) as {
      readonly entries: Readonly<Record<string, { readonly kind: string } | null>>;
    };
    record('several at once', Object.fromEntries(Object.entries(several.entries).map(([path, found]) => [path, found?.kind ?? null])));
    record('same folder twice', await attempt(entry, () => entry.sessionFs(session.id, 'mkdir', { path: 'out' })));
    record('file that is not there', await attempt(entry, () => entry.sessionFs(session.id, 'read', { path: 'absent.txt' })));
    record('folder read as a file', await attempt(entry, () => entry.sessionFs(session.id, 'read', { path: 'src' })));
    record('path outside the session', await attempt(entry, () => entry.sessionFs(session.id, 'stat', { path: '../elsewhere' })));
    record('request without a path', await attempt(entry, () => entry.sessionFs(session.id, 'read')));
    record('unsupported action', await attempt(entry, () => entry.sessionFs(session.id, 'nope')));
    record('files of an unknown session', await attempt(entry, () => entry.sessionFs('missing', 'stat', { path: 'src/main.ts' })));
  },

  'settings-and-providers': async (entry, record) => {
    const provider = {
      id: 'my-openai',
      type: 'openai',
      api_key: 'sk-test',
      base_url: 'https://api.openai.example/v1',
      default_model: 'gpt-4.1',
      models: [
        { model: 'gpt-4.1', max_context_size: 1_047_576, display_name: 'GPT-4.1' },
        { model: 'gpt-4o-mini', max_context_size: 128_000 },
      ],
    };
    const { id: _id, ...form } = provider;
    const ids = (listing: unknown, key: 'id' | 'model'): string[] =>
      (listing as { readonly items: readonly Readonly<Record<string, string>>[] }).items.map((item) => item[key] ?? '');
    const setting = async (name: string): Promise<unknown> => ((await entry.config()) as Readonly<Record<string, unknown>>)[name];
    const before = { providers: ids(await entry.providers(), 'id'), models: ids(await entry.models(), 'model') };

    record('permission mode at first', { yolo: await setting('yolo'), mode: await setting('default_permission_mode') });
    const patched = (await entry.updateConfig({ auto_session_title: false })) as Readonly<Record<string, unknown>>;
    record('setting changed', patched['auto_session_title']);
    record('setting read back', await setting('auto_session_title'));
    record('setting of the wrong kind', await attempt(entry, () => entry.updateConfig({ prompt_prediction: { enabled: 'yes' } })));

    record('provider created', await entry.createProvider(provider));
    record('providers added', ids(await entry.providers(), 'id').filter((id) => !before.providers.includes(id)));
    record('models added', ids(await entry.models(), 'model').filter((model) => !before.models.includes(model)));
    record('provider with its key', await entry.provider(provider.id));
    record('provider in the configuration', ((await setting('providers')) as Readonly<Record<string, unknown>>)[provider.id]);
    record('default model chosen', await entry.setDefaultModel('my-openai/gpt-4o-mini:set_default'));
    record('default model read back', await setting('default_model'));
    record('default model that is not there', await attempt(entry, () => entry.setDefaultModel('my-openai/absent:set_default')));
    record('default model without an action', await attempt(entry, () => entry.setDefaultModel('my-openai/gpt-4.1:nope')));
    record('same provider twice', await attempt(entry, () => entry.createProvider(provider)));
    record(
      'provider replaced',
      await entry.replaceProvider(provider.id, {
        ...form,
        display_name: 'Mine',
        default_model: 'gpt-4o-mini',
        models: [{ model: 'gpt-4o-mini', max_context_size: 128_000 }],
      }),
    );
    record('unknown provider read', await attempt(entry, () => entry.provider('absent')));
    record('unknown provider replaced', await attempt(entry, () => entry.replaceProvider('absent', form)));
    record('unknown provider removed', await attempt(entry, () => entry.removeProvider('absent')));
    await entry.removeProvider(provider.id);
    record('providers left', ids(await entry.providers(), 'id').filter((id) => !before.providers.includes(id)));
    record('models left', ids(await entry.models(), 'model').filter((model) => !before.models.includes(model)));

    record('login in progress', await entry.loginFlow());
    record('readiness fields', definedKeys((await entry.authSummary()) as Readonly<Record<string, unknown>>));
  },

  'skills-mcp-and-tools': async (entry, record) => {
    const root = entry.home.workspace;
    const skillDir = join(root, '.kimi-code', 'skills', 'greet');
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), '---\nname: greet\ndescription: Greets someone\n---\n\nSay hello to $ARGUMENTS.\n');
    type Named = { readonly name: string };
    const named = (listing: unknown, name: string): readonly Named[] =>
      (listing as { readonly skills: readonly Named[] }).skills.filter((skill) => skill.name === name);

    const builtin = (await entry.skills('entries', { source: 'builtin' })) as { readonly skills: readonly Named[] };
    record('built-in skills', builtin.skills.map((skill) => skill.name).toSorted());
    record('files of a built-in skill', await entry.skills('files', { builtin: 'update-config' }));
    const file = (await entry.skills('file', { builtin: 'update-config', file: 'SKILL.md' })) as Readonly<Record<string, unknown>>;
    record('one of its files', { path: file['path'], encoding: file['encoding'], is_binary: file['is_binary'], size: file['size'] });
    record('files without naming a skill', await attempt(entry, () => entry.skills('files')));
    const absent = join(root, 'absent', 'SKILL.md');
    record('switching off a skill that is not there', await attempt(entry, () => entry.changeSkill('set-enabled', { path: absent, enabled: false })));
    record('deleting a skill that is not there', await attempt(entry, () => entry.changeSkill('delete', { path: absent })));
    record('skills of an unknown workspace', await attempt(entry, () => entry.skills('workspace', { id: MISSING_WORKSPACE })));
    record('skills of an unknown session', await attempt(entry, () => entry.skills('session', { id: 'missing' })));
    record('tools before any session', await entry.tools());

    entry.model.script(say('Hello Ada'));
    const session = await entry.createSession({ cwd: root });
    record('project skill in the session', named(await entry.skills('session', { id: session.id }), 'greet'));
    record('project skill in the workspace', named(await entry.skills('workspace', { id: session.workspace_id }), 'greet'));
    const [listed] = named(await entry.skills('entries', { source: 'custom', scope: 'project' }), 'greet') as readonly Readonly<Record<string, unknown>>[];
    record('project skill among the entries', { ...listed, project_id: listed?.['project_id'] === session.workspace_id });
    const watch = await entry.watch(session.id);
    const activation = { prompt_id: 'skill-1', args: 'Ada' };
    record('skill activated', await entry.activateSkill(session.id, 'greet:activate', activation));
    await settled(watch, 1);
    await waitIdle(entry, session.id);
    record('turns', watch.turns());
    record('same activation again', await attempt(entry, () => entry.activateSkill(session.id, 'greet:activate', activation)));
    record('skill without an action', await attempt(entry, () => entry.activateSkill(session.id, 'greet')));
    record('skill that is not there', await attempt(entry, () => entry.activateSkill(session.id, 'absent:activate')));
    record('skill in an unknown session', await attempt(entry, () => entry.activateSkill('missing', 'greet:activate')));
    const tools = (await entry.tools(session.id)) as { readonly tools: readonly { readonly name: string; readonly source: string; readonly active: boolean }[] };
    record('tools of the session', tools.tools.map((tool) => `${tool.source} ${tool.name} ${tool.active ? 'active' : 'inactive'}`).toSorted());

    const target = { scope: 'global' };
    const pg = { name: 'pg', entry: { command: 'pg', args: ['--readonly'] } };
    record(
      'pasted servers',
      await entry.mcpEntries('parse', {
        text: '{ "mcpServers": { "ok": { "command": "npx" }, "legacy": { "type": "sse", "url": "https://example.com/sse" } } }',
      }),
    );
    record('entry saved', await entry.mcpEntries('save', { target, mode: 'create', servers: [pg] }));
    record('entries listed', await entry.mcpEntries('list', { source: 'custom', scope: 'global' }));
    record('entry as written', await entry.mcpEntries('read', { target, name: 'pg' }));
    record('same entry twice', await attempt(entry, () => entry.mcpEntries('save', { target, mode: 'create', servers: [pg] })));
    record('entry switched off', await entry.mcpEntries('set-enabled', { target, name: 'pg', enabled: false }));
    record('servers', await entry.mcpServers('list'));
    record('entry deleted', await entry.mcpEntries('delete', { target, name: 'pg' }));
    record('entry that is gone', await attempt(entry, () => entry.mcpEntries('read', { target, name: 'pg' })));
    record(
      'entry of an unknown project',
      await attempt(entry, () => entry.mcpEntries('read', { target: { scope: 'project', project_id: MISSING_WORKSPACE }, name: 'pg' })),
    );
    record('entry saved without servers', await attempt(entry, () => entry.mcpEntries('save', { target, mode: 'create', servers: [] })));
    record('server added', await entry.mcpServers('add', undefined, { name: 'a', transport: 'stdio', command: 'run-a' }));
    record('server by name', await entry.mcpServers('get', 'a'));
    record('server replaced', await entry.mcpServers('update', 'a', { transport: 'stdio', command: 'run-b' }));
    record('server removed', await entry.mcpServers('remove', 'a'));
    record('server that is not there', await attempt(entry, () => entry.mcpServers('get', 'a')));
    record('server added without a command', await attempt(entry, () => entry.mcpServers('add', undefined, { name: 'b', transport: 'stdio' })));

    const { capabilities } = (await entry.capabilities()) as { readonly capabilities: readonly { readonly id: string }[] };
    const [capability] = capabilities;
    record('capabilities', capabilities.map((item) => item.id).toSorted());
    if (capability === undefined) return;
    const shown = (await entry.capabilities(capability.id)) as Readonly<Record<string, unknown>>;
    record('one capability', { id: shown['id'], plugin_id: shown['plugin_id'], supported: shown['supported'] });
    record('capability that is not there', await attempt(entry, () => entry.capabilities('absent')));
    record('capability without an action', await attempt(entry, () => entry.capabilities(capability.id, 'run')));
    record('capability with an unknown action', await attempt(entry, () => entry.capabilities(`${capability.id}:nope`, 'run')));
  },
  'plugins-and-marketplace': async (entry, record) => {
    const sourceOf = async (version: string): Promise<string> => {
      const dir = join(entry.home.home, 'plugin-sources', `demo-${version}`);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'kimi.plugin.json'),
        JSON.stringify({
          name: 'demo-plugin',
          version,
          description: 'A plugin for the scenario',
          interface: { shortDescription: 'Short', longDescription: 'Long' },
        }),
      );
      return dir;
    };
    type Listed = { readonly plugins: readonly Readonly<Record<string, unknown>>[] };
    const brief = ({ host_version, asset_token, ...plugin }: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
      ...plugin,
      installed_at: typeof plugin['installed_at'],
      updated_at: typeof plugin['updated_at'],
      host_facts: [typeof host_version, typeof asset_token === 'string' ? 'asset token' : 'no asset token'],
    });
    const listed = async (): Promise<unknown> => ((await entry.plugins('list')) as Listed).plugins.map((plugin) => brief(plugin));

    record('nothing installed', await listed());
    record('marketplace before installing', await entry.plugins('marketplace'));
    const first = await sourceOf('1.0.0');
    record('preview from a folder', await entry.plugins('preview', undefined, { source: first }));
    record('still nothing installed', await listed());
    record('installed', brief((await entry.plugins('install', undefined, { source: first })) as Readonly<Record<string, unknown>>));
    record('one installed', await listed());
    record('plugin by id', brief((await entry.plugins('info', 'demo-plugin')) as Readonly<Record<string, unknown>>));
    record('marketplace after installing', await entry.plugins('marketplace'));

    const second = await sourceOf('2.0.0');
    record('same plugin again', await attempt(entry, () => entry.plugins('install', undefined, { source: second })));
    record('replaced on request', brief((await entry.plugins('install', undefined, { source: second, overwrite: true })) as Readonly<Record<string, unknown>>));
    record('switched off', await entry.plugins('run', 'demo-plugin:disable'));
    record('listed while off', await listed());
    record('switched on', await entry.plugins('run', 'demo-plugin:enable'));
    record('one reloaded', await entry.plugins('run', 'demo-plugin:reload'));
    record('all reloaded', await entry.plugins('reload'));

    record('plugin that is not there', await attempt(entry, () => entry.plugins('info', 'absent')));
    record('plugin without an action', await attempt(entry, () => entry.plugins('run', 'demo-plugin')));
    record('plugin with an unknown action', await attempt(entry, () => entry.plugins('run', 'demo-plugin:explode')));
    record('removing a plugin that is not there', await attempt(entry, () => entry.plugins('run', 'absent:remove')));
    record('removing with a malformed body', await attempt(entry, () => entry.plugins('run', 'demo-plugin:remove', { delete_data: 'yes' })));
    record('installing from nowhere', await attempt(entry, () => entry.plugins('install', undefined, { source: '' })));
    record('installing from a relative folder', await attempt(entry, () => entry.plugins('install', undefined, { source: 'relative/dir' })));
    record('installing from a missing folder', await attempt(entry, () => entry.plugins('install', undefined, { source: join(entry.home.home, 'absent') })));
    record(
      'installing from two places at once',
      await attempt(entry, () => entry.plugins('install', undefined, { source: first, marketplace_id: 'demo-plugin' })),
    );
    record('previewing nothing', await attempt(entry, () => entry.plugins('preview', undefined, {})));
    record('previewing an unlisted plugin', await attempt(entry, () => entry.plugins('preview', undefined, { marketplace_id: 'absent' })));

    record('removed', await entry.plugins('run', 'demo-plugin:remove', { delete_data: true }));
    record('nothing left', await listed());
  },
};

test('every scenario in the ledger is compared, and nothing else is', () => {
  expect(Object.keys(scenarios).toSorted()).toEqual(ledger.scenarios.map((scenario) => scenario.id).toSorted());
  for (const [key, reason] of Object.entries(ledger.divergences)) {
    expect(Object.keys(scenarios)).toContain(key.split(':')[0]);
    expect(reason.trim()).not.toBe('');
  }
});

for (const { id, behavior } of ledger.scenarios) {
  test(`${id}: ${behavior}`, async ({ entries }) => {
    const transcripts: Record<string, unknown>[] = [];
    for (const entry of entries) {
      const steps: Record<string, unknown> = {};
      const run = scenarios[id];
      if (run === undefined) throw new Error(`no driver for scenario ${id}`);
      await run(entry, (step, value) => {
        steps[step] = value;
      });
      transcripts.push(normalized(entry, steps));
    }
    const [http = {}, inProcess = {}] = transcripts;
    const explained = Object.keys(http).filter((step) => ledger.divergences[`${id}:${step}`] !== undefined);
    const unexplained = (steps: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(steps).filter(([step]) => !explained.includes(step)));
    expect(unexplained(inProcess)).toEqual(unexplained(http));
    expect(Object.keys(inProcess)).toEqual(Object.keys(http));
    expect(
      explained.filter((step) => isDeepStrictEqual(inProcess[step], http[step])),
      'steps that no longer differ and should leave the ledger',
    ).toEqual([]);
    expect(Object.keys(ledger.divergences).filter((key) => key.startsWith(`${id}:`))).toEqual(explained.map((step) => `${id}:${step}`));
  });
}
