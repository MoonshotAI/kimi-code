import { exitPlanMode, say, writePlan } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n';

selfTest('expectPlanReview', {
  positive: {
    'finds the plan the model wrote in the pending review': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Building it.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await product.expectPlanReview('Add greeting.txt with a hello line');
        await product.approvePlan();
        await product.waitIdle();
        await product.expectReply('Building it.');
      },
    },
  },
  negative: {
    'fails when the pending review does not show the text': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Building it.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await expect(
          product.expectPlanReview('Delete the history folder', { against: ['Greeting plan', 'Add greeting.txt with a hello line'] }),
        ).rejects.toMatchObject(observedMismatch('does not show "Delete the history folder"'));
        await product.approvePlan();
        await product.waitIdle();
        await product.expectReply('Building it.');
      },
    },
    'fails when the turn ends without a plan review': {
      run: async ({ product, model }) => {
        model.script(say('No plan needed for that.'));
        await product.send('Say hello.');
        await expect(product.expectPlanReview('Add greeting.txt')).rejects.toThrow('found no plan review: the turn ended without asking for one');
        await product.expectReply('No plan needed for that.');
      },
    },
  },
});
