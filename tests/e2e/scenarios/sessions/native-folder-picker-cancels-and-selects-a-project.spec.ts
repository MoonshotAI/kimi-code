import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'cancels the native folder chooser, then creates a project in the selected directory and reads its file',
  {
    onlyOn: ['desktop'],
    reason: 'Desktop asks the operating system to select a local project directory.',
    exceptPlatforms: { darwin: 'The chooser driver uses Linux X11.', win32: 'The chooser driver uses Linux X11.' },
    workspace: { 'source.txt': 'outer reference', 'travel notes/source.txt': 'inside the chosen folder' },
  },
  async ({ product, model }) => {
    model.script(read('source.txt'), say('I checked the project source.'));
    await product.pickProjectFolder('travel notes', 'cancel');
    await product.pickProjectFolder('travel notes', 'select');
    await product.send('Read source.txt in the current project.');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'source.txt', status: 'done' });
    await product.expectReply('I checked the project source.');
    const results = model.requests('main')[1]?.texts('tool');
    expect(results, '所选目录中只发生一次读取').toHaveLength(1);
    expect(results?.[0], '模型读到所选目录的文件').toContain('inside the chosen folder');
    expect(results?.[0], '原项目同名文件的内容不会混入').not.toContain('outer reference');
  },
);
