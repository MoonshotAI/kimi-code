import { call, finishWith, held, reply, say, write } from '@moonshot-ai/testkit/model';

import { expect, PROTOCOLS, scenario } from '../../support/scenario';

const [anthropic] = PROTOCOLS;

for (const [name, provider] of [['a Kimi', undefined], ['an Anthropic', anthropic!.provider]] as const) {
  scenario(
    `goes on after ${name} model was cut off by its output limit in the middle of a tool call`,
    { provider, config: { defaultPermissionMode: 'auto' } },
    async ({ product, model, workspace }) => {
      model.script(
        finishWith('truncated', reply(say('Writing the report.'), call('Write', {}, { rawArguments: '{"path":"report.txt","content":"line on' }))),
        held('second try', write({ path: 'report.txt', content: 'line one\n' })),
        say('The report is written.'),
        say('It has one line.'),
      );

      await product.send('Write the report.');
      await model.hold('second try').reached();
      await workspace.expectMissing('report.txt');
      model.hold('second try').release();
      await product.waitIdle();
      await product.expectReply('The report is written.');
      await workspace.expectFile('report.txt', 'line one\n');
      await product.restart();
      await product.send('How long is it?');
      await product.waitIdle();
      await product.expectReply('It has one line.');

      expect(model.requests('main')[1]?.texts('tool'), '模型得知那次调用不完整、没有执行').toEqual([expect.stringMatching(/argument/i)]);
      expect(model.requests('main').map((request) => request.state), '被截断的工具调用留在历史里，之后的请求仍被接受').toEqual(Array.from({ length: 4 }, () => 'finished'));
    },
  );
}
