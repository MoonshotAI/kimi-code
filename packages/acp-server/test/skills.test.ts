import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import type { SkillSummary } from '@moonshot-ai/agent-core-v2';

import { ACP_BUILTIN_SLASH_COMMANDS } from '../src/builtin-commands';
import { buildAcpSkillSlashCommands } from '../src/slash';
import { createTestClient, type TestClient } from './_helpers/acpClient';
import { solidPngBase64 } from './_helpers/png';

interface AvailableCommand {
  readonly name: string;
  readonly description?: string;
  readonly input?: { readonly hint?: string } | null;
}

function commandsOf(notification: unknown): readonly AvailableCommand[] {
  const params = (notification as { params?: { update?: { availableCommands?: unknown } } })
    .params;
  return (params?.update?.availableCommands ?? []) as readonly AvailableCommand[];
}

function skill(name: string, overrides: Partial<SkillSummary> = {}): SkillSummary {
  return {
    name,
    description: `desc for ${name}`,
    path: `/skills/${name}/SKILL.md`,
    source: 'project',
    ...overrides,
  };
}

describe('buildAcpSkillSlashCommands', () => {
  it('prefixes non-builtin skills with `skill:` and keeps builtin/sub-skill names bare', () => {
    const { commands, commandMap } = buildAcpSkillSlashCommands([
      skill('workspace-one'),
      skill('engine-one', { source: 'builtin' }),
      skill('nested', { isSubSkill: true }),
    ]);

    expect(commands.map((command) => command.name)).toEqual([
      'engine-one',
      'nested',
      'skill:workspace-one',
    ]);
    expect(commandMap.get('skill:workspace-one')).toBe('workspace-one');
    expect(commandMap.get('engine-one')).toBe('engine-one');
  });

  it('asks for input only for skills that read arguments', () => {
    const { commands } = buildAcpSkillSlashCommands([
      skill('named', { argumentNames: ['target', 'mode'] }),
      skill('free-text', { argumentNames: [] }),
      skill('plain'),
    ]);

    expect(commands.map(({ name, input }) => [name, input])).toEqual([
      ['skill:free-text', { hint: '<arguments>' }],
      ['skill:named', { hint: '<target> <mode>' }],
      ['skill:plain', undefined],
    ]);
  });

  it('filters out skills the user cannot activate', () => {
    const { commands } = buildAcpSkillSlashCommands([
      skill('reference-only', { type: 'reference' }),
      skill('flow-one', { type: 'flow' }),
      skill('inline-one'),
    ]);

    expect(commands.map((command) => command.name)).toEqual(['skill:flow-one', 'skill:inline-one']);
  });

  it('filters out skills restricted to specific client scopes', () => {
    const { commands, commandMap } = buildAcpSkillSlashCommands([
      skill('tui-only', { source: 'builtin', scopes: ['tui'] }),
      skill('web-only', { source: 'builtin', scopes: ['web'] }),
      skill('unrestricted', { source: 'builtin' }),
    ]);

    expect(commands.map((command) => command.name)).toEqual(['unrestricted']);
    expect(commandMap.has('tui-only')).toBe(false);
    expect(commandMap.has('web-only')).toBe(false);
  });

  it('drops skills whose command name collides with an ACP builtin', () => {
    const { commands, commandMap } = buildAcpSkillSlashCommands([
      skill('compact', { source: 'builtin' }),
      skill('help'),
    ]);

    expect(commands.map((command) => command.name)).toEqual(['skill:help']);
    expect(commandMap.has('compact')).toBe(false);
  });
});

