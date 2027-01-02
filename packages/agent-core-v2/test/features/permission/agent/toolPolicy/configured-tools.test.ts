import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { edit, read, say, write } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { IConfigService } from '#/app/config/config';
import { openTestAgent, permissionModeServices, realHostServices } from '../../../../harness/agent';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test.for([
  { name: 'Write', reason: 'explicitly disabled', attempt: write({ path: 'copy.txt', content: 'copy\n' }, { invalid: true }) },
  { name: 'Edit', reason: 'not listed', attempt: edit({ path: 'notes.txt', old_string: 'Pier', new_string: 'Gate' }, { invalid: true }) },
])('rejects $name ($reason) even when the model calls it directly', async ({ name, attempt }, { model, testHome }) => {
  const cwd = testHome.workspace;
  const notes = join(cwd, 'notes.txt');
  const original = 'The meeting is at Pier 14.\n';
  await writeFile(notes, original);
  const agent = await openTestAgent({ cwd, model }, permissionModeServices('yolo'), await realHostServices());
  try {
    await agent.get(IConfigService).set('tools', { enabled: ['Read', 'Write'], disabled: ['Write'] });
    model.script(read('notes.txt'), attempt, say('Done.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Read and update the meeting notes.' }] });
    await agent.untilTurnEnd();
    const requests = model.requests('main');
    expect(requests).toHaveLength(3);
    for (const request of requests) expect(request.tools).toEqual(['Read']);
    expect(requests[1]?.texts('tool').at(-1)).toContain(original.trim());
    expect(requests[2]?.texts('tool').at(-1)).toContain(`Tool "${name}" is disabled by the active tool policy`);
    expect(await readdir(cwd)).not.toContain('copy.txt');
    expect(await readFile(notes, 'utf8')).toBe(original);
  } finally {
    await agent.dispose();
  }
});
