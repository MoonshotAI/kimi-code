import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows why the local server could not start, and starts it on Retry connection once the user removes the cause',
  {
    serverFolderTaken: true,
    onlyOn: ['desktop'],
    reason: 'Only Desktop keeps a window open with a failure page when its local server cannot start; the terminal UI and kimi acp start no local server, and kimi web exits.',
  },
  async ({ product, model, freeServerFolder }) => {
    await product.expectStartupFailure('server/instances');
    expect(model.requests('main'), '本地服务起不来时一个请求都没发').toHaveLength(0);

    await freeServerFolder();
    await product.retryConnection();

    model.script(say('The local server is up.'));
    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('The local server is up.');
    expect(model.requests('main'), '重试之后这条消息发了一次').toHaveLength(1);
  },
);
