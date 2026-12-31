import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Check the harbor log.';
const START = 'Watch the harbor in the background.';
const ASK = 'Which boats came in?';
const WATCH = 'watch the harbor';

scenario(
  'leaves the background command another terminal still runs and keeps the draft when the user reloads instead of taking over',
  {
    serverMessagesCanBeHeld: true,
    onlyOn: ['web'],
    reason: 'Holding server push frames lets the window press Send into the occupied session before it turns read-only; TUI cancel is covered by cancelBusySend.',
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    model.script(
      say('Harbor log is clean.'),
      bash({ command: 'while [ ! -f harbor.go ]; do sleep 0.1; done; echo seen > harbor.txt', description: WATCH, run_in_background: true }),
      say('Watching the harbor.'),
      say('Two boats came in.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await idleSessionsReleased();

    await product.restart();
    await product.expectTranscript('Harbor log is clean.');
    await idleSessionsReleased();

    await product.holdServerMessages();
    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the harbor.');

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.releaseServerMessages();
    await product.reloadPage();
    await product.expectSessionInUse('Kimi Code CLI');
    await product.expectComposer(ASK);

    await workspace.write('harbor.go', '');
    await terminal.expectReply('Two boats came in.');
    await terminal.waitIdle();
    await workspace.expectFile('harbor.txt', 'seen\n');
    await terminal.exit();
    await product.expectComposer(ASK);

    expect(model.requests('main'), '放弃接管后窗口消息没有发出，只有对方的命令跑完后报告了一次').toHaveLength(4);
    expect(model.requests('main')[3]?.texts('user'), '报告里没有被放弃续发的窗口草稿').not.toContain(ASK);
  },
);
