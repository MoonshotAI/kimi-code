import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('leaves no command running when the user stops it right after approving it and restarts at once', {}, async ({ product, model }) => {
  const command = 'sleep 60';
  const answer = 'The command was stopped.';
  model.script(bash(command), say(answer));

  await product.send('Run the slow command.');
  await product.approve();
  await product.stop();
  await product.waitIdle();
  await product.restart();

  await product.expectTool({ name: 'Bash', target: command, status: 'failed' });
  expect(model.requests('main'), '停止和重启都不自动请求模型').toHaveLength(1);
  await product.send('What happened to it?');
  await product.waitIdle();
  await product.expectReply(answer);
  expect(model.requests('main'), '接着提问只新增一次请求').toHaveLength(2);
});
