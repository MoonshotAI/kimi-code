import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const CHECK = 'Check the parcels.';
const SIGN = 'Sign the delivery note.';
const NEXT = 'Hand it over.';
const COMMAND = 'echo signed > note.txt';

scenario(
  'refuses to hand over a session that waits for an approval, and the window still answers the approval and carries on',
  {
    onlyOn: ['web'],
    reason: 'The approval waits in a window here; the scenario where a terminal is replying covers the terminal UI as the client that keeps its session, and Desktop shares the window with Web.',
  },
  async ({ product, model, workspace, secondTerminal }) => {
    model.script(say('Three parcels.'), bash({ command: COMMAND }), say('The note is signed.'), say('Delivered.'));
    const terminal = await secondTerminal();
    await terminal.send(CHECK);
    await terminal.waitIdle();
    await terminal.newSession();
    await product.restart();
    await product.expectTranscript('Three parcels.');
    await product.send(SIGN);
    await product.expectApproval({ name: 'Bash', target: COMMAND });

    await terminal.openSession(CHECK);
    await terminal.sendWhileInUse('Is it delivered?', 'Kimi Code Web');
    await terminal.retryStillInUse();
    await terminal.takeOver({ refusedBecause: 'is waiting for approval or an answer' });
    await workspace.expectMissing('note.txt');

    await product.approve();
    await product.waitIdle();
    await product.expectReply('The note is signed.');
    await workspace.expectFile('note.txt', 'signed\n');
    await product.send(NEXT);
    await product.waitIdle();
    await product.expectReply('Delivered.');
    expect(
      model.requests('main').flatMap((request) => request.userTextsSinceReply),
      '被拒绝的那条消息没有发给模型，窗口自己的消息各发一次',
    ).toEqual([CHECK, SIGN, NEXT]);
  },
);
