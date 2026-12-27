import { say } from '@moonshot-ai/testkit/model';

import { expect, referencedSession, scenario } from '../../support/scenario';

scenario(
  'follows references in opposite directions and checks each model target against the opened conversation',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The graphical composer can paste a session link and the user can follow it from the transcript.',
    clipboard: true,
    config: { extra: { experimental: { cli: { session_mentions: true }, desktop: { session_mentions: true } } } },
  },
  async ({ product, model }) => {
    const east = 'Eastern pier';
    const west = 'Western pier';
    const toEast = 'Read the eastern report.';
    const toWest = 'Read the western report.';
    model.script(say('Cedar arrived.'), say('Ash arrived.'), say('Checked the east.'), say('Checked the west.'), say('At the western pier.'));
    await product.send(east);
    await product.waitIdle();
    await product.expectReply('Cedar arrived.');
    await product.newSession();
    await product.send(west);
    await product.waitIdle();
    await product.expectReply('Ash arrived.');

    await product.pasteSessionLink(east, toEast);
    await product.waitIdle();
    await product.expectReply('Checked the east.');
    const first = model.requests('main')[2]!;
    const eastId = referencedSession(first.userTextsSinceReply, east, toEast);
    expect(first.texts('assistant'), '西侧会话引用东侧后仍只包含西侧的原回答').toEqual(['Ash arrived.']);
    await product.followSessionLink(east);
    await product.expectReply('Cedar arrived.');
    await product.expectSessionTarget('Cedar arrived.', eastId);

    await product.pasteSessionLink(west, toWest);
    await product.waitIdle();
    await product.expectReply('Checked the west.');
    const second = model.requests('main')[3]!;
    const westId = referencedSession(second.userTextsSinceReply, west, toWest);
    expect(westId, '反向粘贴使用另一个真实会话的标识').not.toBe(eastId);
    expect(second.texts('assistant'), '回到东侧后没有复制西侧会话的回答').toEqual(['Cedar arrived.']);
    await product.followSessionLink(west);
    await product.expectReply('Checked the east.');
    await product.expectSessionTarget('Ash arrived.', westId);
    await product.send('Where are we?');
    await product.waitIdle();
    await product.expectReply('At the western pier.');
    const requests = model.requests('main');
    expect(requests, '两次跳转均未重复提交或触发额外请求').toHaveLength(5);
    expect(requests[4]?.texts('assistant'), '往返后只延续西侧的两次回答').toEqual(['Ash arrived.', 'Checked the east.']);
  },
);
