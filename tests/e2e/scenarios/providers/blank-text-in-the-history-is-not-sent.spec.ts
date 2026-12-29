import { edit, read, reply, say } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

for (const { name, provider, calls, answer } of [KIMI, ...PROTOCOLS]) {
  scenario(
    `goes on, compacts and answers after the model wrote only blank lines before its tool calls, on a model with the ${name} protocol`,
    { provider, workspace: { 'route.txt': 'gate 4\n' }, config: { defaultPermissionMode: 'auto' } },
    async ({ product, model, workspace }) => {
      const blank = (step: ReturnType<typeof read>) => reply(say('\n\n'), step);
      model.lane('compaction').script(say('The user leaves from gate 5.'));
      model.script(
        blank(read('route.txt')),
        calls('change', edit({ path: 'route.txt', old_string: '4', new_string: '5' })),
        answer('first', 'You leave from gate 5.'),
        answer('second', 'Yes, gate 5.'),
      );

      await product.send('Move me to gate 5.');
      await product.waitIdle();
      await product.expectReply('You leave from gate 5.');
      await workspace.expectFile('route.txt', 'gate 5\n');
      await product.compact();
      await product.send('Gate 5?');
      await product.waitIdle();
      await product.expectReply('Yes, gate 5.');

      expect(model.requests('main').slice(1, 3).map((request) => request.texts('tool')[0]), '空行后面的工具结果仍交给模型').toEqual([expect.stringContaining('gate 4'), expect.stringContaining('gate 4')]);
      expect(model.requests().map(({ lane, state }) => [lane, state]), '对话和压缩的请求都被模型服务接受').toEqual([['main', 'finished'], ['main', 'finished'], ['main', 'finished'], ['compaction', 'finished'], ['main', 'finished']]);
    },
  );
}
