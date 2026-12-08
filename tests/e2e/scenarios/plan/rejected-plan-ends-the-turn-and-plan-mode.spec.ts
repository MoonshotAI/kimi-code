import { exitPlanMode, say, write, writePlan } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PLAN = '# Cleanup plan\n\n- Delete the history folder\n';
const PLAN_ON = 'Plan mode is active';

scenario(
  'ends the turn when the user rejects a plan and leaves plan mode, so the next message is handled normally',
  {
    workspace: { 'history/notes.txt': 'keep me\n' },
    except: { tui: "Product gap: the terminal UI's plan review offers Approve, Reject and Revise; its Reject keeps plan mode on, and it has no Reject and Exit." },
  },
  async ({ product, model, workspace }) => {
    model.script(writePlan(PLAN), exitPlanMode(), write({ path: 'greeting.txt', content: 'hello\n' }), say('Added greeting.txt instead.'));

    await product.setPlanMode('on');
    await product.send('Plan a cleanup.');
    await product.expectPlanReview('Delete the history folder');
    await product.rejectPlanAndExit();
    await product.waitIdle();
    expect(model.requests('main')).toHaveLength(2);

    await product.send('Just add greeting.txt instead.');
    await product.expectApproval({ name: 'Write', target: 'greeting.txt' });
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Added greeting.txt instead.');
    await workspace.expectFile('greeting.txt', 'hello\n');
    await product.setPlanMode('on');

    const requests = model.requests('main');
    expect(requests).toHaveLength(4);
    expect(requests[2]?.texts('tool').at(-1)).toContain('Plan rejected by user. Plan mode deactivated.');
    expect(requests[2]?.remindersSinceReply.join('\n')).not.toContain(PLAN_ON);
  },
);
