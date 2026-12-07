import { exitPlanMode, say, write, writePlan } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n';
const PLAN_OFF = 'Plan mode is no longer active';

scenario('hands the approved plan to the model and lets it change the workspace once plan mode is over', {}, async ({ product, model, workspace }) => {
  model.script(writePlan(PLAN), exitPlanMode(), write({ path: 'greeting.txt', content: 'hello\n' }), say('Added greeting.txt.'));

  await product.setPlanMode('on');
  await product.send('Plan a greeting file.');
  await product.expectPlanReview('Add greeting.txt with a hello line');
  await product.approvePlan();
  await product.expectApproval({ name: 'Write', target: 'greeting.txt' });
  await product.approve();
  await product.waitIdle();
  await product.expectReply('Added greeting.txt.');
  await workspace.expectFile('greeting.txt', 'hello\n');
  await product.setPlanMode('on');

  const requests = model.requests('main');
  expect(requests).toHaveLength(4);
  const approved = requests[2]?.texts('tool').at(-1);
  expect(approved).toContain('## Approved Plan:');
  expect(approved).toContain('Add greeting.txt with a hello line');
  expect(requests[2]?.remindersSinceReply.join('\n')).toContain(PLAN_OFF);
});
