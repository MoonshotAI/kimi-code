import { FAKE_PROVIDER_DEFAULTS, say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

for (const { name, provider, answer } of [KIMI, ...PROTOCOLS]) {
  const window = name === KIMI.name ? FAKE_PROVIDER_DEFAULTS.maxContextSize : 200_000;
  const share = (part: number) => Math.round(window * part);
  scenario(
    `compacts when cached and new tokens together fill the window, and not before, on a model with the ${name} protocol`,
    { provider: { ...provider, maxContextSize: window } },
    async ({ product, model }) => {
      model.lane('compaction').script(say('The traveller asked about trains.'));
      model.script(
        withUsage({ input: share(0.05), output: 20, cacheRead: share(0.5) }, answer('train', 'Take the ten o’clock train.')),
        withUsage({ input: share(0.025), output: 20, cacheRead: share(0.9) }, answer('platform', 'It leaves from platform two.')),
        withUsage({ input: 5_000, output: 20 }, answer('exit', 'Take the west exit.')),
      );

      await product.send('Which train do I take?');
      await product.waitIdle();
      await product.expectReply('Take the ten o’clock train.');
      await product.send('From which platform?');
      await product.waitIdle();
      await product.expectReply('It leaves from platform two.');
      await product.send('Which exit do I take?');
      await product.waitIdle();
      await product.expectReply('Take the west exit.');

      expect(model.requests().map((request) => request.lane), '用到一半多时不压缩，快满时压缩一次').toEqual(['main', 'main', 'compaction', 'main']);
    },
  );
}
