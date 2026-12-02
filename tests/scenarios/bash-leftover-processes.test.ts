import { execFileSync } from 'node:child_process';

import { bash, say } from '@moonshot-ai/testkit/model';
import { afterEach, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const stopsLeftovers = base.extend<ScenarioFixtures>(scenarioFixtures());
const keepsLeftovers = base.extend<ScenarioFixtures>(
  scenarioFixtures({ config: { extra: { task: { bash_keep_leftover_processes: true } } } }),
);

const LEAVE_SLEEPER = 'sh -c "echo pid:\\$\\$; exec sleep 300 >/dev/null 2>&1" &';

const started: number[] = [];

afterEach(() => {
  for (const pid of started.splice(0).filter(isRunning)) process.kill(pid, 'SIGKILL');
});

function isRunning(pid: number): boolean {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch {
    return false;
  }
}

function leftoverPid(output: unknown): number {
  const match = typeof output === 'string' ? /pid:(\d+)/.exec(output) : null;
  if (match === null) throw new Error(`Expected a pid in the Bash output: ${String(output)}`);
  const pid = Number(match[1]);
  started.push(pid);
  return pid;
}

stopsLeftovers.skipIf(process.platform === 'win32')(
  'a process a Bash command leaves running with & is stopped before the turn ends',
  async ({ kap, model }) => {
    const { id } = await kap.createSession();
    model.script(bash(LEAVE_SLEEPER), say('done'));

    await kap.prompt(id, 'start a sleeper');
    await kap.waitIdle(id);

    const [turn] = await kap.turns(id);
    const call = turn?.items.find((item) => item.type === 'tool_call' && item['name'] === 'Bash');
    expect(call).toMatchObject({ outcome: 'completed' });
    expect(isRunning(leftoverPid(call?.['output']))).toBe(false);
    const toolResult = model.request(1).view.messages.find((message) => message.role === 'tool');
    expect(toolResult?.text).toMatch(/Stopped \d+ leftover process(es)? still running after the command exited/);
    expect(toolResult?.text).toContain('run_in_background=true');
  },
  30_000,
);

keepsLeftovers.skipIf(process.platform === 'win32')(
  'with bash_keep_leftover_processes the process keeps running and the model is told nothing',
  async ({ kap, model }) => {
    const { id } = await kap.createSession();
    model.script(bash(LEAVE_SLEEPER), say('done'));

    await kap.prompt(id, 'start a sleeper');
    await kap.waitIdle(id);

    const [turn] = await kap.turns(id);
    const call = turn?.items.find((item) => item.type === 'tool_call' && item['name'] === 'Bash');
    expect(call).toMatchObject({ outcome: 'completed' });
    expect(isRunning(leftoverPid(call?.['output']))).toBe(true);
    const toolResult = model.request(1).view.messages.find((message) => message.role === 'tool');
    expect(toolResult?.text).not.toContain('leftover');
  },
  30_000,
);
