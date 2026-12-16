import { edit, read, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'offers only the allowed tools and refuses both disabled and unlisted edits',
  {
    workspace: { 'notes.txt': 'The meeting is at Pier 14.\n' },
    config: { defaultPermissionMode: 'auto', extra: { tools: { enabled: ['Read', 'Write'], disabled: ['Write'] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(
      read('notes.txt'),
      write({ path: 'copy.txt', content: 'copy\n' }, { invalid: true }),
      edit({ path: 'notes.txt', old_string: 'Pier', new_string: 'Gate' }, { invalid: true }),
      say('Only the lookup succeeded.'),
    );
    await product.send('Read notes.txt, make a copy and update the location.');
    await product.waitIdle();
    await product.expectReply('Only the lookup succeeded.');
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    const requests = model.requests('main');
    expect(requests, '读取返回正文，两次禁用操作都返回结果').toHaveLength(4);
    for (const request of requests) expect(request.tools, '允许列表先限定范围，禁用列表再排除写入').toEqual(['Read']);
    expect(requests[1]?.texts('tool').at(-1), '允许的工具能读到正文').toContain('The meeting is at Pier 14.');
    expect(requests[2]?.texts('tool').at(-1), '同时列在两个列表的写入工具被拒绝').toContain('Tool "Write" is disabled by the active tool policy');
    expect(requests[3]?.texts('tool').at(-1), '未列入允许列表的编辑工具被拒绝').toContain('Tool "Edit" is disabled by the active tool policy');
    await workspace.expectMissing('copy.txt');
    await workspace.expectFile('notes.txt', 'The meeting is at Pier 14.\n');
  },
);
