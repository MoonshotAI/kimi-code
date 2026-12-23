import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { agent as delegate, bash, call, edit, glob, read, say, write } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { normalizeAgentProfile, type AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import {
  openTestAgent,
  permissionModeServices,
  realHostServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const model = useTestkitModel();
const DENIED = ['Write', 'Edit', 'Bash'] as const;
const PROMPT = 'Handle the workspace task.';

let session: TestAgentContext | undefined;
let workDir: string | undefined;

afterEach(async () => {
  await session?.dispose();
  session = undefined;
  if (workDir !== undefined) await rm(workDir, { recursive: true, force: true });
  workDir = undefined;
});

async function openParent(
  profile?: Partial<AgentProfile> & { readonly name: string },
  permissionMode: 'manual' | 'auto' = 'auto',
): Promise<string> {
  workDir = await mkdtemp(join(tmpdir(), 'subagent-tool-boundary-'));
  execFileSync('git', ['init', '-q', workDir]);
  await writeFile(join(workDir, 'notes.txt'), 'original\n', 'utf8');
  session = await openTestAgent(
    { cwd: workDir, model: model() },
    permissionModeServices(permissionMode),
    await realHostServices(),
  );
  const profileName = profile?.name ?? 'agent';
  if (profile !== undefined) {
    session.get(IAgentProfileRegistry).register({
      sourceId: 'workspace',
      priority: 30,
      contribution: {
        profiles: [
          normalizeAgentProfile({
            description: profile.name,
            systemPrompt: () => 'Coordinate work within the configured tool boundary.',
            ...profile,
          }),
        ],
      },
    });
  }
  await session.get(IAgentLoopService).bindProfile({ profile: profileName, model: 'mock-model' });
  return workDir;
}

async function runTurn(): Promise<void> {
  await session!.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await session!.untilTurnEnd();
}

function delegatedRequests() {
  return model().requests().filter((request) => request.firstUserText !== PROMPT);
}

function approvalRequests(): unknown[] {
  return session!.allEvents.filter(({ event }) => event === 'requestApproval');
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

it('keeps disallowed parent tools out of Agent subagents and rejects forced calls before execution', async () => {
  const cwd = await openParent({ name: 'deny-writes', disallowedTools: [...DENIED] });
  model().script(
    write({ path: 'parent-write.txt', content: 'blocked\n' }, { invalid: true }),
    delegate({ description: 'Attempt writes', prompt: 'Attempt child writes', subagent_type: 'coder' }),
    say('Parent finished.'),
  );
  model().scriptFor(
    'Attempt child writes',
    write({ path: 'child-write.txt', content: 'blocked\n' }, { invalid: true }),
    edit({ path: 'notes.txt', old_string: 'original', new_string: 'changed' }, { invalid: true }),
    bash('touch child-bash.txt', { invalid: true }),
    say('Child finished.'),
  );

  await runTurn();

  const parentRequests = model().requests('main');
  const childRequests = model().requests().filter((request) => request.firstUserText.includes('Attempt child writes'));
  expect(parentRequests.length).toBeGreaterThan(0);
  expect(childRequests).toHaveLength(4);
  for (const request of [...parentRequests, ...childRequests]) {
    expect(request.tools).not.toEqual(expect.arrayContaining([...DENIED]));
  }
  expect(parentRequests.at(-1)!.texts('tool')[0]).toContain('Tool "Write" is disabled by the active tool policy');
  const childOutputs = childRequests.at(-1)!.texts('tool');
  for (const name of DENIED) {
    expect(childOutputs.join('\n')).toContain(`Tool "${name}" is disabled by the active tool policy`);
  }
  expect(approvalRequests()).toEqual([]);
  expect(await exists(join(cwd, 'parent-write.txt'))).toBe(false);
  expect(await exists(join(cwd, 'child-write.txt'))).toBe(false);
  expect(await exists(join(cwd, 'child-bash.txt'))).toBe(false);
  expect(await readFile(join(cwd, 'notes.txt'), 'utf8')).toBe('original\n');
});

it('keeps disallowed parent tools out of AgentSwarm subagents and rejects forced calls before execution', async () => {
  const cwd = await openParent({ name: 'deny-writes', disallowedTools: [...DENIED] });
  await session!.rpc.enterSwarm({ trigger: 'manual' });
  model().script(
    call('AgentSwarm', {
      description: 'Batch markers',
      subagent_type: 'coder',
      prompt_template: 'Create {{item}}',
      items: ['sample-alpha.txt', 'sample-beta.txt'],
    }),
    say('Swarm finished.'),
  );
  model().scriptFor(
    'Create sample-alpha.txt',
    write({ path: 'sample-alpha.txt', content: 'blocked\n' }, { invalid: true }),
    say('Alpha finished.'),
  );
  model().scriptFor(
    'Create sample-beta.txt',
    edit({ path: 'notes.txt', old_string: 'original', new_string: 'changed' }, { invalid: true }),
    bash('touch sample-beta.txt', { invalid: true }),
    say('Beta finished.'),
  );

  await runTurn();

  const childRequests = delegatedRequests();
  expect(childRequests).toHaveLength(5);
  for (const request of childRequests) {
    expect(request.tools).not.toEqual(expect.arrayContaining([...DENIED]));
  }
  const outputs = childRequests.flatMap((request) => request.texts('tool')).join('\n');
  for (const name of DENIED) {
    expect(outputs).toContain(`Tool "${name}" is disabled by the active tool policy`);
  }
  expect(approvalRequests()).toEqual([]);
  expect(await exists(join(cwd, 'sample-alpha.txt'))).toBe(false);
  expect(await exists(join(cwd, 'sample-beta.txt'))).toBe(false);
  expect(await readFile(join(cwd, 'notes.txt'), 'utf8')).toBe('original\n');
});

it('limits Agent and AgentSwarm subagents to the parent profile tools allowlist', async () => {
  const cwd = await openParent({
    name: 'allow-read-grep',
    tools: ['Read', 'Grep', 'Agent', 'AgentSwarm', 'mcp__docs__*'],
  });
  await session!.rpc.enterSwarm({ trigger: 'manual' });
  model().script(
    delegate({ description: 'Read notes', prompt: 'Inspect notes via Agent', subagent_type: 'coder' }),
    call('AgentSwarm', {
      description: 'Read batch',
      subagent_type: 'coder',
      prompt_template: 'Inspect {{item}}',
      items: ['notes.txt', 'extra.txt'],
    }),
    say('Parent finished.'),
  );
  model().scriptFor(
    'Inspect notes via Agent',
    write({ path: 'allowlist-bypass.txt', content: 'blocked\n' }, { invalid: true }),
    glob('*.txt', { invalid: true }),
    read('notes.txt'),
    say('Read via Agent.'),
  );
  model().scriptFor('Inspect notes.txt', read('notes.txt'), say('Read first.'));
  model().scriptFor('Inspect extra.txt', read('notes.txt'), say('Read second.'));

  await runTurn();

  const childRequests = delegatedRequests();
  expect(childRequests).toHaveLength(8);
  for (const request of childRequests) {
    expect(request.tools.toSorted()).toEqual(['Grep', 'Read']);
  }
  const agentChild = childRequests.filter((request) => request.firstUserText.includes('Inspect notes via Agent'));
  const outputs = agentChild.flatMap((request) => request.texts('tool'));
  expect(outputs[0]).toContain('Tool "Write" is disabled by the active tool policy');
  expect(outputs[1]).toContain('Tool "Glob" is disabled by the active tool policy');
  expect(outputs[2]).toContain('original');
  expect(approvalRequests()).toEqual([]);
  expect(await exists(join(cwd, 'allowlist-bypass.txt'))).toBe(false);
});

it('keeps default coder, explore, and plan subagents unchanged under an unrestricted parent', async () => {
  const cwd = await openParent(undefined, 'manual');
  model().script(
    delegate({ description: 'Write marker', prompt: 'Write allowed marker', subagent_type: 'coder' }),
    delegate({ description: 'Explore files', prompt: 'Explore workspace', subagent_type: 'explore' }),
    delegate({ description: 'Draft plan', prompt: 'Draft workspace plan', subagent_type: 'plan' }),
    say('Parent finished.'),
  );
  model().scriptFor(
    'Write allowed marker',
    write({ path: 'allowed-marker.txt', content: 'created\n' }),
    say('Marker written.'),
  );
  model().scriptFor('Explore workspace', say('Explored.'));
  model().scriptFor('Draft workspace plan', say('Planned.'));

  await runTurn();

  const coderTools = model().requests().find((request) => request.firstUserText.includes('Write allowed marker'))!.tools;
  const exploreTools = model().requests().find((request) => request.firstUserText.includes('Explore workspace'))!.tools;
  const planTools = model().requests().find((request) => request.firstUserText.includes('Draft workspace plan'))!.tools;
  expect(coderTools).toEqual(expect.arrayContaining([...DENIED]));
  expect(exploreTools).toContain('Bash');
  expect(exploreTools).not.toEqual(expect.arrayContaining(['Write', 'Edit']));
  expect(planTools).not.toEqual(expect.arrayContaining([...DENIED]));
  expect(planTools).toEqual(expect.arrayContaining(['Read', 'Grep', 'Glob']));
  expect(await readFile(join(cwd, 'allowed-marker.txt'), 'utf8')).toBe('created\n');
});

it('keeps the inherited tool boundary when resuming an evicted subagent', async () => {
  const cwd = await openParent({ name: 'deny-writes', disallowedTools: [...DENIED] });
  model().script(
    delegate({ description: 'First run', prompt: 'Start restricted child', subagent_type: 'coder' }),
    say('First turn done.'),
  );
  model().scriptFor('Start restricted child', say('Ready.'));

  await runTurn();

  const lifecycle = session!.get(IAgentLifecycleService);
  const childId = lifecycle.list().find((agent) => agent.agentId !== 'main')!.agentId;
  await lifecycle.remove(lifecycle.get(childId)!);

  model().script(
    delegate({ description: 'Resume child', prompt: 'Continue restricted child', resume: childId }),
    say('Second turn done.'),
  );
  model().scriptFor(
    'Start restricted child',
    write({ path: 'resumed-write.txt', content: 'blocked\n' }, { invalid: true }),
    say('Resumed.'),
  );

  await runTurn();

  const childRequests = delegatedRequests();
  expect(childRequests).toHaveLength(3);
  for (const request of childRequests) {
    expect(request.tools).not.toEqual(expect.arrayContaining([...DENIED]));
  }
  expect(childRequests.at(-1)!.texts('tool').at(-1)).toContain('Tool "Write" is disabled by the active tool policy');
  expect(await exists(join(cwd, 'resumed-write.txt'))).toBe(false);
});
