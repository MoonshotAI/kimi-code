import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const CHECK = 'Check the parcels.';
const SIGN = 'Sign the delivery note.';
const ASK = 'Is it delivered?';
const COMMAND = 'echo signed > note.txt';

scenario(
  'takes over a session that waits for an approval, cancels that approval without running the command, and turns the window read-only',
  {
    onlyOn: ['web'],
    reason: 'The approval waits in a window here; the scenario where a terminal is replying covers the terminal UI as the interrupted holder, and Desktop shares the window with Web.',
  },
  async ({ product, model, workspace, secondTerminal }) => {
    model.script(say('Three parcels.'), bash({ command: COMMAND }), say('Not yet.'));
    const terminal = await secondTerminal();
    await terminal.send(CHECK);
    await terminal.waitIdle();
    await terminal.newSession();
    await product.restart();
    await product.expectTranscript('Three parcels.');
    await product.send(SIGN);
    await product.expectApproval({ name: 'Bash', target: COMMAND });

    await terminal.openSession(CHECK);
    await terminal.sendWhileInUse(ASK, 'Kimi Code Web');
    await terminal.retryStillInUse();
    await terminal.takeOver();
    await terminal.waitIdle();
    await terminal.expectReply('Not yet.');
    await workspace.expectMissing('note.txt');
    await product.expectTakenOver('Kimi Code CLI', 'Hand it over.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '等待审批的命令没有执行，接管端的消息只发一次').toEqual([[CHECK], [SIGN], [ASK]]);
    expect(requests[1]?.state, '模型发出工具调用后在审批门禁处停下').toBe('finished');
    expect(requests[2]?.texts('assistant').filter(Boolean), '接管端带着对方已写下的对话继续').toEqual(['Three parcels.']);
  },
);
