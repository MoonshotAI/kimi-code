import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Check the deploy script.';
const OFFLINE = 'Now check the rollback script.';
const LAST = 'Which of the two runs first?';

function sentByUser(texts: readonly string[] | undefined): string[] {
  return (texts ?? []).filter((text) => [FIRST, OFFLINE, LAST].some((sent) => text.includes(sent)));
}

scenario(
  'refuses a message while kimi web is stopped and keeps it in the input; once kimi web runs again the open page reconnects by itself and the message goes out once',
  {
    onlyOn: ['web'],
    reason:
      'Only kimi web runs its server as a process of its own that the user can stop and start again while the page stays open; Desktop runs its server inside the app, and the terminal UI and ACP end the conversation with their process.',
  },
  async ({ product, model }) => {
    model.script(say('The deploy script looks fine.'), say('The rollback script looks fine too.'), say('The deploy script runs first.'));

    await product.send(FIRST);
    await product.waitIdle();
    await product.expectReply('The deploy script looks fine.');

    await product.stopServer();
    await product.sendWithoutServer(OFFLINE);
    expect(model.requests('main'), '服务停止期间发送不会请求模型').toHaveLength(1);

    await product.startServer();
    await product.submit(OFFLINE);
    await product.waitIdle();
    await product.expectReply('The rollback script looks fine too.');
    const resent = model.requests('main')[1];
    expect(sentByUser(resent?.texts('user')), '服务恢复后原消息与重新提交的消息各有一份').toEqual([FIRST, OFFLINE]);
    expect(resent?.texts('assistant'), '服务恢复后模型仍收到此前的回复').toEqual(['The deploy script looks fine.']);

    await product.restart();
    await product.expectTranscript(OFFLINE);
    await product.send(LAST);
    await product.waitIdle();
    await product.expectReply('The deploy script runs first.');
    expect(sentByUser(model.requests('main')[2]?.texts('user')), '重启后离线时的消息在历史中只出现一次').toEqual([FIRST, OFFLINE, LAST]);
  },
);
