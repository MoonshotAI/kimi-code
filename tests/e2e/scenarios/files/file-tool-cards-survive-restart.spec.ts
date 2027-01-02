import { edit, read, say } from '@moonshot-ai/testkit/model';

import { approveRepositoryEdit, expect, scenario } from '../../support/scenario';

scenario(
  'keeps the cards of the files it read and edited, with their file, after the user restarts the product',
  { workspace: { 'a.txt': 'hello\n', 'b.txt': 'old\n' } },
  async ({ product, model, workspace }) => {
    model.script(
      read('a.txt'),
      edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }),
      say('Read a.txt and updated b.txt.'),
      say('Both files are as I left them.'),
    );

    await product.send('Read a.txt, then change old to new in b.txt.');
    await approveRepositoryEdit(product, { name: 'Edit', target: 'b.txt' });
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'a.txt', status: 'done' });
    await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'done' });

    await product.restart();
    await product.expectTool({ name: 'Read', target: 'a.txt', status: 'done' });
    await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'done' });
    await product.expectReply('Read a.txt and updated b.txt.');
    await workspace.expectFile('b.txt', 'new\n');
    expect(model.requests('main'), '重启后读改卡片恢复，不重新请求模型').toHaveLength(3);

    await product.send('Are both files still as you left them?');
    await product.waitIdle();
    await product.expectReply('Both files are as I left them.');
    expect(model.requests('main'), '重启后的追问只增加一次模型请求').toHaveLength(4);
  },
);
