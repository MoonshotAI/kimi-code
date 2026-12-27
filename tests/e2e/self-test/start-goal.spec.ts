import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const OBJECTIVE = 'Write the release notes';
const GOAL_REMINDER = 'You are working under an active goal (goal mode).';

selfTest('startGoal', {
  positive: {
    'starts a goal in the default permission mode, sends the objective, and the agent completes it': {
      run: async ({ product, model }) => {
        model.script(updateGoal('complete'), say('The release notes are written.'));
        await product.startGoal(OBJECTIVE);
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        await product.expectGoal('none');
        const [first] = model.requests('main');
        expect(first?.userTextsSinceReply).toEqual([OBJECTIVE]);
        expect(first?.remindersSinceReply.filter((reminder) => reminder.startsWith(GOAL_REMINDER) && reminder.includes(OBJECTIVE))).toHaveLength(1);
      },
    },
    'starts a goal with a typed command': {
      run: async ({ product, model }) => {
        model.script(updateGoal('complete'), say('The release notes are written.'));
        await product.startGoal(OBJECTIVE, 'command');
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([OBJECTIVE]);
      },
    },
    'starts a goal without a question in a permission mode that never asks': {
      run: async ({ product, model }) => {
        model.script(updateGoal('complete'), say('The release notes are written.'));
        await product.setPermissionMode('auto');
        await product.startGoal(OBJECTIVE);
        await product.waitIdle();
        await product.expectReply('The release notes are written.');
        expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([OBJECTIVE]);
      },
    },
  },
  negative: {
    'refuses an objective the terminal UI would read as a /goal subcommand, or as a command': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await expect(product.startGoal('pause the build')).rejects.toThrow('subcommand');
        await expect(product.startGoal('/goal Write the release notes')).rejects.toThrow('starts with "/"');
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before any goal.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.startGoal(OBJECTIVE)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before any goal.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails while the session already has a goal': {
      run: async ({ product, model }) => {
        model.script(updateGoal('blocked'), say('Blocked: the release date is unknown.'));
        await product.startGoal(OBJECTIVE);
        await product.waitIdle();
        await product.expectGoal('blocked');
        await expect(product.startGoal('Tag the release')).rejects.toThrow('without a goal');
        await product.expectReply('Blocked: the release date is unknown.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
});
