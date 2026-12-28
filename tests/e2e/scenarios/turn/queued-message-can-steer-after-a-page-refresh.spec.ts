import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'lets a user steer with a queued message after refreshing the page without sending the message again as a new turn',
  { onlyOn: ['web'], reason: 'Only Web can reload the page while the same server keeps generating the response.' },
  async ({ product, model }) => {
    const prompt = 'Plan the migration.';
    const queued = 'Preserve the audit trail.';
    const reply = 'I added a verification step.';
    const next = 'Which step was added?';
    model.script(held('plan', say(['Drafting the plan.', ' The first draft is done.']), 1), say(reply), say('Verify the archive.'));

    await product.send(prompt);
    await model.hold('plan').reached();
    await product.expectReply('Drafting the plan.');
    await product.queue(queued);
    await product.reloadPage();
    await product.expectTranscript(prompt);
    expect(model.requests('main'), '刷新时排队消息尚未发出').toHaveLength(1);

    await product.steerQueued();
    await product.waitIdle();
    await product.expectReply(reply);
    await product.expectTranscript(queued);
    await product.expectAbsent('The first draft is done.');
    await product.send(next);
    await product.waitIdle();
    await product.expectReply('Verify the archive.');

    const requests = model.requests('main');
    expect(requests.map(request => request.state), '插话替代运行中的请求，不再额外执行排队回合').toEqual(['aborted', 'finished', 'finished']);
    expect(requests[1]?.firstUserText, '插话仍属于刷新前的原问题').toBe(prompt);
    expect(requests[1]?.userTextsSinceReply.at(-1), '模型收到的插话与排队内容相同').toBe(queued);
    expect(requests[2]?.texts('user').filter(text => text === queued), '后续历史只包含一份插话').toEqual([queued]);
    expect(requests[2]?.userTextsSinceReply, '后续请求只发送本次追问').toEqual([next]);
  },
);
