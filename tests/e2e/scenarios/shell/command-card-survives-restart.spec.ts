import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('keeps the card of a finished command, with its status and output, after the user restarts the product', {}, async ({ product, model }) => {
  const passing = 'echo $((40 + 2))';
  const failing = 'echo $((6 * 7)) && exit 3';
  model.script(bash(passing), bash(failing), say('One command passed and one failed.'), say('The second check still fails.'));

  await product.send('Run both checks.');
  await product.approve();
  await product.approve();
  await product.waitIdle();
  await product.expectTool({ name: 'Bash', target: passing, status: 'done', output: '42' });
  await product.expectTool({ name: 'Bash', target: failing, status: 'failed', output: '42' });

  await product.restart();
  await product.expectTool({ name: 'Bash', target: passing, status: 'done', output: '42' });
  await product.expectTool({ name: 'Bash', target: failing, status: 'failed', output: '42' });
  await product.expectReply('One command passed and one failed.');
  expect(model.requests('main'), '重启后只恢复命令卡片，不重新请求模型').toHaveLength(3);

  await product.send('Which check failed?');
  await product.waitIdle();
  await product.expectReply('The second check still fails.');
  expect(model.requests('main'), '重启后追问只增加一次模型请求').toHaveLength(4);
});
