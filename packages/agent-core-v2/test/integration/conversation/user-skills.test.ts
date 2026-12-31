import { deferred, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, say, updateGoal, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubSkill } from '../../features/skill/catalog/stubs';
import {
  createCommandRunner,
  execEnvServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  skillServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../harness';

const MANUAL = `The first rule.\n${`${'x'.repeat(99)}\n`.repeat(510)}The last rule.`;

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let saved: () => Promise<Record<string, unknown>>;
let savedAt: (path: string) => Promise<string>;
let command: { readonly started: ReturnType<typeof deferred<void>>; readonly finish: ReturnType<typeof deferred<void>> };

afterEach(() => session.dispose());

const inProject = (project: string, name: string) => ({
  ...stubSkill(name, { dir: `/work/${project}/${name}`, content: `${name} from ${project}` }),
  workspaceDir: `/work/${project}`,
});

function fill(skills: InMemorySkillCatalog): void {
  for (const name of ['commit', 'review', 'security']) skills.register(stubSkill(name, { content: `# How to ${name}` }));
  skills.register(stubSkill('release', { metadata: { type: 'flow' } }));
  skills.register(stubSkill('background', { metadata: { type: 'reference' } }));
  skills.register(stubSkill('private', { content: 'Only for the user.', metadata: { disableModelInvocation: true } }));
  skills.register(stubSkill('rename', { content: 'Run "$ARGUMENTS" with "${KIMI_SESSION_ID}".' }));
  skills.register(stubSkill('manual', { content: MANUAL }));
  for (const name of ['parent', 'child', 'retired']) {
    skills.register(inProject('A', name));
    skills.registerVariants([inProject('A', name), inProject('B', name)], { replace: true });
  }
}

async function open(loading: Promise<void> = Promise.resolve(), ...services: TestAgentServiceOverride[]): Promise<void> {
  const catalog = new InMemorySkillCatalog(new SkillDisablePolicy({ config: [{ name: 'retired', enabled: false }] }));
  const ready = loading.then(() => fill(catalog));
  telemetry = [];
  const storage = new InMemoryStorageService();
  const write = vi.spyOn(storage, 'write');
  saved = async () => {
    const [scope, file] = write.mock.calls.findLast(([, key]) => key === 'state.json')!;
    return JSON.parse(new TextDecoder().decode(await storage.read(scope, file))) as Record<string, unknown>;
  };
  savedAt = async (path) => {
    const [scope, file] = write.mock.calls.findLast(([folder, key]) => path.endsWith(`/${folder}/${key}`))!;
    return new TextDecoder().decode(await storage.read(scope, file));
  };
  const runner = createCommandRunner('the command ran');
  session = await openTestAgent(
    skillServices({
      _serviceBrand: undefined,
      catalog,
      ready,
      onDidChange: () => ({ dispose: () => {} }),
      load: async () => {},
      reload: async () => {},
      list: async () => [],
    }),
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        ...runner,
        spawn: async (...args: Parameters<typeof runner.spawn>) => {
          command.started.resolve();
          await command.finish.promise;
          return runner.spawn(...args);
        },
      },
    }),
    { storage },
    { model: model() },
    ...services,
  );
}

const text = (value: string) => ({ type: 'text' as const, text: value });
const loaded = (name: string, args = '') => [
  `User activated the skill "${name}". Follow the loaded skill instructions.`,
  '',
  `<skill-loaded name="${name}" trigger="user-slash" source="user" dir="/skills/${name}" args="${args.replaceAll('"', '&quot;')}">`,
  `# How to ${name}`,
  ...(args === '' ? [] : ['', `ARGUMENTS: ${args}`]),
  '</skill-loaded>',
].join('\n');

async function turn<T>(act: () => Promise<T>, ...steps: ScriptedStep[]): Promise<T> {
  model().script(...steps);
  const ended = session.untilTurnEnd();
  const result = await act();
  await ended;
  return result;
}

