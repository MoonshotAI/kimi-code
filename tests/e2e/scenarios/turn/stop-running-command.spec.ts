import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('keeps what a stopped command printed', {}, async ({ product, model }) => {
  const command = "printf 'rea%s\\n' dy; sleep 30";
  const answer = 'It printed ready before you stopped it.';
  model.script(bash(command), say(answer));

  await product.send('Run the slow command.');
  await product.approve();
  await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
  await product.stop();
  await product.waitIdle();
  await product.expectTool({ name: 'Bash', target: command, status: 'failed', output: 'ready' });
  expect(model.requests('main').map((request) => request.state), '停止命令后未再请求模型，已有请求正常完成').toEqual(['finished']);

  await product.send('What did it print?');
  await product.waitIdle();
  const requests = model.requests('main');
  expect(requests.map((request) => request.state), '停止命令后接着提问，只新增一次正常完成的请求').toEqual(['finished', 'finished']);
  expect(requests[1]?.texts('tool').join('\n'), '被停止命令已打印的 ready 仍交给模型').toMatch(/(^|\n)ready(\n|$)/);
  await product.expectReply(answer);
});
