import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps a steered message in the conversation when the page is refreshed while the command it waits for still runs',
  { onlyOn: ['web'], reason: 'Only Web can reload the page while the same server keeps running the turn.' },
  async ({ product, model, workspace }) => {
    const command = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'buil%s\\n' t";
    const steer = 'Build the release target.';
    const answer = 'Built the release target.';
    model.script(bash(command), say(answer));

    await product.send('Run the slow build.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
    await product.steer(steer);
    await product.reloadPage();
    await product.expectTranscript(steer);
    expect(model.requests('main'), '命令结束之前，插话没有送给模型').toHaveLength(1);

    await workspace.write('gate.txt', '');
    await product.waitIdle();
    await product.expectReply(answer);
    await product.expectTranscript(steer);
    const requests = model.requests('main');
    expect(requests, '命令结束后只多一次请求').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply, '模型只收到一次插话').toEqual([steer]);
  },
);
