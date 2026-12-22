import { read } from '@moonshot-ai/testkit/model';

import { expect, PROTOCOLS, scenario } from '../../support/scenario';

for (const { name, provider, calls, answer } of PROTOCOLS) {
  scenario(
    `goes on with an older session in which the model called a tool without arguments, on a model with the ${name} protocol`,
    { provider, releasedSession: '2.7.2', workspace: { 'route.txt': 'gate 4\n' } },
    async ({ product, model, releasedSession }) => {
      model.script(calls('route', read('route.txt')), answer('first', 'You leave from gate 4.'));

      await product.openSession(releasedSession.title);
      await product.expectReply(releasedSession.lastAnswer);
      await product.send('Where do I leave?');
      await product.waitIdle();
      await product.expectReply('You leave from gate 4.');

      const requests = model.requests('main');
      expect(requests.map((request) => request.state), '带着旧历史的请求被模型服务接受').toEqual(['finished', 'finished']);
      expect(requests[0]?.view.messages.flatMap((message) => message.calls).map((call) => [call.name, call.arguments]), '旧的调用还在，参数是空对象').toEqual([['TodoList', '{}']]);
    },
  );
}
