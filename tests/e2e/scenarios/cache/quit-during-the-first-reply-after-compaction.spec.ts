import { held, say, withUsage, write } from '@moonshot-ai/testkit/model';

import { expect, expectCompactionChain, expectSummary, scenario } from '../../support/scenario';

scenario(
  'keeps a compacted history when the user quits during the first reply after rejecting a write',
  { outsideGit: 'A write can be rejected only when it asks.' },
  async ({ product, model, workspace }) => {
    const correction = 'Keep the report in memory only.';
    const summary = 'The report is ready for review.';
    model.script(
      withUsage({ input: 235_000, output: 25, cacheRead: 0 }, write({ path: 'report.txt', content: 'report' })),
      held('preview', say(['Previewing the report.', ' Report preview complete.']), 1),
      say('Kept in memory.'),
      say('No file saved.'),
    );
    model.lane('compaction').script(say(summary));
    await product.send('Prepare a report.');
    await product.expectApproval({ name: 'Write', target: 'report.txt' });
    await product.reject();
    const preview = await model.hold('preview').reached();
    expectSummary(preview, summary);
    await product.restartDuringTurn();
    expect(preview.state, '退出时压缩后第一份回复被打断').toBe('aborted');
    await product.waitIdle();
    await product.send(correction);
    await product.waitIdle();
    await product.expectReply('Kept in memory.');
    await product.restart();
    await product.send('Was a file saved?');
    await product.waitIdle();
    await product.expectReply('No file saved.');
    await workspace.expectMissing('report.txt');
    expectCompactionChain(model, ['main', 'compaction', 'rebuilt', 'main', 'main']);
    expect(model.requests('compaction')[0]!.rawBody.includes(correction), '中断后的新修正不属于已处理的历史').toBe(false);
    expect(model.requests('main')[3]!.texts('assistant'), '第二次重启仍保留对修正的确认').toContain('Kept in memory.');
    for (const request of model.requests('main').slice(2)) {
      expectSummary(request, summary, ['Report preview complete.']);
      expect(request.texts('user').filter(text => text === correction), '修正只保留一次').toHaveLength(1);
    }
  },
);
