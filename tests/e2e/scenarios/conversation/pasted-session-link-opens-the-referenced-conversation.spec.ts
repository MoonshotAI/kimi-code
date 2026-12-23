import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends a pasted session link with the correct reference and follows it back to the source conversation',
  {
    onlyOn: ['web', 'desktop'],
    reason: 'Session mentions are available in the graphical composer with the experimental setting enabled.',
    clipboard: true,
    config: { extra: { experimental: { cli: { session_mentions: true }, desktop: { session_mentions: true } } } },
  },
  async ({ product, model }) => {
    const title = 'Pier schedule';
    const comment = 'Check this plan.';
    model.script(say('Arrival at dawn.'), say('Separate chat.'), say('Plan reviewed.'), say('At sunrise.'));
    await product.send(title);
    await product.waitIdle();
    await product.expectReply('Arrival at dawn.');
    await product.newSession();
    await product.send('Start a review.');
    await product.waitIdle();
    await product.pasteSessionLink(title, comment);
    await product.waitIdle();
    await product.expectReply('Plan reviewed.');
    const review = model.requests('main')[2]!;
    const sent = review.texts('user').join('\n');
    const references = [...sent.matchAll(/<session id="([^"]+)" title="([^"]+)" log="([^"]+)" \/>/gu)];
    expect(references, '当前请求只引用一个会话').toHaveLength(1);
    const [, id, label, log] = references[0]!;
    expect(label, '引用的标题属于原会话').toBe(title);
    expect(log, '日志指向同一会话').toContain(`/${id}/agents/main/wire.jsonl`);
    expect(sent, '实际请求保留用户问题').toContain(comment);
    expect(review.texts('assistant'), '链接没有将另一会话的回答并入历史').toEqual(['Separate chat.']);
    await product.followSessionLink(title);
    await product.expectReply('Arrival at dawn.');
    await product.send('What time?');
    await product.waitIdle();
    await product.expectReply('At sunrise.');
    const requests = model.requests('main');
    expect(requests, '粘贴和跳转没有额外请求').toHaveLength(4);
    expect(requests[3]?.texts('assistant'), '点击链接后在原会话追问，评审没有串入').toEqual(['Arrival at dawn.']);
  },
);
