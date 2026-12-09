import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const STARTUP_ENDPOINTS = ['models', 'user-info', 'workspaces', 'usages', 'client-configs', 'resource-configs'] as const;

scenario(
  'restarts signed in and answers the next message while the Kimi account services never answer what the product asks them at startup',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Signed in.'), say('Still answering.'));

    await product.signIn();
    await product.send('Hi there');
    await product.waitIdle();
    await product.expectReply('Signed in.');

    const holds = STARTUP_ENDPOINTS.map((endpoint) => kimi.holdAll(endpoint));
    await product.restart();
    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still answering.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply), '账号服务不响应时重启后的消息仍正常发出').toEqual([['Hi there'], ['Are you still there?']]);
    await expect.poll(() => holds.flatMap((hold) => hold.held()).length, { message: 'Kimi 服务替身确实挂住了至少一个启动请求' }).toBeGreaterThan(0);
  },
);
