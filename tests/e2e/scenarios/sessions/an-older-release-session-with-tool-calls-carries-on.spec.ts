import { read, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

function pictures(request: ModelRequest): number {
  return request.view.messages.flatMap((message) => message.parts).filter((part) => part.type === 'image').length;
}

for (const version of ['2.4.1', '2.7.2']) {
  for (const { name, provider, calls, answer } of [KIMI, ...PROTOCOLS]) {
    scenario(
      `goes on with a session of release ${version} in which the model called a tool without arguments and read a picture, on a model with the ${name} protocol`,
      { provider, releasedSession: version, workspace: { 'route.txt': 'gate 4\n' } },
      async ({ product, model, releasedSession }) => {
        model.script(calls('route', read('route.txt')), answer('first', 'You leave from gate 4.'));

        await product.newSession();
        await product.openSession(releasedSession.title);
        await product.expectReply(releasedSession.lastAnswer);
        await product.send('Where do I leave?');
        await product.waitIdle();
        await product.expectReply('You leave from gate 4.');

        const requests = model.requests('main');
        expect(requests.map((request) => request.state), '带着旧历史的请求被模型服务接受').toEqual(['finished', 'finished']);
        expect(requests[0]?.view.messages.flatMap((message) => message.calls).map((call) => call.name), '旧的工具调用还在').toEqual(['TodoList', 'ReadMediaFile']);
        expect(requests.map(pictures), '旧会话里的图片，模型仍看得到').toEqual([1, 1]);
      },
    );
  }
}
