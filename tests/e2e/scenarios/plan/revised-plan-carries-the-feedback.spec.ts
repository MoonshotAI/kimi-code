import { exitPlanMode, say, write, writePlan } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST_PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n';
const REVISED_PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n- Mention the release date\n';
const FEEDBACK = 'Also mention the release date';
const PLAN_FILE_ONLY = 'Plan mode is active. You may only write to the current plan file';

scenario(
  'gives the model the feedback on a plan, keeps plan mode on while it revises, and shows the revised plan for review',
  { except: { acp: 'ACP permission options carry only an option id, so an editor can choose Revise but cannot send the feedback this scenario checks.' } },
  async ({ product, model, workspace }) => {
    model.script(
      writePlan(FIRST_PLAN),
      exitPlanMode(),
      write({ path: 'greeting.txt', content: 'hello\n' }),
      writePlan(REVISED_PLAN),
      exitPlanMode(),
      say('The revised plan is approved.'),
    );

    await product.setPlanMode('on');
    await product.send('Plan a greeting file.');
    await product.expectPlanReview('Add greeting.txt with a hello line');
    await product.revisePlan(FEEDBACK);
    await product.expectPlanReview('Mention the release date');
    await product.approvePlan();
    await product.waitIdle();
    await product.expectReply('The revised plan is approved.');
    await workspace.expectMissing('greeting.txt');

    const requests = model.requests('main');
    expect(requests, '计划修改与再次批准各步骤仅回传一次结果').toHaveLength(6);
    expect(requests[2]?.texts('tool').at(-1), '用户要求修改计划的意见原样交给模型').toContain(`User rejected the plan. Feedback:\n\n${FEEDBACK}`);
    expect(requests[3]?.texts('tool').at(-1), '修改期间仍限制模型只能写计划文件').toContain(PLAN_FILE_ONLY);
    const approved = requests[5]?.texts('tool').at(-1);
    expect(approved, '再次批准后模型收到已批准计划的标记').toContain('## Approved Plan:');
    expect(approved, '再次批准后模型收到修改过的计划内容').toContain('Mention the release date');
  },
);