async function whileCommandRuns(act: () => Promise<unknown>, ...steps: ScriptedStep[]): Promise<void> {
  command = { started: deferred(), finish: deferred() };
  model().script(bash('sleep'), ...steps);
  const total = model().requests('main').length + 1 + steps.length;
  await session.rpc.prompt({ input: [text('Start.')] });
  await command.started.promise;
  await act();
  command.finish.resolve();
  await model().waitForRequest(total - 1);
  await session.untilTurnEnd();
}

const asked = () => model().requests('main').map(({ userTextsSinceReply }) => userTextsSinceReply);
const announced = () => session.allEvents
  .filter(({ type, event }) => type !== '[wire]' && event === 'skill.activated')
  .map(({ args }) => args as Record<string, unknown>);
const tracked = () => telemetry
  .filter(({ event }) => event === 'skill_invoked' || event === 'flow_invoked')
  .map(({ event, properties }) => [event, properties?.['skill_name'] ?? properties?.['flow_name'], properties?.['trigger'], properties?.['outcome']]);

it('a skill typed as a slash command reaches the model with its instructions, and one that cannot be used changes nothing', async () => {
  await open();
  const refused = async (...names: string[]) => session.rpc.promptWithSkills({ input: [text('Go.')], skills: names.map((name) => ({ name })) });
  await expect(session.rpc.activateSkill({ name: 'missing' })).rejects.toThrow('Skill "missing" was not found');
  await expect(session.rpc.activateSkill({ name: 'retired' })).rejects.toThrow('Skill "retired" is disabled');
  await expect(session.rpc.activateSkill({ name: 'background' })).rejects.toThrow('Skill "background" cannot be activated by the user');
  await expect(refused('review', 'missing')).rejects.toThrow('Skill "missing" was not found');
  await expect(refused()).rejects.toThrow('promptWithSkills requires at least one skill');
  await expect(session.rpc.promptWithSkills({ input: [], skills: [{ name: 'review' }] })).rejects.toThrow('promptWithSkills requires a non-empty prompt');
  expect([asked(), announced()]).toEqual([[], []]);
  expect(tracked()).toEqual(['missing', 'retired', 'background', 'missing'].map((name) => ['skill_invoked', name, 'user-slash', 'error']));
  telemetry.length = 0;

  const sent = await turn(() => session.rpc.activateSkill({
    name: 'commit', args: '-m "fix"', promptId: 'typed', content: [text('See the notes.')], clientMetadata: [{ display_text: '' }],
  }), say('Committed.'));
  expect(sent).toEqual({ prompt_id: 'typed', created_at: expect.stringMatching(/^\d{4}-/), state: 'running', steered: false });
  expect(asked()).toEqual([[`${loaded('commit', '-m "fix"')}See the notes.`]]);
  expect(await saved()).toMatchObject({ title: '/commit -m "fix"', lastPrompt: '/commit -m "fix"', titleKind: 'replaceable' });

  await turn(() => session.rpc.activateSkill({ name: 'release', clientMetadata: [{ display_text: 'Ship the release' }] }), say('Released.'));
  expect(await saved()).toMatchObject({ lastPrompt: 'Ship the release' });
  expect(announced()).toMatchObject([
    { skillName: 'commit', trigger: 'user-slash', skillArgs: '-m "fix"', skillPath: '/skills/commit/SKILL.md', skillSource: 'user' },
    { skillName: 'release', trigger: 'user-slash' },
  ]);
  expect(tracked()).toEqual([
    ['skill_invoked', 'commit', 'user-slash', 'ok'], ['skill_invoked', 'release', 'user-slash', 'ok'], ['flow_invoked', 'release', undefined, undefined],
  ]);
  const [first] = (await session.rpc.getContext({})).history;
  expect([first?.id, first?.origin]).toEqual(['typed', {
    kind: 'skill_activation', activationId: announced()[0]!['activationId'], skillName: 'commit', skillArgs: '-m "fix"', trigger: 'user-slash',
    skillPath: '/skills/commit/SKILL.md', skillSource: 'user', clientMetadata: [{ display_text: '' }],
  }]);
});

