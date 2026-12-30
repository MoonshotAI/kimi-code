import { edit, exitPlanMode, say, writePlan } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PLAN = '# Greeting plan\n\n- Add greeting.txt with a hello line\n';
const APPROACHES = [
  { label: 'Approach A', description: 'Small change.' },
  { label: 'Approach B', description: 'Larger change.' },
];

selfTest('approvePlan', {
  positive: {
    'approves the plan, so the model gets it back as the approved plan': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Building the greeting file now.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await product.approvePlan();
        await product.waitIdle();
        await product.expectReply('Building the greeting file now.');
        const result = model.requests('main')[2]?.texts('tool').at(-1);
        expect(result).toContain('## Approved Plan:');
        expect(result).toContain('Add greeting.txt with a hello line');
      },
    },
    'approves the approach the user picks among the ones the model offers': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(APPROACHES), say('Going with the larger change.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file, with options.');
        await product.approvePlan('Approach B');
        await product.waitIdle();
        await product.expectReply('Going with the larger change.');
        expect(model.requests('main')[2]?.texts('tool').at(-1)).toContain('Selected approach: Approach B');
      },
    },
  },
  negative: {
    'fails when the review offers approaches and none is named, and leaves the review open': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(APPROACHES), say('Going with the small change.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file, with options.');
        await expect(product.approvePlan()).rejects.toThrow('the plan review offers the approaches "Approach A", "Approach B"; name the one to approve');
        await product.approvePlan('Approach A');
        await product.waitIdle();
        await product.expectReply('Going with the small change.');
        expect(model.requests('main')[2]?.texts('tool').at(-1)).toContain('Selected approach: Approach A');
      },
    },
    'fails on an approach the review does not offer': {
      run: async ({ product, model }) => {
        model.script(writePlan(PLAN), exitPlanMode(), say('Building it.'));
        await product.setPlanMode('on');
        await product.send('Plan a greeting file.');
        await expect(product.approvePlan('Approach C')).rejects.toThrow('found no approach "Approach C" to approve: the plan review offers no approaches');
        await product.approvePlan();
        await product.waitIdle();
        await product.expectReply('Building it.');
      },
    },
    'fails when the turn ends without a plan review': {
      run: async ({ product, model }) => {
        model.script(say('No plan needed for that.'));
        await product.send('Say hello.');
        await expect(product.approvePlan()).rejects.toThrow('found no plan review: the turn ended without asking for one');
        await product.expectReply('No plan needed for that.');
      },
    },
    'fails when an ordinary approval is pending, not a plan review': {
      outsideGit: 'An edit asks here on every system.',
      workspace: { 'b.txt': 'old\n' },
      run: async ({ product, model, workspace }) => {
        model.script(edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }), say('Edited b.txt.'));
        await product.send('Change old to new in b.txt.');
        await expect(product.approvePlan()).rejects.toThrow('found no plan review: an approval is pending');
        await product.approve();
        await product.waitIdle();
        await product.expectReply('Edited b.txt.');
        await workspace.expectFile('b.txt', 'new\n');
      },
    },
  },
});
