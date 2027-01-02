import { edit, exitPlanMode, say, writePlan } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const PLAN = '# Cleanup plan\n\n- Delete the history folder\n';
const PLAN_ON = 'Plan mode is active';

selfTest('rejectPlanAndExit', {
  positive: {
    'can click the message input after the plan buttons give way to the context ring': selfTestCase(
      { onlyOn: ['web'], reason: 'Only Web can resize to the small Desktop window used on Windows.' },
      async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Ready for a different task.'));
        await product.resize('small');
        await product.setPlanMode('on');
        await product.send('Plan a cleanup.');
        await product.rejectPlanAndExit();
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
        await product.send('Change of plans.');
        await product.waitIdle();
        await product.expectReply('Ready for a different task.');
        expect(model.requests('main')[2]?.userTextsSinceReply).toEqual(['Change of plans.']);
      },
    ),
    'rejects the plan, ends the turn without asking the model again and turns plan mode off': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Understood, no cleanup.'));
        await product.setPlanMode('on');
        await product.send('Plan a cleanup.');
        await product.rejectPlanAndExit();
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
        await product.send('Never mind, just say ok.');
        await product.waitIdle();
        await product.expectReply('Understood, no cleanup.');
        const next = model.requests('main')[2];
        expect(next?.texts('tool').at(-1)).toContain('Plan rejected by user. Plan mode deactivated.');
        expect(next?.remindersSinceReply.join('\n')).not.toContain(PLAN_ON);
      },
    },
  },
  negative: {
    'fails when the turn ends without a plan review': {
      run: async ({ product, model }) => {
        model.script(say('No plan needed for that.'));
        await product.send('Say hello.');
        await expect(product.rejectPlanAndExit()).rejects.toThrow('found no plan review: the turn ended without asking for one');
        await product.expectReply('No plan needed for that.');
      },
    },
    'fails when an ordinary approval is pending, not a plan review': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'b.txt': 'old\n' },
      run: async ({ product, model, workspace }) => {
        model.script(edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }), say('Edited b.txt.'));
        await product.send('Change old to new in b.txt.');
        await expect(product.rejectPlanAndExit()).rejects.toThrow('found no plan review: an approval is pending');
        await product.expectApproval({ name: 'Edit', target: 'b.txt' });
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Edited b.txt.');
        await workspace.expectFile('b.txt', 'new\n');
      },
    },
  },
});
