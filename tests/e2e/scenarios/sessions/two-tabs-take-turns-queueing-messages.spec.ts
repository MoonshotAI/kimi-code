import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows both tabs the same conversation when the tabs take turns queueing messages during streamed replies',
  {
    onlyOn: ['web'],
    reason: 'Only Web lets the user open the same running conversation in two tabs of one product.',
  },
  async ({ product, model, secondClient }) => {
    const build = 'Review the build.';
    const checks = 'List the failed checks.';
    const owner = 'Identify the owner.';
    const review = 'Reviewing the build. Review complete.';
    const failure = 'The lint check failed.';
    const team = 'The tooling team owns it.';
    model.script(
      held('review', say(['Reviewing the build.', ' Review complete.']), 1),
      held('checks', say(['The lint check', ' failed.']), 1),
      say(team),
    );

    await product.send(build);
    await model.hold('review').reached();
    const other = await secondClient();
    await other.expectReply('Reviewing the build.');
    await other.queue(checks);
    expect(model.requests('main'), '构建回复尚未结束，另一标签页的消息等待发送').toHaveLength(1);
    model.hold('review').release();

    await model.hold('checks').reached();
    await product.expectReply('The lint check');
    await product.queue(owner);
    expect(model.requests('main'), '检查结果还没说完，原标签页的消息等待发送').toHaveLength(2);
    model.hold('checks').release();

    for (const tab of [product, other]) {
      await tab.expectReply(team);
      await tab.waitIdle();
      for (const text of [build, review, checks, failure, owner, team]) await tab.expectTranscript(text);
    }
    const requests = model.requests('main');
    expect(requests.map(request => request.userTextsSinceReply), '两端的消息按排队次序各发送一次').toEqual([[build], [checks], [owner]]);
    expect(requests[1]?.texts('assistant'), '另一标签页的请求承接完整答复').toEqual([review]);
    expect(requests[2]?.texts('assistant'), '回到原标签页，模型同时看到前两个回合的答复').toEqual([review, failure]);
  },
);
