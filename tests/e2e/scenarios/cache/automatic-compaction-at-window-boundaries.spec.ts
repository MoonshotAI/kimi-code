import { read, say, withUsage } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, expectCompactionChain, expectSummary, modelConfig, scenario } from '../../support/scenario';

const windows = [
  { size: 131_072, ratio: 0.7, reserve: 50_000, threshold: 81_072 },
  { size: 131_072, ratio: 0.7, threshold: 91_751 },
  { size: 131_072, ratio: 0.85, reserve: 131_072, threshold: 111_412 },
  { size: 131_072, ratio: 0.5, reserve: 131_073, threshold: 65_536 },
  { size: 262_144, ratio: 0.5, threshold: 131_072 },
  { size: 524_288, ratio: 0.85, threshold: 445_645 },
  { size: 1_048_576, ratio: 0.85, threshold: 891_290 },
];

function readAt(total: number, file: string) {
  return withUsage({ input: total - 4_097, cacheRead: 4_096, cacheWrite: 0, output: 1 }, read(file));
}

for (const { size, ratio, reserve, threshold } of windows) {
  scenario(
    `keeps the cache prefix across automatic compaction at exactly ${threshold} tokens in a ${size} token window`,
    {
      workspace: { 'east.txt': 'Eastbound E19\n', 'west.txt': 'Westbound W45\n' },
      config: {
        models: { testkit: { ...modelConfig(DEFAULT_MODEL), maxContextSize: size } },
        loopControl: {
          compaction_trigger_ratio: ratio,
          ...(reserve === undefined ? {} : { reserved_context_size: reserve }),
        },
      },
    },
    async ({ product, model, workspace }) => {
      const summary = 'East and west routes are under review.';
      const question = 'Read east.txt and west.txt for the route check.';
      model.lane('compaction').script(say(summary));
      model.script(
        readAt(threshold - 1, 'east.txt'),
        readAt(threshold, 'west.txt'),
        withUsage({ input: 12_000, cacheRead: 0, output: 5 }, say('Both routes checked.')),
        withUsage({ input: 12_100, cacheRead: 0, output: 5 }, say('Use the east route.')),
      );

      await product.send(question);
      await product.waitIdle();
      expectCompactionChain(model, ['main', 'main', 'compaction', 'rebuilt']);
      await product.expectReply('Both routes checked.');
      await product.send('Which route should I take?');
      await product.waitIdle();
      await product.expectReply('Use the east route.');
      await workspace.expectFile('west.txt', 'Westbound W45\n');

      expectCompactionChain(model, ['main', 'main', 'compaction', 'rebuilt', 'main']);
      const compaction = model.requests('compaction')[0]!;
      expect(compaction.texts('tool')[0], '阈值前一步的真实结果进入压缩请求').toContain('Eastbound E19');
      expect(compaction.view.messages.flatMap(message => message.calls), '触发压缩的末次工具调用保留在摘要后，不进入摘要请求').toHaveLength(1);
      expect(compaction.rawBody.includes('Westbound W45'), '触发压缩的末次工具结果不进入摘要请求').toBe(false);
      for (const request of model.requests('main').slice(2)) {
        expectSummary(request, summary, ['Eastbound E19']);
        expect(request.texts('tool').join('\n'), '触发压缩的末次工具结果原样保留在摘要之后').toContain('Westbound W45');
        expect(request.texts('user').filter(text => text === question), '压缩后原样保留短用户请求一次').toHaveLength(1);
      }
    },
  );
}
