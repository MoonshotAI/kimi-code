import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Check the harbor log.';
const START = 'Watch the harbor in the background.';
const ASK = 'Which boats came in?';
const WATCH = 'watch the harbor';

scenario(
  'leaves the background command another terminal still runs and keeps the message in the input when the user cancels the in-use prompt',
  {
    onlyOn: ['web'],
    reason:
      'cancelBusySend() is a window interaction, and Desktop hides sessions that kimi in a terminal creates until the user imports them.',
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

    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the harbor.');

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.cancelBusySend();
    await product.expectComposer(ASK);

    await workspace.write('harbor.go', '');
    await terminal.expectReply('Two boats came in.');
    await terminal.waitIdle();
    await workspace.expectFile('harbor.txt', 'seen\n');
    expect(model.requests('main'), '取消接管后，消息没有发出，只有对方的命令跑完后报告了一次').toHaveLength(4);
    expect(model.requests('main')[3]?.texts('user'), '报告里没有被取消的消息').not.toContain(ASK);
  },
);
