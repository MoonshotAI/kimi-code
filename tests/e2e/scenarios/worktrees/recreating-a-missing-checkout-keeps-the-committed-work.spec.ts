import { read, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const question = 'Prepare the orchard inventory';
const inventory = 'Apricots: 23\n';

scenario(
  'recreates a missing checkout at its saved branch tip and continues the original conversation',
  {
    onlyOn: ['web', 'desktop'],
    reason: 'Only the window clients offer a recovery card in a conversation whose checkout has gone away.',
    git: {},
    signedOutGh: true,
    workspace: { 'catalog.txt': 'Farm shop\n' },
    config: { defaultPermissionMode: 'auto' },
  },
  async ({ product, model, workspace }) => {
    model.script(
      say('Shop ready.'),
      write({ path: 'inventory.txt', content: inventory }), say('Inventory recorded.'),
      say('Back in the shop.'),
      read('inventory.txt'), say('Inventory recovered.'),
    );
    await product.send('Open the shop');
    await product.waitIdle();
    await product.newWorktreeSession();
    await product.send(question);
    await product.waitIdle();
    await product.expectReply('Inventory recorded.');
    const [before] = await workspace.worktrees();
    expect(await before?.read('inventory.txt'), '只在独立工作树写入清单').toBe(inventory);
    const git = (...args: string[]) => workspace.git(['-C', before!.path, ...args]);
    await git('add', 'inventory.txt');
    await git('commit', '-qm', 'Save orchard inventory');
    const branch = await git('branch', '--show-current');
    const tip = await git('rev-parse', 'HEAD');
    expect(branch.trim(), '前提：工作树已检出分支').not.toBe('');
    expect(branch.trim(), '前提：新工作树有自己的分支').not.toBe('main');
    expect(tip, '前提：工作树已有主目录没有的提交').not.toBe(await workspace.git(['rev-parse', 'HEAD']));
    await product.openSession('Open the shop');
    await product.send('Check the shop.');
    await product.waitIdle();
    await product.expectReply('Back in the shop.');
    await workspace.git(['worktree', 'remove', before!.path]);
    expect(await workspace.worktrees(), '检出目录已删除').toHaveLength(0);
    await product.resolveWorktreeFailure({ session: question, branch: branch.trim() });
    const after = await workspace.worktrees();
    expect(after.map((tree) => tree.path), '只恢复原路径').toEqual([before!.path]);
    expect(await git('branch', '--show-current'), '恢复同一分支').toBe(branch);
    expect(await git('rev-parse', 'HEAD'), '恢复分支上已提交的工作').toBe(tip);
    expect(await after[0]!.read('inventory.txt'), '清单来自工作树自己的提交').toBe(inventory);
    await product.send('Read back inventory.txt.');
    await product.waitIdle();
    await product.expectReply('Inventory recovered.');
    const requests = model.requests('main');
    expect(requests, '重建目录没有重发原问题或写入工具').toHaveLength(6);
    expect(requests[4]?.texts('assistant'), '续聊携带原工作树的回答').toContain('Inventory recorded.');
    expect(requests[5]?.texts('tool').at(-1), '恢复后的工具在正确目录读取清单').toContain(inventory.trim());
    await workspace.expectMissing('inventory.txt');
    await workspace.expectFile('catalog.txt', 'Farm shop\n');
  },
);
