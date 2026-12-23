import { bash, held, read, reply, say } from '@moonshot-ai/testkit/model';

import { answerStoppedTaskReports, expect, scenario } from '../../support/scenario';

const PLAN = 'Plan the trip.';
const TRAIN = 'Watch the train times in the background.';
const PACK = 'List what to pack.';
const HOTEL = 'Add a hotel.';
const DINNER = 'Reserve a table for dinner.';
const WATCH = 'watch the train times';

scenario(
  'hands a session with a background command to a terminal, shows it read-only with the draft kept once the user comes back to it, and takes it back with what the terminal wrote',
  {
    onlyOn: ['web'],
    reason:
      'Only a window turns read-only and offers to take the session back; the terminal UI and kimi acp learn about a takeover with the next message. Desktop has its own scenario, because the user first imports the session there.',
    workspace: { 'hotels.txt': 'Harbor View\n' },
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
    answerStoppedTaskReports(model);
    model.script(
      say('Two days by the sea.'),
      bash({ command: 'while [ ! -f train.go ]; do sleep 0.1; done; echo late > train.txt', description: WATCH, run_in_background: true }),
      say('Watching the trains.'),
      say('A coat and boots.'),
      reply(say('Looking at the hotels.'), read({ path: 'hotels.txt' })),
      held('hotel', say('Hotel added.')),
      say('Table reserved.'),
    );
    await product.resize('tall');
    const terminal = await secondTerminal();
    await terminal.send(PLAN);
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.restart();
    await product.expectTranscript('Two days by the sea.');
    await product.send(TRAIN);
    await product.approve();
    await product.waitIdle();
    await product.newSession();
    await product.send(PACK);
    await product.waitIdle();

    await terminal.sendWhileInUse(HOTEL, 'Kimi Code Web');
    await terminal.retryStillInUse();
    await terminal.takeOver({ stopsTasks: [WATCH] });
    await model.hold('hotel').reached();
    await product.openSession(PLAN);
    await product.expectTakenOver('Kimi Code CLI', DINNER);

    model.hold('hotel').release();
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.takeOverHere();
    await product.submit(DINNER);
    await product.waitIdle();
    await product.expectReply('Table reserved.');
    await product.expectTranscript('Hotel added.');

    await workspace.write('train.go', '');
    const requests = model.requests('main');
    expect(requests, '两边的消息各发一次，只读窗口里按回车没有发出请求').toHaveLength(7);
    expect(requests[6]?.texts('user').filter((text) => [PLAN, TRAIN, HOTEL, DINNER].includes(text)), '接管回来后的历史按顺序带着两边的消息').toEqual([PLAN, TRAIN, HOTEL, DINNER]);
    expect(requests[6]?.texts('assistant'), '接管回来后带着终端写下的回答').toContain('Hotel added.');
    await workspace.expectMissing('train.txt');
  },
);
