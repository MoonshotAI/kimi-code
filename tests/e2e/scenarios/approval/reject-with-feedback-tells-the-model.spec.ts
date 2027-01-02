import { say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'tells the model why the user rejected a file write',
  {
    outsideGit: 'A write can be rejected only when it asks.',
    except: { acp: 'ACP permission options carry only an option id, so an editor cannot send a reason with a rejection.' },
  },
  async ({ product, model, workspace }) => {
    const reason = 'Put it in README instead';
    model.script(write({ path: 'docs/d.md', content: '# Draft\n' }), say('Understood, I will use the README.'));

    await product.send('Write a draft doc.');
    await product.expectApproval({ name: 'Write', target: 'docs/d.md' });
    await product.rejectWithFeedback(reason);
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests, '拒绝写入后只向模型回传一次结果').toHaveLength(2);
    expect(requests[1]?.texts('tool').join('\n'), '拒绝写入的理由原样交给模型').toContain(`Tool "Write" was not run because the user rejected the approval request. Reason: ${reason}`);
    await product.expectTool({ name: 'Write', target: 'docs/d.md', status: 'rejected' });
    await product.expectReply('Understood, I will use the README.');
    await workspace.expectMissing('docs/d.md');
  },
);
