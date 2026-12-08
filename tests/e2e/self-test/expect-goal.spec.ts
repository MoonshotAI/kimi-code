import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const OBJECTIVE = 'Write the release notes';

selfTest('expectGoal', {
  positive: {
    'sees a goal active while its turn runs, and no goal once the agent completes it': {
      run: async ({ product, model }) => {
        model.script(held('drafting', updateGoal('complete')), say('The release notes are written.'));
        await product.startGoal(OBJECTIVE);
        await model.hold('drafting').reached();
        await product.expectGoal('active');
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        await product.expectGoal('none');
      },
    },
    'sees a goal the agent marks blocked': {
      run: async ({ product, model }) => {
        model.script(updateGoal('blocked'), say('Blocked: the release date is unknown.'));
        await product.startGoal(OBJECTIVE);
        await product.waitIdle();
        await product.expectReply('Blocked: the release date is unknown.');
        await product.expectGoal('blocked');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails when the goal is in another state': {
      run: async ({ product, model }) => {
        model.script(updateGoal('blocked'), say('Blocked: the release date is unknown.'));
        await product.startGoal(OBJECTIVE);
        await product.waitIdle();
        await product.expectReply('Blocked: the release date is unknown.');
        await expect(product.expectGoal('active')).rejects.toThrow('expected a goal that is active');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
    'fails when the session has no goal': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.expectGoal('paused')).rejects.toThrow('shows no goal');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
