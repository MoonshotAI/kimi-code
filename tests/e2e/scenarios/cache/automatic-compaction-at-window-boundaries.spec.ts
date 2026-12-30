import { kimiModelOptions, read, say, withUsage, type KimiModelId } from '@moonshot-ai/testkit/model';

import { COMMON_KIMI_MODELS, expect, expectCompactionChain, expectSummary, scenario } from '../../support/scenario';

const SMALLER_WINDOW = 'k3-256k';

const windows = [
  ...COMMON_KIMI_MODELS.map((name) => ({ name, threshold: 891_290 })),
  { name: SMALLER_WINDOW, ratio: 0.7, reserve: 100_000, threshold: 162_144 },
  { name: SMALLER_WINDOW, ratio: 0.7, threshold: 183_501 },
  { name: SMALLER_WINDOW, ratio: 0.85, reserve: 262_144, threshold: 222_823 },
  { name: SMALLER_WINDOW, ratio: 0.5, reserve: 262_145, threshold: 131_072 },
] as const satisfies readonly { name: KimiModelId; ratio?: number; reserve?: number; threshold: number }[];

function readAt(total: number, file: string) {
  return withUsage({ input: total - 4_097, cacheRead: 4_096, cacheWrite: 0, output: 1 }, read(file));
}

for (const { name, threshold, ...settings } of windows) {
  const { ratio, reserve } = { ratio: undefined, reserve: undefined, ...settings };
  const provider = kimiModelOptions(name);
  scenario(
    `keeps the cache prefix across automatic compaction at exactly ${threshold} tokens in the ${provider.maxContextSize} token window of ${name}`,
    {
      workspace: { 'east.txt': 'Eastbound E19\n', 'west.txt': 'Westbound W45\n' },
      provider,
      config: {
        loopControl: {
          ...(ratio === undefined ? {} : { compaction_trigger_ratio: ratio }),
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
