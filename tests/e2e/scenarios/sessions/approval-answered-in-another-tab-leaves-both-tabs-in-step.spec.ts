import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'lets the user approve in a second tab on the same session, and both tabs follow the turn and the next message',
  {
    onlyOn: ['web'],
    reason: 'Only the Web UI lets the user open the same session in a second tab of one running product; Desktop has one window, and the terminal UI and an ACP editor each drive their own process.',
  },
  async ({ product, model, workspace, secondClient }) => {
    const command = 'printf built > out.txt';
    model.script(bash(command), say('Built it.'), say('Nothing else for now.'));

    await product.send('Run the build.');
    await product.expectApproval({ name: 'Bash', target: command });

    const other = await secondClient();
    await other.expectApproval({ name: 'Bash', target: command });
    await other.approve();

    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: command, status: 'done' });
    await product.expectReply('Built it.');
    await other.waitIdle();
    await other.expectReply('Built it.');
    await workspace.expectFile('out.txt', 'built');

    await other.send('Anything else?');
    await other.waitIdle();
    await product.expectTranscript('Anything else?');
    await product.waitIdle();
    await product.expectReply('Nothing else for now.');

    const requests = model.requests('main');
    expect(requests, '批准一次、追问一次：三个请求').toHaveLength(3);
    expect(requests[2]?.userTextsSinceReply, '另一个标签页发的追问只进了一次').toEqual(['Anything else?']);
  },
);
