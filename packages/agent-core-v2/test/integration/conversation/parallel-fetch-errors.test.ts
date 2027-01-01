import type { ServerResponse } from 'node:http';

import { createTestHome, startHttpFixture, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { batch, call, say, type ModelRequest } from '@moonshot-ai/testkit/model';
import { expect, it, vi } from 'vitest';

import { HostFileSystem } from '#/index';
import {
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  openTestAgent,
  permissionModeServices,
  taskServices,
  useTestkitModel,
} from '../../harness';

const model = useTestkitModel();

function result(request: ModelRequest, callId: string): string {
  const messages = request.view.messages.filter(message => message.role === 'tool' && message.callId === callId);
  if (messages.length !== 1) throw new Error(`Expected one tool result for ${callId}`);
  return messages[0]!.text;
}

it('reads back each long FetchURL error when the second request fails first', async ({ onTestFinished }) => {
  const home = await createTestHome('fetch-errors');
  onTestFinished(() => home.remove());
  const agent = await openTestAgent(
    homeDirServices(home.dataDir),
    hostEnvironmentServices(home.home),
    taskServices(),
    execEnvServices({ hostFs: new HostFileSystem() }),
    permissionModeServices('yolo'),
    { model: model(), cwd: home.workspace },
  );
  onTestFinished(() => agent.dispose());

  const pending = new Map<string, ServerResponse>();
  const server = await startHttpFixture((req, res) => {
    pending.set(req.url!, res);
  });
  onTestFinished(() => server.close());
  const pages = [
    { id: 'guide', path: '/guide', reason: 'Move to the v2 endpoint.' },
    { id: 'catalog', path: '/catalog', reason: 'Use the regional mirror.' },
  ] as const;
  const fail = (page: typeof pages[number]) => {
    pending.get(page.path)!.writeHead(502, { 'Content-Type': 'text/plain' })
      .end(['Upstream failed.\n'.repeat(105), page.reason, 'Try again later.\n'.repeat(90)].join('\n'));
  };
  model().script(
    batch(...pages.map(page => call('FetchURL', { url: server.origin + page.path }, { id: page.id }))),
    request => batch(...pages.toReversed().map(page => {
      const path = /^output_path: (.+)$/m.exec(result(request, page.id))?.[1];
      if (!path) throw new Error(`Missing output_path for ${page.path}`);
      return call('Read', { path }, { id: 'read-' + page.id });
    })),
    say('Found both causes.'),
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Check why the two pages failed.' }] });
  await vi.waitFor(() => expect(new Set(pending.keys())).toEqual(new Set(pages.map(page => page.path))), { timeout: TIMEOUTS.wait });
  const completed = agent.once('tool.result');
  fail(pages[1]);
  await completed;
  fail(pages[0]);
  expect(await agent.untilTurnEnd()).toContainEqual(
    expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
  );

  const request = model().requests('main').at(-1)!;
  const calls = request.view.messages.flatMap(message => message.calls);
  for (const page of pages) {
    const fetch = calls.find(c => c.id === page.id && c.name === 'FetchURL')!;
    expect(JSON.parse(fetch.arguments)).toMatchObject({ url: server.origin + page.path });
    const preview = result(request, page.id);
    expect(preview).toContain('HTTP 502');
    for (const source of pages) expect(preview).not.toContain(source.reason);
    const body = result(request, 'read-' + page.id);
    expect(pages.filter(source => body.includes(source.reason)).map(source => source.path)).toEqual([page.path]);
  }
});
