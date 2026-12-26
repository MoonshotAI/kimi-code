import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Light the kiln.';
const START = 'Watch the kiln in the background.';
const ASK = 'Is it hot enough?';
const WATCH = 'watch the kiln';
const LEAVES_A_PROCESS_BEHIND = `perl -MPOSIX=setsid -e 'if (fork) { sleep 600; exit } if (!fork) { sleep 600; exit } setsid; for (1..60) { exit if -e "kiln.done"; sleep 1 }' > /dev/null 2>&1 < /dev/null`;

scenario(
  'takes a session over once the background command the user agreed to stop is stopped, even while a process of it is slow to disappear',
  {
    onlyOn: ['tui', 'web'],
    reason:
      'kimi acp has no "Session in use" prompt to take a session over from. Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    model.script(
      say('The kiln is lit.'),
      bash({ command: LEAVES_A_PROCESS_BEHIND, description: WATCH, run_in_background: true }),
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
    await product.retryStillInUse();
    await product.takeOver({ stopsTasks: [WATCH] });
    await workspace.write('kiln.done', '');
    await product.waitIdle();
    await product.expectReply('Not yet.');
    await terminal.exit();

    const requests = model.requests('main');
    expect(requests, '确认一次就接管成功，原来的终端没有另外问模型').toHaveLength(4);
    expect(requests[3]?.texts('user').filter((text) => text === FIRST || text === START || text === ASK), '接管后的请求带着原来的提问和这条消息，各一次').toEqual([FIRST, START, ASK]);
  },
);
