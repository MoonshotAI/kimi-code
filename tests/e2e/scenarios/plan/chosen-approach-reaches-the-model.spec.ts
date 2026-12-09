import { exitPlanMode, say, writePlan } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PLAN = '# Greeting plan\n\n- Approach A: add greeting.txt\n- Approach B: add greeting.txt and a test\n';

scenario('tells the model which of the offered approaches the user approved', {}, async ({ product, model }) => {
  model.script(
    writePlan(PLAN),
    exitPlanMode([
      { label: 'Approach A', description: 'Only the file.' },
      { label: 'Approach B', description: 'The file and a test.' },
    ]),
    say('Going with approach B.'),
  );

  await product.setPlanMode('on');
  await product.send('Plan a greeting file, with options.');
  await product.expectPlanReview('Approach B: add greeting.txt and a test');
  await product.approvePlan('Approach B');
  await product.waitIdle();
  await product.expectReply('Going with approach B.');

  const approved = model.requests('main')[2]?.texts('tool').at(-1);
  expect(approved, '模型收到用户批准的方案 B').toContain('Selected approach: Approach B');
  expect(approved, '模型被要求只执行用户选中的方案').toContain('Execute ONLY the selected approach');
  expect(approved, '未选中的方案 A 不会被标为已选').not.toContain('Selected approach: Approach A');
});
