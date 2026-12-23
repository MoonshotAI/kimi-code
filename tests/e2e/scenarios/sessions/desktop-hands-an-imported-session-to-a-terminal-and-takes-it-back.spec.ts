import { bash, held, read, reply, say } from '@moonshot-ai/testkit/model';

import { answerStoppedTaskReports, expect, scenario } from '../../support/scenario';

const PLAN = 'Plan the delivery.';
const WATCH_ROAD = 'Watch the road in the background.';
const NOTES = 'File a separate note.';
const ASK = 'Is the road clear?';
const LEAVE = 'Leave at noon.';
const WATCH = 'watch the road';

scenario(
  'hands an imported session with a background command to a terminal once the terminal confirms, shows it read-only in Desktop with the draft kept, and takes the session back',
  {
    onlyOn: ['desktop'],
    reason: 'Desktop hides sessions from the CLI until the user explicitly imports them; Web covers the same window without an import.',
    workspace: { 'road.txt': 'Snow until ten\n' },
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    answerStoppedTaskReports(model);
    model.script(
      say('Ready for dispatch.'),
      bash({ command: 'while [ ! -f road.go ]; do sleep 0.1; done; echo clear > watched.txt', description: WATCH, run_in_background: true }),
      say('Watching the road.'),
      say('Note filed.'),
      reply(say('Looking at the road.'), read({ path: 'road.txt' })),
      held('road', say('Not yet.')),
      say('Leaving at noon.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(PLAN);
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.importCliSession(PLAN);
    await product.expectTranscript('Ready for dispatch.');
    await product.send(WATCH_ROAD);
    await product.approve();
    await product.waitIdle();
    await product.newSession();
    await product.send(NOTES);
    await product.waitIdle();

    await terminal.sendWhileInUse(ASK, 'Kimi Code Desktop');
    await terminal.retryStillInUse();
    await terminal.takeOver({ stopsTasks: [WATCH] });
    await model.hold('road').reached();
    await product.openSession(PLAN);
    await product.expectTakenOver('Kimi Code CLI', LEAVE);

    model.hold('road').release();
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.takeOverHere();
    await product.submit(LEAVE);
    await product.waitIdle();
    await product.expectReply('Leaving at noon.');
    await product.expectTranscript('Not yet.');

    await workspace.write('road.go', '');
    const requests = model.requests('main');
    expect(requests, '两边的消息各发一次，只读窗口里按回车没有发出请求').toHaveLength(7);
    expect(requests[6]?.texts('user').filter((text) => [PLAN, WATCH_ROAD, ASK, LEAVE].includes(text)), '接管回来后的历史按顺序带着两边的消息').toEqual([PLAN, WATCH_ROAD, ASK, LEAVE]);
    expect(requests[6]?.texts('assistant'), '接管回来后带着终端写下的回答').toContain('Not yet.');
    await workspace.expectMissing('watched.txt');
  },
);
