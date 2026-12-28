import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const START = 'Watch the harbor in the background.';
const ASK = 'Which boats came in?';
const WATCH = 'watch the harbor';

scenario(
  'lists the background command another terminal still runs before taking its session over, and leaves the command and the message alone when the user cancels',
  {
    onlyOn: ['tui', 'web'],
    reason:
      'kimi acp has no "Session in use" prompt to take a session over from. Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
  },
  async ({ product, model, workspace, secondTerminal }) => {
    model.script(
      bash({ command: 'while [ ! -f harbor.go ]; do sleep 0.1; done; echo seen > harbor.txt', description: WATCH, run_in_background: true }),
      say('Watching the harbor.'),
      say('Two boats came in.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the harbor.');

    await product.restart();
    await product.expectTranscript('Watching the harbor.');
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver({ keepsTasks: [WATCH] });
    await product.expectComposer(ASK);

    await workspace.write('harbor.go', '');
    await terminal.expectReply('Two boats came in.');
    await terminal.waitIdle();
    await workspace.expectFile('harbor.txt', 'seen\n');
    expect(model.requests('main'), '取消接管后，消息没有发出，只有对方的命令跑完后报告了一次').toHaveLength(3);
    expect(model.requests('main')[2]?.texts('user'), '报告里没有被取消的消息').not.toContain(ASK);
  },
);
