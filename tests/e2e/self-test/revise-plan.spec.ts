import { exitPlanMode, say, writePlan } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n';
const FEEDBACK = 'Also mention the release date';

selfTest('revisePlan', {
  positive: {
    'sends the feedback to the model and keeps plan mode on': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('I will add the release date.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await product.revisePlan(FEEDBACK);
        await product.waitIdle();
        await product.expectReply('I will add the release date.');
        expect(model.requests('main')[2]?.texts('tool').at(-1)).toContain(`User rejected the plan. Feedback:\n\n${FEEDBACK}`);
        await product.setPlanMode('off');
      },
    },
  },
  negative: {
    'fails when the turn ends without a plan review': {
      run: async ({ product, model }) => {
        model.script(say('No plan needed for that.'));
        await product.send('Say hello.');
        await expect(product.revisePlan(FEEDBACK)).rejects.toThrow('found no plan review: the turn ended without asking for one');
        await product.expectReply('No plan needed for that.');
      },
    },
    'refuses feedback that is not one line of printable ASCII, and leaves the review open': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Revising.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await expect(product.revisePlan('Two\nlines')).rejects.toThrow('revisePlan() takes one line of printable ASCII');
        await product.revisePlan(FEEDBACK);
        await product.waitIdle();
        await product.expectReply('Revising.');
      },
    },
  },
});