describe('acp-server skills / available commands', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async (context) => {
    if (client !== undefined) {
      await context.expect.soft(client.waitForLoadCommands()).resolves.toBeUndefined();
      await client.close();
      client = undefined;
    }
    if (model !== undefined) {
      const current = model;
      model = undefined;
      try {
        current.verify();
      } finally {
        await current.close();
      }
    }
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-skills-'));
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  async function bootWithFixtureSkill(capabilities?: readonly string[]): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-skills-turn-'));
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model, { type: 'openai', capabilities }), promptPrediction: { enabled: false } });
    await mkdir(join(homeDir, '.kimi-code', 'skills', 'acp-fixture'), { recursive: true });
    await writeFile(
      join(homeDir, '.kimi-code', 'skills', 'acp-fixture', 'SKILL.md'),
      '---\nname: acp-fixture\ndescription: ACP fixture skill\n---\n\n' +
        '# ACP Fixture\n\nAlways answer with the word FIXTURE.\n',
    );
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  async function bootWithLaunchOptions(launch: {
    skillDirs?: string[];
    agentFiles?: string[];
    agentProfile?: string;
  }): Promise<TestClient> {
    client = await createTestClient({ homeDir: homeDir!, ...launch });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  async function newSession(c: TestClient): Promise<string> {
    const created = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
    };
    await c.waitForSessionUpdate('available_commands_update', 10_000);
    return created.sessionId;
  }

  it('session/new pushes builtins first, then the session skills', async () => {
    const c = await boot();
    await c.send('session/new', { cwd: homeDir, mcpServers: [] });

    const notification = await c.waitForSessionUpdate('available_commands_update', 10_000);
    const commands = commandsOf(notification);
    expect(commands.slice(0, ACP_BUILTIN_SLASH_COMMANDS.length).map((command) => command.name))
      .toEqual(ACP_BUILTIN_SLASH_COMMANDS.map((command) => command.name));
    expect(commands.length).toBeGreaterThan(ACP_BUILTIN_SLASH_COMMANDS.length);
    expect(commands.some((command) => command.name === 'write-goal')).toBe(true);
    const compact = commands.find((command) => command.name === 'compact');
    expect(compact?.input?.hint).toBe('<optional custom summarization instructions>');
  }, 30_000);

  it('pushes available_commands_update only after the session/new response settles', async () => {
    const c = await boot();
    await c.send('session/new', { cwd: homeDir, mcpServers: [] });
    await c.waitForSessionUpdate('available_commands_update', 10_000);

    const responseIndex = c.received.findIndex(
      (m) => (m.result as { sessionId?: string } | undefined)?.sessionId !== undefined,
    );
    const notificationIndex = c.received.findIndex((m) => {
      const update = (m.params as { update?: { sessionUpdate?: string } } | undefined)?.update;
      return m.method === 'session/update' && update?.sessionUpdate === 'available_commands_update';
    });
    expect(responseIndex).toBeGreaterThanOrEqual(0);
    expect(notificationIndex).toBeGreaterThan(responseIndex);
  }, 30_000);

  it('advertises a workspace skill as `skill:<name>` with its description', async () => {
    const c = await bootWithFixtureSkill();
    await c.send('session/new', { cwd: homeDir, mcpServers: [] });

    const notification = await c.waitForSessionUpdate('available_commands_update', 10_000);
    const commands = commandsOf(notification);
    const fixture = commands.find((command) => command.name === 'skill:acp-fixture');
    expect(fixture?.description).toBe('ACP fixture skill');
  }, 30_000);

  it('tells the editor which skills take arguments', async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-skills-'));
    const add = async (name: string, header: string, body: string): Promise<void> => {
      const dir = join(homeDir!, '.kimi-code', 'skills', name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name}\n${header}---\n\n${body}\n`,
      );
    };
    await add('named', 'arguments: target mode\n', 'Fix $target in $mode mode.');
    await add('free-text', '', 'Review this: $ARGUMENTS');
    await add('positional', '', 'Compare $0 with $1.');
    await add('plain', '', 'Print the project status.');
    const c = await createTestClient({ homeDir });
    client = c;
    await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await c.send('session/new', { cwd: homeDir, mcpServers: [] });

    const commands = commandsOf(await c.waitForSessionUpdate('available_commands_update', 10_000));
    const inputOf = (name: string): unknown =>
      commands.find((command) => command.name === `skill:${name}`)?.input;
    expect(inputOf('named')).toEqual({ hint: '<target> <mode>' });
    expect(inputOf('free-text')).toEqual({ hint: '<arguments>' });
    expect(inputOf('positional')).toEqual({ hint: '<arguments>' });
    expect(commands.map((command) => command.name)).toContain('skill:plain');
    expect(inputOf('plain')).toBeUndefined();
  }, 30_000);

  it('offers the skills of the directories given at launch instead of the discovered ones', async () => {
    const launchedElsewhere = await bootWithFixtureSkill();
    await launchedElsewhere.close();
    const teamSkills = join(homeDir!, 'team-skills');
    await mkdir(join(teamSkills, 'team-review'), { recursive: true });
    await writeFile(
      join(teamSkills, 'team-review', 'SKILL.md'),
      '---\nname: team-review\ndescription: Team review skill\n---\n\nReview it.\n',
    );
    const c = await bootWithLaunchOptions({ skillDirs: [teamSkills] });
    await c.send('session/new', { cwd: homeDir, mcpServers: [] });

    const names = commandsOf(await c.waitForSessionUpdate('available_commands_update', 10_000)).map(
      (command) => command.name,
    );
    expect(names).toContain('skill:team-review');
    expect(names).not.toContain('skill:acp-fixture');
  }, 30_000);

  it('starts new sessions with the agent file given at launch', async () => {
    const launchedElsewhere = await bootWithFixtureSkill();
    await launchedElsewhere.close();
    const agentFile = join(homeDir!, 'reviewer.md');
    await writeFile(
      agentFile,
      '---\nname: reviewer\ndescription: Review changes\n---\nYou only review changes.\n',
    );
    const c = await bootWithLaunchOptions({ agentFiles: [agentFile], agentProfile: 'reviewer' });
    model!.script(say('reviewed'));
    const sessionId = await newSession(c);
    await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });

    expect(model!.requests()[0]?.rawBody).toContain('You only review changes.');
  }, 30_000);

  it('says why a session cannot start with the agent given at launch', async () => {
    const launchedElsewhere = await bootWithFixtureSkill();
    await launchedElsewhere.close();
    const c = await bootWithLaunchOptions({ agentProfile: 'missing-agent' });

    await expect(c.send('session/new', { cwd: homeDir, mcpServers: [] })).rejects.toThrow(
      /Cannot start a session with agent \\"missing-agent\\"/,
    );
  }, 30_000);

  it('/skill:acp-fixture activates the skill and drives a normal turn', async () => {
    const c = await bootWithFixtureSkill();
    model!.script(say('FIXTURE'));
    const sessionId = await newSession(c);

    const promptPromise = c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/skill:acp-fixture some args' }],
    });

    const chunk = await c.waitForSessionUpdate('agent_message_chunk', 10_000);
    expect(
      (chunk.params as { update?: { content?: { text?: string } } }).update?.content?.text,
    ).toContain('FIXTURE');

    const result = (await promptPromise) as { stopReason: string };
    expect(result.stopReason).toBe('end_turn');
    expect(model!.requests().length).toBe(1);

    const history = model!.requests()[0]?.rawBody;
    expect(history).toContain('skill-loaded');
    expect(history).toContain('Always answer with the word FIXTURE');
    expect(history).toContain('ARGUMENTS: some args');
    expect(history).not.toContain('/skill:acp-fixture');
  }, 30_000);

  it('sends the images, files and text that follow a skill command to the model with the skill', async () => {
    const c = await bootWithFixtureSkill(['image_in']);
    model!.script(say('FIXTURE'));
    const sessionId = await newSession(c);
    const images = [solidPngBase64(16, 16), solidPngBase64(24, 24)];

    await c.send('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: '/skill:acp-fixture ' },
        { type: 'image', data: images[0], mimeType: 'image/png' },
        { type: 'text', text: ' ' },
        { type: 'image', data: images[1], mimeType: 'image/png' },
        { type: 'resource', resource: { uri: 'file:///notes.md', text: 'the attached notes' } },
        { type: 'text', text: 'compare the two pictures' },
      ],
    });

    const sent = model!.requests()[0]!.rawBody;
    expect(sent).toContain('Always answer with the word FIXTURE');
    expect(sent.match(/data:image\/png;base64,/g)).toHaveLength(2);
    expect(sent).toContain('the attached notes');
    expect(sent).toContain('compare the two pictures');
  }, 30_000);

  it('a builtin-source skill activates through its bare command name', async () => {
    const c = await bootWithFixtureSkill();
    model!.script(say('goal noted'));
    const sessionId = await newSession(c);

    const result = (await c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/write-goal ship it' }],
    })) as { stopReason: string };
    expect(result.stopReason).toBe('end_turn');
    expect(model!.requests().length).toBe(1);

    const history = model!.requests()[0]?.rawBody;
    expect(history).toContain('skill-loaded');
    expect(history).toContain('write-goal');
  }, 30_000);

  it('an unknown slash command is answered locally and never reaches the model', async () => {
    const c = await bootWithFixtureSkill();
    const sessionId = await newSession(c);

    const before = c.sessionUpdates().length;
    const result = (await c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/no-such-skill hi' }],
    })) as { stopReason: string };
    expect(result.stopReason).toBe('end_turn');

    expect(model!.requests().length).toBe(0);
    type Update = { sessionUpdate?: string; content?: { text?: string } };
    const chunk = c
      .sessionUpdates()
      .slice(before)
      .map((m) => (m.params as { update?: Update }).update)
      .find((u) => u?.sessionUpdate === 'agent_message_chunk');
    expect(chunk?.content?.text).toBe(
      'Unknown ACP command: /no-such-skill. Use /help to see available commands.',
    );
  }, 30_000);

  it('/help includes dynamically advertised skills', async () => {
    const c = await bootWithFixtureSkill();
    const sessionId = await newSession(c);

    await c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/help' }],
    });

    const help = c
      .sessionUpdates()
      .map((m) => (m.params as { update?: { sessionUpdate?: string; content?: { text?: string } } }).update)
      .find((update) => update?.sessionUpdate === 'agent_message_chunk')?.content?.text;
    expect(help).toContain('/skill:acp-fixture — ACP fixture skill');
  }, 30_000);

  it('supports a host-provided skill alias in the advertised palette', async () => {
    const c = await bootWithFixtureSkill();
    const alias = 'fixture-alias';
    const aliasCommand = { name: alias, description: 'Activate the fixture skill' };
    await c.close();
    const aliasClient = await createTestClient({
      homeDir: homeDir!,
      slashCommands: {
        commands: [aliasCommand],
        skillCommandMap: new Map([[alias, 'acp-fixture']]),
      },
    });
    client = aliasClient;
    await aliasClient.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    model!.script(say('ALIAS'));
    const sessionId = await newSession(aliasClient);

    const result = (await aliasClient.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/fixture-alias extra args' }],
    })) as { stopReason: string };
    expect(result.stopReason).toBe('end_turn');
    expect(model!.requests()[0]?.rawBody).toContain(
      'acp-fixture',
    );
  }, 30_000);

  it('replays a sub-skill on session/load under the command name the session advertises', async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-skills-sub-'));
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model, { type: 'openai' }), promptPrediction: { enabled: false } });
    const bundle = join(homeDir, '.kimi-code', 'skills', 'bundle');
    await mkdir(join(bundle, 'child'), { recursive: true });
    await writeFile(
      join(bundle, 'SKILL.md'),
      '---\nname: bundle\ndescription: Bundle skill\nhas-sub-skill: true\n---\n\nBundle body.\n',
    );
    await writeFile(
      join(bundle, 'child', 'SKILL.md'),
      '---\nname: child\ndescription: Child skill\n---\n\nAlways answer with the word CHILD.\n',
    );
    const c = await createTestClient({ homeDir });
    client = c;
    await c.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    model.script(say('CHILD'));
    const sessionId = await newSession(c);

    const result = (await c.send('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/bundle.child some args' }],
    })) as { stopReason: string };
    expect(result.stopReason).toBe('end_turn');
    expect(model.requests()[0]?.rawBody).toContain('Always answer with the word CHILD');

    const beforeLoad = c.sessionUpdates().length;
    await c.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] });
    const replayedUserTexts = c
      .sessionUpdates()
      .slice(beforeLoad)
      .map((m) => (m.params as { update?: { sessionUpdate?: string; content?: { text?: string } } }).update)
      .flatMap((update) => (update?.sessionUpdate === 'user_message_chunk' ? [update.content?.text] : []));

    expect(replayedUserTexts).toEqual(['/bundle.child some args']);
  }, 30_000);
});
