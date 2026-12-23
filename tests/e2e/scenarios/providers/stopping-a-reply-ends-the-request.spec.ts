import { held, reply, say, think } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

for (const { name, provider } of [KIMI, ...PROTOCOLS]) {
  scenario(
    `ends the request at the service when the user stops a reply, and answers the next message, on a model with the ${name} protocol`,
    { provider },
    async ({ product, model }) => {
      const pending = reply(think('Counting the days.'), say(['The release takes', ' about nine days.']));
      model.script(held('mid-reply', pending, 2), say('Nine days.'));

      await product.send('How long does the release take?');
      const request = await model.hold('mid-reply').reached();
      await product.expectReply('The release takes');
      await product.stop();
      await product.waitIdle();
      await expect.poll(() => request.state, { message: '停止后，模型服务那头的连接也断开，不再继续生成' }).toBe('aborted');
      model.hold('mid-reply').release();

      await product.send('Give me a number.');
      await product.waitIdle();
      await product.expectReply('Nine days.');
      expect(model.requests('main').map(({ state }) => state), '停下的请求没有完成，追问被模型服务接受').toEqual(['aborted', 'finished']);
    },
  );
}
