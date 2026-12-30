import { held, read, say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const LOG = Array.from({ length: 50 }, (_, line) => Array.from({ length: 45 }, (_event, event) => `{"id":${line * 100 + event},"path":"/var/log/app"}`).join(',')).join('\n');

scenario(
  'does not compact a half-full conversation because the user stopped a reply',
  // The size the product estimates itself after a stop comes from the real text, so the window is small enough for two logs to half fill it.
  { provider: { maxContextSize: 100_000 }, workspace: { 'a.log': LOG, 'b.log': LOG } },
  async ({ product, model }) => {
    model.script(
      read('a.log'),
      read('b.log'),
      withUsage({ input: 45_000, output: 20 }, say('Both logs look fine.')),
      held('mid-reply', say(['The first line', ' is about an app.']), 1),
      withUsage({ input: 45_100, output: 20 }, say('It is an app log.')),
    );

    await product.send('Read a.log and b.log.');
    await product.waitIdle();
    await product.send('What is in the first line?');
    await model.hold('mid-reply').reached();
    await product.expectReply('The first line');
    await product.stop();
    await product.waitIdle();
    model.hold('mid-reply').release();
    await product.send('Just tell me the kind of log.');
    await product.waitIdle();
    await product.expectReply('It is an app log.');

    expect(model.requests().map((request) => request.lane), '停止回复后没有多出一次压缩').toEqual(['main', 'main', 'main', 'main', 'main']);
  },
);
