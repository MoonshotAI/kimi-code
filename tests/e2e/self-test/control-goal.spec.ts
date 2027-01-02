import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const OBJECTIVE = 'Write the release notes';

selfTest('controlGoal', {
  positive: {
    'pauses a goal while its turn runs, so no turn follows it, then resumes it and the agent completes it': {
      run: async ({ product, model }) => {
        model.script(held('drafting', say('Drafted an outline.')), updateGoal('complete'), say('The release notes are written.'));
        await product.startGoal(OBJECTIVE);
        await model.hold('drafting').reached();
        await product.controlGoal('pause');
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectGoal('paused');
        expect(model.requests('main')).toHaveLength(1);
        await product.controlGoal('resume');
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        await product.expectGoal('none');
        expect(model.requests('main')).toHaveLength(3);
      },
    },
    'pauses and resumes a goal with typed commands': {
      run: async ({ product, model }) => {
        model.script(held('drafting', say('Drafted an outline.')), updateGoal('complete'), say('The release notes are written.'));
        await product.startGoal(OBJECTIVE);
        await model.hold('drafting').reached();
        await product.controlGoal('pause', 'command');
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectGoal('paused');
        await product.controlGoal('resume', 'command');
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        await product.expectGoal('none');
      },
    },
    'cancels a goal while its turn runs': {
      run: async ({ product, model }) => {
        model.script(held('drafting', say('Never shown.')));
        await product.startGoal(OBJECTIVE);
        await model.hold('drafting').reached();
        await product.controlGoal('cancel');
        model.hold('drafting').release();
        await product.waitIdle();
        await product.expectGoal('none');
        await product.expectAbsent('Never shown.');
        expect(model.requests('main')).toHaveLength(1);
        expect(model.requests('main')[0]?.state).toBe('aborted');
      },
    },
  },
  negative: {
    'fails when the session has no goal': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.controlGoal('pause')).rejects.toThrow('found no goal');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
