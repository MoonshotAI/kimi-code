import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'applies the configured tool list to the first turn and shows the allowed read',
  {
    workspace: { 'notes.txt': 'The meeting is at Pier 14.\n' },
    config: { defaultPermissionMode: 'auto', extra: { tools: { enabled: ['Read', 'Write'], disabled: ['Write'] } } },
  },
  async ({ product, model }) => {
    model.script(read('notes.txt'), say('The meeting is at the pier.'));
    await product.send('Where is the meeting? Check notes.txt.');
    await product.waitIdle();
    await product.expectReply('The meeting is at the pier.');
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    const requests = model.requests('main');
    expect(requests, '首轮读取文件后只需一次回答').toHaveLength(2);
    for (const request of requests) expect(request.tools, '允许列表先限定范围，禁用列表再排除写入').toEqual(['Read']);
    expect(requests[1]?.texts('tool').at(-1), '允许的工具能读到正文').toContain('The meeting is at Pier 14.');
  },
);