it.each([
  ['typed as a command', () => session.rpc.activateSkill({ name: 'review' }), ''],
  ['attached to a message', () => session.rpc.promptWithSkills({ input: [text('Go.')], skills: [{ name: 'review' }] }), 'Go.'],
])('a skill %s while the skills are still loading is sent once they are loaded', async (_name, send, message) => {
  const loading = deferred();
  await open(loading.promise);
  await turn(async () => {
    const sent = send();
    expect((await session.rpc.getContext({})).history).toEqual([]);
    expect(model().requests()).toEqual([]);
    loading.resolve();
    await sent;
  }, say('Reviewed.'));
  expect(asked()).toEqual([[`${loaded('review')}${message}`]]);
});

it('a skill the model asks for while the skills are still loading arrives once they are loaded', async () => {
  const loading = deferred();
  await open(loading.promise);
  model().script(call('Skill', { skill: 'review' }), say('Done.'));
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [text('Go.')] });
  await expect.poll(() => session.allEvents.some(({ event }) => event === 'tool.call.started'), { timeout: TIMEOUTS.wait }).toBe(true);
  expect(model().requests()).toHaveLength(1);
  loading.resolve();
  await ended;
  expect(asked()).toEqual([['Go.'], [expect.stringContaining('# How to review')]]);
});

it('skills attached to a message travel with it as one message, which is undone as a whole', async () => {
  await open();
  await turn(() => session.rpc.promptWithSkills({ input: [text('   ')], skills: [{ name: 'review', args: ' src ' }, { name: 'security' }] }), say('Done.'));
  expect(await saved()).toMatchObject({ title: '/review src /security', lastPrompt: '/review src /security', titleKind: 'replaceable' });

  const attachments = [{ kind: 'file' as const, name: 'notes.txt', path: '/work/notes.txt' }];
  const sent = await turn(() => session.rpc.promptWithSkills({
    input: [text('Review this change.')], promptId: 'attached', skills: [{ name: 'review', args: 'src' }, { name: 'security' }],
    steerIfActive: true, clientMetadata: [{ draft: 1 }], attachments: attachments as never,
  }), say('Reviewed.'));
  expect(sent).toEqual({ prompt_id: 'attached', created_at: expect.stringMatching(/^\d{4}-/), state: 'running', steered: false });
  expect(asked().slice(1)).toEqual([[`${loaded('review', 'src')}${loaded('security')}Review this change.`]]);
  expect(announced().slice(2)).toMatchObject([
    { skillName: 'review', trigger: 'user-slash', skillArgs: 'src', skillPath: '/skills/review/SKILL.md', skillSource: 'user' },
    { skillName: 'security', trigger: 'user-slash' },
  ]);
  const { history } = await session.rpc.getContext({});
  const [review, security] = announced().slice(2).map(({ activationId }) => activationId);
  expect(history.find(({ id }) => id === 'attached')).toMatchObject({
    role: 'user',
    content: [
      { text: loaded('review', 'src'), meta: { activationId: review } },
      { text: loaded('security'), meta: { activationId: security } },
      text('Review this change.'),
    ],
    origin: {
      kind: 'user', clientMetadata: [{ draft: 1 }], attachments,
      skillActivations: [
        { activationId: review, skillName: 'review', skillArgs: 'src', skillPath: '/skills/review/SKILL.md', skillSource: 'user' },
        { activationId: security, skillName: 'security' },
      ],
    },
  });

  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  expect((await session.rpc.getContext({})).history.map(({ role }) => role)).toEqual(['user', 'assistant']);
  model().expectCacheBreak('the message was undone');
  const again = await turn(() => session.rpc.prompt({ input: [text('Something else.')], promptId: 'attached' }), say('Sure.'));
  expect(again).toEqual({ id: 'attached', acceptedAs: 'turn' });
  expect(asked().at(-1)).toEqual(['Something else.']);
});

