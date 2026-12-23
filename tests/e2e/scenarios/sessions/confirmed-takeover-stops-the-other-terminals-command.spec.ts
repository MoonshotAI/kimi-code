import { bash, say } from '@moonshot-ai/testkit/model';

import { answerStoppedTaskReports, expect, scenario } from '../../support/scenario';

const FIRST = 'Light the kiln.';
const START = 'Watch the kiln in the background.';
const ASK = 'Is it hot enough?';
const WATCH = 'watch the kiln';

scenario(
  'asks before it stops the background command another terminal still runs, then stops it, takes the session over and sends the message once',
  {
    onlyOn: ['tui', 'web'],
    reason:
      'kimi acp has no "Session in use" prompt to take a session over from. Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    answerStoppedTaskReports(model);
    model.script(
      say('The kiln is lit.'),
      bash({ command: 'while [ ! -f kiln.go ]; do sleep 0.1; done; echo hot > kiln.txt', description: WATCH, run_in_background: true }),
      say('Watching the kiln.'),
      say('Not yet.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.restart();
    await product.expectTranscript('The kiln is lit.');
    await idleSessionsReleased();
    await terminal.send(START);
    await terminal.approve();
    await terminal.waitIdle();
    await terminal.expectReply('Watching the kiln.');

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver({ stopsTasks: [WATCH] });
    await workspace.write('kiln.go', '');
    await product.waitIdle();
    await product.expectReply('Not yet.');
    await workspace.expectMissing('kiln.txt');
    await terminal.exit({ evenWhileWorking: true });

    const requests = model.requests('main');
    expect(requests, '确认后只发出一次').toHaveLength(4);
    expect(requests[3]?.texts('user').filter((text) => text === FIRST || text === START || text === ASK), '接管后的请求带着原来的提问和这条消息，各一次').toEqual([FIRST, START, ASK]);
    expect(requests[3]?.texts('assistant'), '接管后的请求带着终端里的回答').toContain('Watching the kiln.');
  },
);
