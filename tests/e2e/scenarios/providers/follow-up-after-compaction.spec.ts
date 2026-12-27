import { read, say } from '@moonshot-ai/testkit/model';

import { expect, PROTOCOLS, RESPONSES, scenario } from '../../support/scenario';

for (const { name, provider, calls, answer, carries } of [...PROTOCOLS, RESPONSES]) {
  scenario(
    `goes on with tools from the summary after the user compacts the context, on a model with the ${name} protocol`,
    { provider, workspace: { 'east.txt': 'Eastbound E19\n', 'west.txt': 'Westbound W45\n' } },
    async ({ product, model }) => {
      const summary = 'The user is comparing routes. The east route file was read.';
      model.lane('compaction').script(say(summary));
      model.script(
        calls('east', read('east.txt')),
        answer('first', 'The east route is E19.'),
        calls('west', read('west.txt')),
        answer('second', 'The west route is W45.'),
        answer('third', 'Take the east route.'),
      );

      await product.send('Read the east route.');
      await product.waitIdle();
      await product.expectReply('The east route is E19.');
      await product.compact();
      await product.send('Now read the west route.');
      await product.waitIdle();
      await product.expectReply('The west route is W45.');
      await product.send('Which one should I take?');
      await product.waitIdle();
      await product.expectReply('Take the east route.');

      expect(model.requests().map((request) => request.state), '压缩和前后的请求都被模型服务接受').toEqual(Array.from({ length: 6 }, () => 'finished'));
      const requests = model.requests('main');
      expect(requests[2]?.texts('user').some((text) => text.includes(summary)), '压缩后的追问从摘要接着对话').toBe(true);
      expect(requests[2]?.texts('tool'), '压缩前的工具结果不再单独出现').toEqual([]);
      expect(requests[3]?.texts('tool').at(-1), '压缩后读到的文件交给模型').toContain('Westbound W45');
      expect(carries(requests[3]!.rawBody, 'west'), '压缩后新一步的签名和工具结果一起发回').toBe(true);
    },
  );
}
