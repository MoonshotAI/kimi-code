import { say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('starts each new conversation in the configured plan mode even after leaving it in another session', {
  config: { defaultPlanMode: true },
}, async ({ product, model, workspace }) => {
  model.script(
    say('First I would inspect the layout.'),
    say('We can discuss the layout.'),
    write({ path: 'report.txt', content: 'draft\n' }),
    say('The report is pending.'),
  );
  await product.send('How would you design the overview?');
  await product.waitIdle();
  await product.expectReply('First I would inspect the layout.');
  expect(model.requests('main')[0]?.remindersSinceReply.join('\n'), '首次提问已经处于计划模式').toContain('Plan mode is active');
  await product.setPlanMode('off');
  await product.send('Let us talk without planning.');
  await product.waitIdle();
  await product.expectReply('We can discuss the layout.');
  expect(model.requests('main')[1]?.remindersSinceReply.join('\n'), '当前会话退出计划模式').toContain('Plan mode is no longer active');

  await product.newSession();
  await product.send('Prepare report.txt.');
  await product.waitIdle();
  await product.expectReply('The report is pending.');
  await workspace.expectMissing('report.txt');
  const requests = model.requests('main');
  expect(requests, '两个会话只产生预期的四次请求').toHaveLength(4);
  expect(requests[2]?.remindersSinceReply.join('\n'), '新会话再次采用配置的计划模式').toContain('Plan mode is active');
  expect(requests[2]?.texts('assistant'), '新会话没有上次会话的回复').toEqual([]);
  expect(requests[3]?.texts('tool').at(-1), '普通文件写入被计划模式拦截').toContain('Plan mode is active. You may only write to the current plan file');
});
