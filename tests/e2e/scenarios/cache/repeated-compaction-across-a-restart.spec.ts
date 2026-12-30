import { read, say, withUsage } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, expectCompactionChain, expectSummary, expectTrailingStub, modelConfig, scenario } from '../../support/scenario';

const files = { 'a.txt': 'Batch A92\n', 'b.txt': 'Batch B31\n', 'c.txt': 'Batch C76\n' };
const summaries = ['First batch indexed.', 'Two batches indexed.', 'Index covers all batches.'];

for (const size of [131_072, 262_144]) {
  scenario(
    `keeps the prefix through three automatic compactions in one turn, a restart and manual compaction in a ${size} token window`,
    {
      workspace: files,
      config: {
        models: { testkit: { ...modelConfig(DEFAULT_MODEL), maxContextSize: size } },
        loopControl: { compaction_trigger_ratio: 0.5 },
      },
    },
    async ({ product, model, workspace }) => {
      const task = 'Index a.txt, b.txt and c.txt in order.';
      const manual = 'The index has passed review.';
      const review = 'Review the index.';
      model.lane('compaction').script(...summaries.map(summary => say(summary)), say(manual));
      model.script(
        ...Object.keys(files).map((file, index) => withUsage({ input: Math.floor(size * 0.9) + index, cacheRead: 0, output: 1 }, read(file))),
        ...['Index complete.', 'Review successful.', 'Ready to publish.', 'No issues found.'].map(text => withUsage({ input: 10_000, cacheRead: 0, output: 5 }, say(text))),
      );

      await product.send(task);
      await product.waitIdle();
      await product.expectReply('Index complete.');
      expectCompactionChain(model, ['main', 'compaction', 'rebuilt', 'compaction', 'rebuilt', 'compaction', 'rebuilt']);
      for (const [index, summary] of summaries.entries()) {
        const compaction = model.requests('compaction')[index]!;
        expectTrailingStub(compaction);
        if (index > 0) expectSummary(compaction, summaries[index - 1]!, summaries.slice(0, index - 1));
        const first = model.requests('main')[index + 1]!;
        expectSummary(first, summary, [...summaries.slice(0, index), ...Object.values(files).map(text => text.trim())]);
        expect(first.texts('user').filter(text => text === task), '连续压缩保留且只保留一份原始任务').toHaveLength(1);
      }

      await product.restart();
      await product.expectReply('Index complete.');
      await product.send(review);
      await product.waitIdle();
      await product.expectReply('Review successful.');
      await product.compact();
      await product.send('Can we publish?');
      await product.waitIdle();
      await product.expectReply('Ready to publish.');
      await product.send('Any issues?');
      await product.waitIdle();
      await product.expectReply('No issues found.');
      await workspace.expectFile('c.txt', files['c.txt']);

      expectCompactionChain(model, ['main', 'compaction', 'rebuilt', 'compaction', 'rebuilt', 'compaction', 'rebuilt', 'main', 'compaction', 'rebuilt', 'main']);
      const requests = model.requests('main');
      expectSummary(requests[4]!, summaries[2]!, summaries.slice(0, 2));
      expect(requests[4]!.texts('assistant').filter(Boolean), '重启只带回最后一次自动压缩后的答复').toEqual(['Index complete.']);
      for (const request of requests.slice(5)) {
        expectSummary(request, manual, [...summaries, 'Index complete.']);
        expect(request.texts('assistant'), '再次手动压缩在摘要后原样保留最近一步回答').toContain('Review successful.');
        expect(request.texts('user').filter(text => text === task || text === review), '再次手动压缩按原顺序保留任务和审阅要求').toEqual([task, review]);
      }
    },
  );
}
