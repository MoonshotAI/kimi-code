import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const small = 'Review map';
const large = 'Review map details';
const source = 'Start the map project';
const command = `node -e "require('node:fs').writeFileSync('tiles.dat', Buffer.alloc(3 * 1024 * 1024, 65))"`;

scenario(
  'refreshes the disk usage of two worktrees and opens the session that owns the larger checkout',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the window clients show session links and disk usage in Worktree settings.',
    workspace: { 'map.txt': 'Source map\n' },
    git: {},
  },
  async ({ product, model, workspace }) => {
    model.script(
      say('The map is ready.'), say('Overview checked.'), say('The source is unchanged.'), say('Details checked.'),
      bash(command), say('Tiles saved.'), say('The source is still here.'), say('The tile collection is ready.'),
    );
    await product.send(source);
    await product.waitIdle();
    await product.newWorktreeSession();
    await product.send(small);
    await product.waitIdle();
    await product.expectReply('Overview checked.');
    const [overview] = await workspace.worktrees();
    await product.openSession(source);
    await product.send('Check the original project.');
    await product.waitIdle();
    await product.expectReply('The source is unchanged.');
    await product.newWorktreeSession();
    await product.send(large);
    await product.waitIdle();
    await product.expectReply('Details checked.');
    const trees = await workspace.worktrees();
    expect(trees, '前提：两个独立工作树').toHaveLength(2);
    const details = trees.find((tree) => tree.path !== overview!.path);
    await product.refreshWorktrees({ [small]: 0, [large]: 0 }, 0);
    await product.send('Build the map tiles.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Tiles saved.');
    await product.expectTool({ name: 'Bash', target: command, status: 'done' });
    expect((await details!.read('tiles.dat')).length, '目标工作树增加三 MiB 的文件').toBe(3 * 1024 * 1024);
    await overview!.expectMissing('tiles.dat');
    await product.openSession(source);
    await product.send('Check the original project again.');
    await product.waitIdle();
    await product.expectReply('The source is still here.');
    await product.refreshWorktrees({ [small]: 0, [large]: 3 }, 3, large);
    await product.expectTranscript('Tiles saved.');
    await product.expectTranscript('Overview checked.', 0);
    await product.send('Are the tiles ready?');
    await product.waitIdle();
    await product.expectReply('The tile collection is ready.');
    const requests = model.requests('main');
    expect(requests, '刷新和从设置打开关联会话不额外发问').toHaveLength(8);
    expect(requests[7]?.texts('user'), '从设置打开的目标会话保留原问题').toContain(large);
    expect(requests[7]?.texts('user'), '相似名称的另一会话没有混入').not.toContain(small);
    expect(requests[7]?.texts('assistant'), '模型接续含磁盘操作的对话').toContain('Tiles saved.');
    await workspace.expectFile('map.txt', 'Source map\n');
    await workspace.expectMissing('tiles.dat');
  },
);
