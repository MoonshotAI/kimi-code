import { say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, reportedContext, scenario } from '../../support/scenario';

scenario(
  'goes back to an earlier prompt the user picks: that prompt returns to the input and every later turn leaves the conversation',
  { except: { acp: 'ACP has no request to withdraw a message, and an editor keeps its own input.' } },
  async ({ product, model }) => {
    const kept = 'Name a river.';
    const picked = 'Name a mountain.';
    const later = 'Name a desert.';
    model.script(say('The Loire.'), say('Mont Blanc.'), withUsage({ input: 90_000, output: 500 }, say('The Gobi.')), say('The Matterhorn.'), say('It is in the Alps.'));

    for (const prompt of [kept, picked, later]) {
      await product.send(prompt);
      await product.waitIdle();
    }
    await product.expectReply('The Gobi.');
    await product.expectContextUsage(90_500);

    await product.undo(picked);
    await product.expectComposer(picked);
    await product.expectReply('The Loire.');
    await product.expectTranscript(later, 0);
    await product.expectTranscript('The Gobi.', 0);
    await product.expectContextUsage(reportedContext(model.requests('main')[0]));

    model.expectCacheBreak('undo rewrites the history', { at: 'history', keepsBefore: picked });
    await product.submit(picked);
    await product.waitIdle();
    await product.expectReply('The Matterhorn.');
    await product.restart();
    await product.expectTranscript('The Gobi.', 0);
    await product.send('Where is it?');
    await product.waitIdle();
    await product.expectReply('It is in the Alps.');

    const [, , , resent, afterRestart] = model.requests('main');
    expect(resent?.texts('assistant'), '撤回到较早的一条后，模型只收到那一条之前的回复').toEqual(['The Loire.']);
    expect(resent?.texts('user'), '撤回到较早的一条后，后面的提示不再交给模型').not.toContain(later);
    expect(resent?.texts('user').filter((text) => text === picked), '重新提交的提示只出现一次').toHaveLength(1);
    expect(afterRestart?.texts('assistant'), '重启后被撤回的回合没有回来').toEqual(['The Loire.', 'The Matterhorn.']);
    expect(afterRestart?.texts('user'), '重启后被撤回的提示没有回来').not.toContain(later);
  },
);
