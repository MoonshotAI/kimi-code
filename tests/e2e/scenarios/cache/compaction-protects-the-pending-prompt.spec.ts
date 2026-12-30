import { finishWith, say, withUsage } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, expectSummary, modelConfig, scenario } from '../../support/scenario';

scenario(
  'keeps a pending correction outside both summary attempts when a nearly full window truncates the first summary',
  { config: { models: { testkit: { ...modelConfig(DEFAULT_MODEL), maxContextSize: 131_072 } } } },
  async ({ product, model }) => {
    const task = 'Prepare a plan for the regional release.';
    const correction = 'Exclude the north coast and keep the inland route.';
    const partial = 'Unfinished regional plan';
    const summary = 'A regional plan is in progress.';
    model.script(withUsage({ input: 130_000, output: 5, cacheRead: 0 }, say('The first draft is ready.')), say('Route updated.'), say('Inland only.'));
    model.lane('compaction').script(finishWith('truncated', say(partial)), say(summary));

    await product.send(task);
    await product.waitIdle();
    await product.expectReply('The first draft is ready.');
    expect(model.requests('compaction'), '下一轮开始前还没有压缩').toHaveLength(0);
    await product.send(correction);
    await product.waitIdle();
    await product.expectReply('Route updated.');
    await product.restart();
    await product.send('Which route remains?');
    await product.waitIdle();
    await product.expectReply('Inland only.');

    const attempts = model.requests('compaction');
    expect(attempts, '摘要截断只重试一次').toHaveLength(2);
    expect(attempts[0]!.texts('user'), '完整摘要请求含原始任务').toContain(task);
    expect(attempts[1]!.view.messages.length, '重试必须缩短历史').toBeLessThan(attempts[0]!.view.messages.length);
    for (const attempt of attempts) {
      expect(attempt.rawBody.includes(correction), '待处理的修正不送入任何一次摘要请求').toBe(false);
      expect(attempt.texts('assistant'), '摘要请求保留最近一条回答').toContain('The first draft is ready.');
    }
    for (const request of model.requests('main').slice(1)) {
      expectSummary(request, summary, [partial, 'The first draft is ready.']);
      expect(request.texts('user').filter(text => text === correction), '修正原文只保留一次').toHaveLength(1);
      expect(request.rawBody.indexOf(correction), '新修正排在最终摘要后面').toBeGreaterThan(request.rawBody.indexOf(summary));
    }
    const entries = model.promptCache().filter(entry => entry.role === 'main' || entry.role === 'compaction');
    expect(entries.map(entry => entry.role), '两次摘要请求之后只有恢复对话和重启追问').toEqual(['main', 'compaction', 'compaction', 'main', 'main']);
    expect(entries.map(entry => entry.rejected), '截断响应已返回用量，区别于 HTTP 拒绝').toEqual([false, false, false, false, false]);
    expect(entries.map(entry => entry.baseline), '重试及重建都以最近主请求为基线').toEqual([undefined, entries[0]!.request, entries[0]!.request, entries[0]!.request, entries[3]!.request]);
    expect(entries.map(entry => entry.break?.part), '缩短重试及重建只可改变历史，重启不再断开').toEqual([undefined, undefined, 'history', 'history', undefined]);
  },
);
