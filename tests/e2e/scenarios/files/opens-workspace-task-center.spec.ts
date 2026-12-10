import { call, say, write } from '@moonshot-ai/testkit/model';
import { expect, scenario } from '../../support/scenario';

scenario('finds a scheduled task in its workspace and continues the original conversation', {
  onlyOn: ['desktop', 'web'], reason: 'These surfaces have a workspace task center in the sidebar.',
  config: { extra: { experimental: { cli: { workspace_task_center: true }, desktop: { workspace_task_center: true } } } },
}, async ({ product, model, workspace }) => {
  const source = 'Schedule a project reminder.';
  const instruction = 'Summarize the project notes.';
  model.script(call('CronCreate', { cron: '1 0 1 1 *', prompt: instruction }), say('Reminder scheduled.'),
    write({ path: 'reminder.txt', content: instruction }), say('Reminder saved.'));
  await product.send(source);
  await product.approve();
  await product.waitIdle();
  await product.expectReply('Reminder scheduled.');
  await product.openTaskCenter({ instruction, sourceSession: source });
  await product.openSession(source);
  await product.expectReply('Reminder scheduled.');
  await product.send('Save the reminder instruction to reminder.txt.');
  await product.approve();
  await product.waitIdle();
  await product.expectReply('Reminder saved.');
  expect(model.requests('main'), '创建任务并继续原会话应完成四次模型请求').toHaveLength(4);
  expect(model.request(2).texts('assistant'), '继续原会话应保留任务创建时的上下文').toContain('Reminder scheduled.');
  await workspace.expectFile('reminder.txt', instruction);
});
