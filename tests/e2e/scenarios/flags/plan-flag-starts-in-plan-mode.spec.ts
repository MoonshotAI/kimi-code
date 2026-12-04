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
    expect(requests).toHaveLength(1);
    expect(requests[0]?.remindersSinceReply.join('\n')).toContain('Plan mode is active');
  },
);
