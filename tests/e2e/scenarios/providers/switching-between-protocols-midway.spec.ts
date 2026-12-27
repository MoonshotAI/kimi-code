import { edit, read, reply, say } from '@moonshot-ai/testkit/model';

import { expect, PROTOCOLS, RESPONSES, scenario } from '../../support/scenario';

for (const { name, provider, calls, answer, carries } of [...PROTOCOLS, RESPONSES]) {
  scenario(
    `carries a conversation with tools from a model with the ${name} protocol to a Kimi model and back`,
    { provider, workspace: { 'route.txt': 'gate 4\n', 'plan.txt': 'leave at noon\n' }, config: { defaultPermissionMode: 'auto' } },
    async ({ product, model, configure, workspace }) => {
      model.script(
        calls('route', read('route.txt'), read('plan.txt')),
        answer('first', 'Leave at noon from gate 4.'),
        reply(edit({ path: 'plan.txt', old_string: 'noon', new_string: 'one' }), read('route.txt')),
        say('The plan now says one.'),
        calls('check', read('plan.txt')),
        answer('last', 'The plan is up to date.'),
      );

      await configure((config) => ({
        ...config,
        providers: { ...config.providers, kimi: { type: 'kimi', apiKey: 'sk-testkit', baseUrl: model.baseUrl } },
        models: { ...config.models, second: { provider: 'kimi', model: 'second-model', maxContextSize: 262_144, capabilities: ['thinking', 'tool_use'] } },
      }));
      await product.restart();
      await product.send('When and where do I leave?');
      await product.waitIdle();
      await product.expectReply('Leave at noon from gate 4.');

      await product.switchModel('second-model');
      await product.send('Make it one.');
      await product.waitIdle();
      await product.expectReply('The plan now says one.');
      await workspace.expectFile('plan.txt', 'leave at one\n');

      await product.switchModel(provider.modelName);
      await product.send('Check the plan.');
      await product.waitIdle();
      await product.expectReply('The plan is up to date.');

      const requests = model.requests('main');
      const [first, second] = [provider.modelName, 'second-model'];
      expect(requests.map((request) => request.view.model), '切到 Kimi 模型再切回').toEqual([first, first, second, second, first, first]);
      expect(requests.map((request) => request.state), '每次切换后的请求都被模型服务接受').toEqual(Array.from({ length: 6 }, () => 'finished'));
      expect(requests[2]?.texts('tool'), '切换后带着之前的工具结果').toEqual([expect.stringContaining('gate 4'), expect.stringContaining('leave at noon')]);
      expect(requests[4]?.texts('tool'), '切回后带着两个模型的全部工具结果').toHaveLength(4);
      expect(carries(requests[5]!.rawBody, 'check'), '切回后新一步的签名和工具结果一起发回').toBe(true);
    },
  );
}
