import { read, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const file = 'route.txt';
const source = 'Home station\n';
const green = 'Green station\n';
const blue = 'Blue station\n';

scenario(
  'switches between similarly named checkouts and changes only the selected one',
  {
    onlyOn: ['tui'],
    reason: 'The terminal offers the /worktree picker for existing checkouts.',
    git: { branches: { blue: { [file]: blue }, green: { [file]: green } } },
    workspace: { [file]: source },
    config: { defaultPermissionMode: 'auto' },
  },
  async ({ product, model, workspace }) => {
    await workspace.git(['worktree', 'add', '../route', 'blue']);
    await workspace.git(['worktree', 'add', '../route-alt', 'green']);
    const checkouts = await workspace.worktrees();
    expect(checkouts, '另有两个检出目录').toHaveLength(2);
    const [short, long] = ['route', 'route-alt'].map((name) =>
      checkouts.find((checkout) => checkout.path.replaceAll('\\', '/').endsWith(`/${name}`)),
    );
    expect(await short?.read(file), '短名称目录属于蓝线').toBe(blue);
    expect(await long?.read(file), '长名称目录属于绿线').toBe(green);
    await workspace.write(file, 'Home station draft\n');
    model.script(
      say('Original route ready.'),
      read(file), write({ path: 'ticket.txt', content: 'One seat.\n' }), say('Ticket saved.'),
      read(file), say('Second route checked.'),
      read(file), say('Back at the starting point.'),
    );

    await product.send('Begin at the home station.');
    await product.waitIdle();
    await product.expectReply('Original route ready.');
    await product.switchWorktree('route-alt');
    await product.send('Read the current route and issue a ticket.');
    await product.waitIdle();
    await product.expectReply('Ticket saved.');
    await product.expectTool({ name: 'Write', target: 'ticket.txt', status: 'done' });
    expect(await long?.read('ticket.txt'), '新文件只出现在选中的长名称目录').toBe('One seat.\n');
    await short!.expectMissing('ticket.txt');
    await workspace.expectMissing('ticket.txt');

    await product.switchWorktree('route');
    await product.send('Read the other route.');
    await product.waitIdle();
    await product.expectReply('Second route checked.');
    await product.switchWorktree('workspace');
    await product.send('Read the route in the original checkout.');
    await product.waitIdle();
    await product.expectReply('Back at the starting point.');

    const requests = model.requests('main');
    expect(requests, '三次切换均未额外联系模型').toHaveLength(8);
    expect(requests[2]?.texts('tool').at(-1), '第一次实际读取长名称目录的文件').toContain(green.trim());
    expect(requests[5]?.texts('tool').at(-1), '第二次实际读取短名称目录的文件').toContain(blue.trim());
    expect(requests[7]?.texts('tool').at(-1), '切回主目录能读到未提交的内容').toContain('Home station draft');
    expect(requests[4]?.texts('assistant'), '切换检出时没有续用上个会话').toEqual([]);
    await workspace.expectFile(file, 'Home station draft\n');
    await workspace.expectMissing('ticket.txt');
    expect((await workspace.worktrees()).map((item) => item.path).toSorted(), '切换不创建、删除或替换任何工作树').toEqual(checkouts.map((item) => item.path).toSorted());
  },
);
