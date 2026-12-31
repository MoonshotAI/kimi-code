import { httpError, say } from '@moonshot-ai/testkit/model';

import { expect, expectSummary, scenario } from '../../support/scenario';

const reason = 'the provider rejected the compaction as too long, and the retry leaves out the oldest message';

scenario(
  'reuses the compacted prefix after a rejected summary, a shorter retry and a restart',
  {},
  async ({ product, model }) => {
    const task = 'Prepare the shipping manifest.';
    const summary = 'The manifest has been prepared.';
    model.script(say('Manifest drafted.'), say('Cargo checked.'), say('Dispatch approved.'));
    await product.send(task);
    await product.waitIdle();
    await product.expectReply('Manifest drafted.');

    model.expectCacheBreak(reason, { at: 'history' });
    model.lane('compaction').script(httpError(400, { message: 'Context length exceeded' }), say(summary));
    await product.compact();
    await product.send('Check the cargo.');
    await product.waitIdle();
    await product.expectReply('Cargo checked.');
    await product.restart();
    await product.send('Approve dispatch.');
    await product.waitIdle();
    await product.expectReply('Dispatch approved.');

    const entries = model.promptCache().filter(entry => entry.role === 'main' || entry.role === 'compaction');
    expect(entries.map(entry => entry.role), '仅重试一次，随后继续会话').toEqual(['main', 'compaction', 'compaction', 'main', 'main']);
    expect(entries.map(entry => entry.rejected), '仅首次摘要请求被拒绝').toEqual([false, true, false, false, false]);
    expect(entries.map(entry => entry.baseline), '拒绝请求不能成为重试或后续请求的基线').toEqual([undefined, entries[0]!.request, entries[0]!.request, entries[0]!.request, entries[3]!.request]);
    expect(entries.map(entry => entry.break?.part), '仅缩短重试和重建历史允许历史断点').toEqual([undefined, undefined, 'history', 'history', undefined]);
    expect(entries[2]!.explanation, '重试断点由供应商拒绝解释').toBe(reason);
    expect(entries[3]!.explanation, '重建断点由成功摘要解释').toBe('the history restarts after compaction');
    const [full, retry] = model.requests('compaction');
    expect(full!.texts('user'), '完整压缩请求带原始任务').toContain(task);
    expect(retry!.view.messages.length, '被拒后缩短摘要请求').toBeLessThan(full!.view.messages.length);
    expect(retry!.texts('assistant'), '缩短请求仍带最近回答').toContain('Manifest drafted.');
    for (const request of model.requests('main').slice(1)) {
      expectSummary(request, summary, ['Manifest drafted.']);
      expect(request.texts('user').filter(text => text === task), '缩短重试不丢掉原始用户任务').toHaveLength(1);
    }
  },
);