it('while the model works, a skill joins the work at once or waits for the next turn, as the client asked', async () => {
  await open();
  const attach = (value: string, steerIfActive?: boolean) => session.rpc.promptWithSkills({ input: [text(value)], skills: [{ name: 'review' }], promptId: value, steerIfActive });
  const at = { created_at: expect.any(String) as string };
  await whileCommandRuns(async () => {
    expect(await attach('later')).toEqual({ ...at, prompt_id: 'later', state: 'queued', steered: false });
    expect(await attach('last', false)).toEqual({ ...at, prompt_id: 'last', state: 'queued', steered: false });
    expect(await attach('now', true)).toEqual({ ...at, prompt_id: 'now', state: 'running', steered: true });
    expect(await session.rpc.activateSkill({ name: 'commit', promptId: 'typed' })).toEqual({ ...at, prompt_id: 'typed', state: 'running', steered: true });
  }, say('Both.'), say('Later.'), say('Last.'));
  expect(asked()).toEqual([
    ['Start.'],
    [`${loaded('review')}now`, loaded('commit')],
    [`${loaded('review')}later`],
    [`${loaded('review')}last`],
  ]);

  await session.rpc.createGoal({ objective: 'Ship it.' });
  model().script(say('Working on it.'), held('on its own', say('Still at it.')), updateGoal('complete'), say('Shipped.'));
  await session.rpc.prompt({ input: [text('Ship it.')] });
  await model().hold('on its own').reached();
  expect(await attach('during the goal', true)).toMatchObject({ state: 'running', steered: true });
  await model().waitForRequest(7);
  await session.untilTurnEnd();
  expect(asked()[6]).toContain(`${loaded('review')}during the goal`);
});

it('the model loads the instructions of a skill by name, and learns why a skill cannot be used', async () => {
  await open();
  const load = (name: string, args?: string) => call('Skill', { skill: name, args });
  const copies = ['A', 'B'].map((project) => ({ skill: 'retired', path: `/work/${project}/retired/SKILL.md` }));
  const refused = [{ skill: 'missing' }, { skill: 'retired' }, { skill: 'Retired' }, ...copies, { skill: 'private' }, { skill: 'release' }, { skill: 'background' }];
  await turn(
    () => session.rpc.prompt({ input: [text('Go.')] }),
    ...refused.map((args) => call('Skill', args)), call('Skill', {}, { invalid: true }), load('rename', 'Tokenizer "Myths"'), load('manual', 'src/app.ts'), say('Done.'),
  );
  const steps = model().requests('main').slice(1).map((request) => [request.texts('tool').at(-1)!.split('\n').slice(0, 2).at(-1), ...request.userTextsSinceReply]);
  expect(steps.slice(0, 10)).toEqual([
    ['Skill "missing" not found in the current skill listing.'],
    ['Skill "retired" is disabled.'],
    ['Skill "Retired" is disabled.'],
    ['Skill "retired" is disabled.'],
    ['Skill "retired" is disabled.'],
    ['Skill "private" can only be triggered by the user (model invocation is disabled).'],
    ['Skill "release" is not an inline skill and cannot be invoked by the model in v1.'],
    ['Skill "background" is not an inline skill and cannot be invoked by the model in v1.'],
    [expect.stringContaining(`must have required property 'skill'`)],
    ['Skill "rename" loaded inline. Follow its instructions.', [
      'Skill tool loaded instructions for this request. Follow them.',
      '',
      '<skill-loaded name="rename" trigger="model-tool" source="user" dir="/skills/rename" args="Tokenizer &quot;Myths&quot;">',
      'Run "Tokenizer "Myths"" with "test-session".',
      '</skill-loaded>',
    ].join('\n')],
  ]);
  const manual = steps.at(-1)![1]!;
  expect(manual).toMatch(/dir="\/skills\/manual" args="src\/app\.ts">\nTool output exceeded 50000 characters; .*The first rule\..*The last rule\.\n\nARGUMENTS: src\/app\.ts\n<\/skill-loaded>$/s);
  expect(manual.length).toBeLessThan(10_000);
  expect(await savedAt(/^output_path: (.+)$/m.exec(manual)![1]!)).toBe(`${MANUAL}\n\nARGUMENTS: src/app.ts`);
  expect(JSON.stringify(model().requests('main').at(-1)!.body)).not.toMatch(/Only for the user|retired from/);
  expect(tracked()).toEqual([
    ...refused.map(({ skill }) => ['skill_invoked', skill, 'model-tool', 'error']),
    ['skill_invoked', 'rename', 'model-tool', 'ok'], ['skill_invoked', 'manual', 'model-tool', 'ok'],
  ]);
});

