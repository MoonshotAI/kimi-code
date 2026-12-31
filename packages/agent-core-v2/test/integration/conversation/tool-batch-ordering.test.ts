import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { createTestAgent, permissionModeServices, realHostServices, type AgentTestContext } from '../../harness/agent';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness/testkit';

interface OrderingFixtures extends TestkitAgentFixtures {
  agent: AgentTestContext & { readonly workDir: string };
}

const test = base.extend<OrderingFixtures>({
  ...testkitAgentFixtures(),
  agent: async ({ model }, use) => {
    const workDir = mkdtempSync(join(tmpdir(), 'tool-batch-ordering-'));
    const agent = Object.assign(
      createTestAgent({ cwd: workDir, model }, permissionModeServices('yolo'), await realHostServices()),
      { workDir },
    );
    try {
      agent.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          tool_use: true,
          thinking: false,
          maxContextSize: 1_000_000,
        },
      });
      await use(agent);
      verifyModelOnce(model);
    } finally {
      await agent.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  },
});

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

function toolOutput(agentRequests: ReturnType<TestkitAgentFixtures['model']['requests']>, index: number, toolCallId: string): string {
  const body = agentRequests[index]!.body as {
    readonly messages: ReadonlyArray<{
      readonly role: string;
      readonly tool_call_id?: string;
      readonly content?: string | ReadonlyArray<{ readonly type: string; readonly text?: string }>;
    }>;
  };
  const content = body.messages.find((message) => message.role === 'tool' && message.tool_call_id === toolCallId)?.content;
  if (typeof content === 'string') return content;
  return content?.map((part) => part.text ?? '').join('\n') ?? '';
}

test('runs a same-message Write before a foreground Bash that executes the new file', async ({ agent, model }) => {
  model.script(
    reply(
      call('Write', { path: 'hello.sh', content: '#!/bin/sh\necho batch-order-ok\n' }, { id: 'call_write' }),
      call('Bash', { command: 'sh hello.sh' }, { id: 'call_bash' }),
    ),
    say('done'),
  );

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Create hello.sh and run it.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(toolOutput(requests, 1, 'call_bash')).toContain('batch-order-ok');
});

test('applies same-message Edits to one file in output order before a Bash read', async ({ agent, model }) => {
  writeFileSync(join(agent.workDir, 'config.txt'), 'value=0\n');
  model.script(
    reply(
      call('Edit', { path: 'config.txt', old_string: 'value=0', new_string: 'value=1' }, { id: 'call_edit_1' }),
      call('Edit', { path: 'config.txt', old_string: 'value=1', new_string: 'value=2' }, { id: 'call_edit_2' }),
      call('Bash', { command: 'cat config.txt' }, { id: 'call_bash' }),
    ),
    say('done'),
  );

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Update config.txt twice and print it.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(toolOutput(requests, 1, 'call_edit_1')).toContain('Replaced 1 occurrence');
  expect(toolOutput(requests, 1, 'call_edit_2')).toContain('Replaced 1 occurrence');
  expect(toolOutput(requests, 1, 'call_bash')).toContain('value=2');
});

test('preserves UTF-8 BOM and CRLF bytes when editing the LF text returned by Read', async ({ agent, model }) => {
  const file = join(agent.workDir, 'sample.txt');
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  writeFileSync(file, Buffer.concat([bom, Buffer.from('alpha\r\nbeta\r\n')]));
  model.script(
    call('Read', { path: 'sample.txt' }, { id: 'call_read' }),
    call('Edit', { path: 'sample.txt', old_string: 'alpha\nbeta', new_string: 'one\ntwo' }, { id: 'call_edit' }),
    say('done'),
  );

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Read sample.txt and replace alpha and beta with one and two.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const requests = model.requests('main');
  expect(requests).toHaveLength(3);
  expect(toolOutput(requests, 1, 'call_read')).toBe('1\talpha\n2\tbeta');
  expect(toolOutput(requests, 2, 'call_edit')).toContain('Replaced 1 occurrence in sample.txt');
  expect(readFileSync(file)).toEqual(Buffer.concat([bom, Buffer.from('one\r\ntwo\r\n')]));
});

test.for([
  { outcome: 'edits an unchanged unique match', duplicate: false },
  { outcome: 'preserves a new duplicate', duplicate: true },
])('Edit after approval: $outcome', async ({ duplicate }, { agent, model }) => {
  await agent.rpc.setPermission({ mode: 'manual' });
  const file = join(agent.workDir, 'build.ini');
  const initial = '[release]\nworkers=2\n';
  const saved = initial + '[preview]\nworkers=2\n';
  writeFileSync(file, initial);
  model.script(
    call('Read', { path: 'build.ini' }, { id: 'read_build' }),
    call('Edit', { path: 'build.ini', old_string: 'workers=2', new_string: 'workers=4' }, { id: 'edit_build' }),
    say('Understood.'),
  );

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Set release workers to four.' }] });
  const approval = await agent.takeApprovalRequest();
  expect(toolOutput(model.requests('main'), 1, 'read_build')).toContain('workers=2');
  expect(readFileSync(file, 'utf8')).toBe(initial);
  if (duplicate) writeFileSync(file, saved);
  approval.respond({ decision: 'approved' });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const result = toolOutput(model.requests('main'), 2, 'edit_build');
  expect(readFileSync(file, 'utf8')).toBe(duplicate ? saved : '[release]\nworkers=4\n');
  expect(result).toContain(duplicate ? 'ERROR: Tool execution failed' : 'Replaced 1 occurrence');
});
