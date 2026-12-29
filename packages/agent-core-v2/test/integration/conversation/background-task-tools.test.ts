import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, say, taskOutput, taskStop, type ModelRequest } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { IConfigService } from '#/app/config/config';
import { homeDirServices, openTestAgent, permissionModeServices, realHostServices } from '../../harness/agent';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function resultFor(request: ModelRequest, callId: string): string {
  const results = request.view.messages.filter(message => message.role === 'tool' && message.callId === callId);
  expect(results, callId).toHaveLength(1);
  return results[0]!.text;
}

function monitor(route: string) {
  const program = [
    "const fs = require('node:fs')",
    `fs.writeSync(1, '${route}-open\\n')`,
    `fs.writeFileSync('${route}.ready', 'ready')`,
    "const watcher = fs.watch('.', check)",
    "function check() { if (fs.existsSync('release.txt')) watcher.close(); }",
    "check()",
    `process.on('beforeExit', () => fs.writeFileSync('${route}.txt', 'arrived'))`,
  ].join('; ');
  return bash({ command: `node -e "${program}"`, description: `Watch the ${route} route`, run_in_background: true }, { id: route });
}

test('keeps live output, stop receipts and completion notifications with the selected background task', async ({ model, testHome }) => {
  const cwd = testHome.workspace;
  const agent = await openTestAgent({ cwd, model }, permissionModeServices('yolo'), await realHostServices());
  try {
    model.script(monitor('north'), monitor('south'), say('Monitoring both.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Monitor both routes.' }] });
    await agent.untilTurnEnd();
    const launched = model.requests('main').at(-1)!;
    const idFor = (route: string) => {
      const id = /^task_id: (\S+)$/m.exec(resultFor(launched, route))?.[1];
      if (!id) throw new Error(`No task ID for ${route}`);
      return id;
    };
    const north = idFor('north');
    const south = idFor('south');
    expect(north).not.toBe(south);
    for (const route of ['north', 'south']) {
      await expect.poll(() => existsSync(join(cwd, `${route}.ready`)), { timeout: TIMEOUTS.wait }).toBe(true);
    }

    model.script(
      call('TaskList', {}, { id: 'before' }),
      taskOutput(north, { id: 'live' }),
      taskStop({ task_id: north, reason: 'Route retired' }, { id: 'stop' }),
      taskOutput(north, { id: 'final' }),
      call('TaskList', {}, { id: 'after' }),
      held('listed', say('South remains active.')),
      held('completion', say('South finished.')),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'List the tasks, read the north log, stop north and check the result.' }] });
    const listed = await model.hold('listed').reached();
    model.hold('listed').release();
    await expect.poll(() => listed.state).toBe('finished');
    const requests = model.requests('main');
    expect(requests).toHaveLength(9);
    const result = (id: string) => resultFor(listed, id);
    const rows = result('before').split('\n---\n').map(row => row.split('\n'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('active_background_tasks: 2');
    for (const [id, route] of [[north, 'north'], [south, 'south']] as const) {
      expect(rows.find(row => row.includes(`task_id: ${id}`))).toEqual(expect.arrayContaining([
        `description: Watch the ${route} route`, 'status: running',
      ]));
    }
    const live = result('live');
    expect(live.split('\n')).toEqual(expect.arrayContaining([`task_id: ${north}`, 'status: running', 'retrieval_status: not_ready']));
    expect(live.match(/^\[new_output\](?: \(.*\))?\n([\s\S]*?)(?:\n\n\[still_running\]|$)/m)?.[1]?.trim()).toBe('north-open');

    const final = result('final');
    expect(final.split('\n')).toEqual(expect.arrayContaining([`task_id: ${north}`, 'status: killed', 'retrieval_status: success']));
    expect(final.match(/^\[old_output\](?: \(.*\))?\n([\s\S]*?)(?:\n\n\[new_output\]|$)/m)?.[1]?.trim()).toBe('north-open');
    expect(final).toContain('[new_output] (no new output since last check)');
    expect(result('stop').split('\n')).toEqual(expect.arrayContaining([`task_id: ${north}`, 'status: killed', 'reason: Route retired']));
    expect(requests.flatMap(request => request.userTextsSinceReply).filter(text => text.includes(`task:${north}:killed`))).toHaveLength(1);
    const remaining = result('after').split('\n');
    expect(remaining).toEqual(expect.arrayContaining(['active_background_tasks: 1', `task_id: ${south}`, 'status: running']));
    expect(remaining).not.toContain(`task_id: ${north}`);

    await writeFile(join(cwd, 'release.txt'), '');
    const completion = await model.hold('completion').reached();
    model.hold('completion').release();
    await expect.poll(() => completion.state).toBe('finished');
    expect(model.requests('main')).toHaveLength(10);
    expect(completion.userTextsSinceReply.join('\n')).toContain(`task:${south}:completed`);
    expect(await readFile(join(cwd, 'south.txt'), 'utf8')).toBe('arrived');
    expect(existsSync(join(cwd, 'north.txt'))).toBe(false);
  } finally {
    await agent.dispose();
  }
});