it('a rule for one skill asks the user before the model loads it, and leaves the others alone', async () => {
  await open(undefined, permissionRulesServices([{ decision: 'ask', scope: 'user', pattern: 'Skill(comm*)' }]));
  model().script(call('Skill', { skill: 'review' }), call('Skill', { skill: 'commit', args: 'src' }), say('Done.'));
  await session.rpc.prompt({ input: [text('Go.')] });
  const approval = await session.takeApprovalRequest();
  expect(model().requests('main').at(-1)!.userTextsSinceReply.join('\n')).toContain('# How to review');
  expect(session.allEvents.findLast(({ event }) => event === 'requestApproval')?.args).toMatchObject({
    toolName: 'Skill',
    action: 'Invoke skill commit',
    display: { kind: 'skill_call', skill_name: 'commit', args: 'src' },
  });
  approval.respond({ decision: 'rejected' });
  await session.untilTurnEnd();
  expect(JSON.stringify(model().requests('main').at(-1)!.body)).not.toContain('# How to commit');
});

it('a skill the model loads by name comes from the project of the skill that led to it', async () => {
  await open();
  const parent = (project: string) => ({ name: 'parent', path: `/work/${project}/parent/SKILL.md` });
  const load = (skill: string, project?: string) => call('Skill', { skill, path: project && `/work/${project}/${skill}/SKILL.md` });
  const lastChild = () => /child from (\w)/.exec(model().requests('main').at(-1)!.userTextsSinceReply.join('\n'))?.[1];
  const childFrom = async (act: () => Promise<unknown>, ...before: ScriptedStep[]) => {
    await turn(act, ...before, load('child'), say('Done.'));
    return lastChild();
  };
  const plain = () => session.rpc.prompt({ input: [text('Go.')] });
  const attach = (skills: { name: string }[], steerIfActive = false) => session.rpc.promptWithSkills({ input: [text('Go.')], skills, steerIfActive });

  expect(await childFrom(() => session.rpc.activateSkill(parent('B')))).toBe('B');
  expect(await childFrom(plain)).toBe('A');
  expect(await childFrom(() => attach([parent('B')]))).toBe('B');
  expect(await childFrom(() => attach([parent('B'), { name: 'review' }]))).toBe('A');
  expect(await childFrom(plain, load('parent', 'B'))).toBe('B');
  expect(await childFrom(plain, load('parent', 'A'), load('parent', 'B'), load('parent', 'B'))).toBe('A');

  await whileCommandRuns(() => attach([parent('B')]), say('Done.'), load('child'), say('Done.'));
  expect(lastChild()).toBe('B');
  await whileCommandRuns(() => attach([parent('B')], true), load('child'), say('Done.'));
  expect(lastChild()).toBe('B');
  await whileCommandRuns(async () => {
    await attach([parent('B')], true);
    await attach([parent('B'), { name: 'review' }], true);
  }, load('child'), say('Done.'));
  expect(lastChild()).toBe('A');
});
