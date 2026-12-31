import { edit, say, write } from '@moonshot-ai/testkit/model';

import { approveRepositoryEdit, expect, scenario } from '../../support/scenario';

scenario(
  'changes files in the repository without asking on macOS and Linux, and asks everywhere before it adds a git hook',
  { workspace: { 'notes/n.txt': 'status: draft\n' } },
  async ({ product, model, workspace }) => {
    const hook = '.git/hooks/pre-commit';
    model.script(
      edit({ path: 'notes/n.txt', old_string: 'draft', new_string: 'final' }),
      write({ path: 'notes/d.md', content: '# Draft\n' }),
      write({ path: hook, content: '#!/bin/sh\nexit 0\n' }),
      say('Finished n.txt and added d.md.'),
    );

    await product.send('Finish n.txt, add d.md and check both on every commit.');
    await approveRepositoryEdit(product, { name: 'Edit', target: 'notes/n.txt' });
    await approveRepositoryEdit(product, { name: 'Write', target: 'notes/d.md' });
    await product.expectApproval({ name: 'Write', target: hook });
    await workspace.expectFile('notes/n.txt', 'status: final\n');
    await workspace.expectFile('notes/d.md', '# Draft\n');
    await product.reject();
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests, '三次改动各回传一次结果').toHaveLength(4);
    expect(requests[3]?.texts('tool').at(-1), '模型知道 git 钩子因用户拒绝而没有写').toContain('was not run because the user rejected the approval request.');
    await product.expectTool({ name: 'Edit', target: 'notes/n.txt', status: 'done' });
    await product.expectTool({ name: 'Write', target: 'notes/d.md', status: 'done' });
    await product.expectTool({ name: 'Write', target: hook, status: 'rejected' });
    await product.expectReply('Finished n.txt and added d.md.');
    await workspace.expectMissing(hook);
  },
);
