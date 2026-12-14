import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('keeps the prompt cache prefix when the user turns plan mode on and off again between turns, also after a restart', {}, async ({ product, model }) => {
  model.script(say('Hello there.'), say('First I would read the code.'), say('Back to normal.'), say('Still the same conversation.'));
  await product.send('Hello.');
  await product.waitIdle();
  await product.expectReply('Hello there.');

  await product.setPlanMode('on');
  await product.send('How would you add a cache?');
  await product.waitIdle();
  await product.expectReply('First I would read the code.');

  await product.setPlanMode('off');
  await product.send('Thanks, that is all.');
  await product.waitIdle();
  await product.expectReply('Back to normal.');

  await product.restart();
  await product.send('Are we still in the same conversation?');
  await product.waitIdle();
  await product.expectReply('Still the same conversation.');

  const requests = model.requests('main');
  expect(requests, '前提：计划模式开关及重启前后共四次主通道请求').toHaveLength(4);
  const reminders = requests.map((request) => request.remindersSinceReply.join('\n'));
  expect(reminders[0], '开启前，模型没有收到计划模式提醒').not.toContain('Plan mode');
  expect(reminders[1], '开启后，提醒模型计划模式已生效').toContain('Plan mode is active');
  expect(reminders[2], '关闭后，提醒模型计划模式已停用').toContain('Plan mode is no longer active');
  expect(reminders[2], '关闭后，不再向模型发送计划模式生效的提醒').not.toContain('Plan mode is active');
  expect(requests.map((request) => request.view.system), '计划模式开关及重启都不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
  expect(requests.map((request) => request.tools), '计划模式开关及重启都不改工具列表').toEqual(requests.map(() => requests[0]?.tools));

  const main = model.promptCache().filter((entry) => entry.role === 'main');
  expect(main.map((entry) => entry.baseline), '计划模式开关及重启后，主通道逐次接续缓存前缀').toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
  expect(main.every((entry) => entry.break === undefined), '计划模式开关及重启都没有打断提示词缓存').toBe(true);
});
