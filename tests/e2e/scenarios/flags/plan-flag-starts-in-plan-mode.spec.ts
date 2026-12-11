import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'starts in plan mode when the user passes --plan',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI is started from a shell with command-line arguments.',
    args: ['--plan'],
  },
  async ({ product, model }) => {
    model.script(say('First I would read the code.'));

    await product.send('How would you add a cache?');
    await product.waitIdle();
    await product.expectReply('First I would read the code.');

    const requests = model.requests('main');
    expect(requests, '--plan 启动后问题只请求模型一次').toHaveLength(1);
    expect(requests[0]?.remindersSinceReply.join('\n'), '--plan 启动的首次请求就提醒处于计划模式').toContain('Plan mode is active');
  },
);
