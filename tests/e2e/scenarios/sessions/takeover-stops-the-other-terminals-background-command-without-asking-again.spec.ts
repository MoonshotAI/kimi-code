import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Light the kiln.';
const START = 'Watch the kiln in the background.';
const ASK = 'Is it hot enough?';
const WATCH = 'watch the kiln';

scenario(
  'stops the background command another terminal still runs without asking a second time, takes the session over and sends the message once',
  {
    onlyOn: ['tui'],
    reason: 'The terminal UI lists the running background tasks in its single occupied prompt; the Web window takes over from its live read-only banner below.',
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    model.script(
      say('The kiln is lit.'),
      bash({ command: 'while [ ! -f kiln.go ]; do sleep 0.1; done; echo hot > kiln.txt', description: WATCH, run_in_background: true }),
      say('Watching the kiln.'),
      say('Not yet.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await product.restart();
    await product.expectTranscript('The kiln is lit.');
    await idleSessionsReleased();
    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the kiln.');

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.takeOver(WATCH);
    await workspace.write('kiln.go', '');
    await product.waitIdle();
    await product.expectReply('Not yet.');
    await workspace.expectMissing('kiln.txt');
    await terminal.exit();

    const requests = model.requests('main');
    expect(requests, '接管一次就发出，没有二次确认也没有额外请求').toHaveLength(4);
    expect(requests[3]?.texts('user').filter((text) => text === FIRST || text === START || text === ASK), '接管后的请求带着原来的提问和这条消息，各一次').toEqual([FIRST, START, ASK]);
    expect(requests[3]?.texts('assistant'), '接管后的请求带着终端里的回答').toContain('Watching the kiln.');
  },
);

scenario(
  'turns the window read-only when the terminal starts a background command and stops it on banner takeover without asking again',
  {
    onlyOn: ['web'],
    reason: 'Desktop shares the read-only dock; Web opens the CLI session directly without importing it first.',
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    model.script(
      say('The kiln is lit.'),
      bash({ command: 'while [ ! -f kiln.go ]; do sleep 0.1; done; echo hot > kiln.txt', description: WATCH, run_in_background: true }),
      say('Watching the kiln.'),
      say('Not yet.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await product.restart();
    await product.expectTranscript('The kiln is lit.');
    await idleSessionsReleased();
    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the kiln.');

    await product.expectSessionInUse('Kimi Code CLI');
    await product.takeOverHere();
    await product.send(ASK);
    await workspace.write('kiln.go', '');
    await product.waitIdle();
    await product.expectReply('Not yet.');
    await workspace.expectMissing('kiln.txt');
    await terminal.exit();

    const requests = model.requests('main');
    expect(requests, '横幅接管没有二次确认，停掉后台命令后消息只发一次').toHaveLength(4);
    expect(requests[3]?.texts('user').filter((text) => text === FIRST || text === START || text === ASK), '接管后的请求带着原来的提问和这条消息，各一次').toEqual([FIRST, START, ASK]);
    expect(requests[3]?.texts('assistant'), '接管后的请求带着终端里的回答').toContain('Watching the kiln.');
  },
);
