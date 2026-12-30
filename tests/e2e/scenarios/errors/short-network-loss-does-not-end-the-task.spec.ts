import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'goes on with the task by itself once the model service can be reached again, and runs the command once',
  { onlyOn: ['tui', 'web', 'acp'], reason: 'Desktop shows an attempt too briefly for expectRetrying(). It has the same conversation page as the web.' },
  async ({ product, model, workspace }) => {
    const command = 'echo released >> releases.txt';
    const answer = 'The release is out.';
    model.script(bash(command), say(answer));

    await product.send('Release it.');
    await product.expectApproval({ name: 'Bash', target: command });
    await model.goOffline();
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'done' });
    await product.expectRetrying(3);
    await model.goOnline();
    await product.waitIdle();

    await product.expectReply(answer);
    await workspace.expectFile('releases.txt', 'released\n');
    expect(model.requests('main').map(({ state }) => state), '断网期间的请求没有到达，恢复后只请求一次').toEqual(['finished', 'finished']);
  },
);