test('a foreground timeout inherited from background stops the command and leaves no active task', async ({ model, testHome }) => {
  const cwd = testHome.workspace;
  const agent = await openTestAgent({ cwd, model }, homeDirServices(testHome.dataDir), permissionModeServices('yolo'), await realHostServices());
  try {
    await agent.get(IConfigService).set('background', { bashAutoBackgroundOnTimeout: false });
    model.script(
      bash({ command: 'sleep 30', timeout: 1 }, { id: 'wait' }),
      call('TaskList', {}, { id: 'remaining' }),
      say('The report stopped.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Wait, then list the remaining tasks.' }] });
    await agent.untilTurnEnd();
    const requests = model.requests('main');
    expect(requests[0]!.view.tools.find(tool => tool.name === 'Bash')).toMatchObject({
      description: expect.stringContaining('hits its timeout is killed'),
      parameters: { properties: { timeout: { description: expect.stringContaining('hits its timeout is killed') } } },
    });
    expect(resultFor(requests[1]!, 'wait')).toContain('Command killed by timeout (1s)');
    expect(resultFor(requests[2]!, 'remaining').split('\n')).toContain('active_background_tasks: 0');
  } finally {
    await agent.dispose();
  }
});

test('after a restart the model can still list how each background task ended', async ({ model, testHome }) => {
  const cwd = testHome.workspace;
  const agent = await openTestAgent({ cwd, model }, permissionModeServices('yolo'), await realHostServices());
  try {
    model.script(monitor('north'), monitor('south'), say('Monitoring both.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Monitor both routes.' }] });
    await agent.untilTurnEnd();
    const launched = model.requests('main').at(-1)!;
    const [north, south] = ['north', 'south'].map(route => /^task_id: (\S+)$/m.exec(resultFor(launched, route))![1]!);
    model.script(taskStop({ task_id: north!, reason: 'Route retired' }), say('North is stopped.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Stop north.' }] });
    await agent.untilTurnEnd();

    const resumed = await agent.resumeFromWire();
    try {
      model.script(
        call('TaskList', { active_only: false }, { id: 'all' }),
        call('TaskList', {}, { id: 'active' }),
        held('listed', say('One stopped, one lost.')),
      );
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'What happened to the monitors?' }] });
      const listed = await model.hold('listed').reached();
      model.hold('listed').release();
      await expect.poll(() => listed.state).toBe('finished');
      const rows = resultFor(listed, 'all').split('\n---\n').map(row => row.split('\n'));
      expect(rows).toHaveLength(2);
      expect(rows.find(row => row.includes(`task_id: ${north}`))).toEqual(expect.arrayContaining(['status: killed', 'stop_reason: Route retired']));
      expect(rows.find(row => row.includes(`task_id: ${south}`))).toContain('status: lost');
      expect(resultFor(listed, 'active')).toContain('No background tasks found.');
    } finally {
      await resumed.dispose();
    }
  } finally {
    await agent.dispose();
  }
});

