import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'names a signed-in session with the title the account writes after its first turn, and keeps the name after a restart and another turn',
  {
    kimiAccount: 'only',
    config: { extra: { auto_session_title: true } },
    except: { acp: 'kimi acp never asks the account for a session title: the editor names its own sessions.' },
  },
  async ({ product, model, kimi }) => {
    model.script(say('The parser reads tokens.'), say('The lexer splits words.'));
    kimi.title('Parser walkthrough');

    await product.signIn();
    await product.send('Describe the parser.');
    await product.waitIdle();
    await product.expectReply('The parser reads tokens.');
    await expect.poll(() => kimi.requests('title').length, { message: '第一个回合结束后，产品向账号要了标题', timeout: 30_000 }).toBe(1);
    await product.expectSessions(['Parser walkthrough']);

    await product.restart();
    await product.expectSessions(['Parser walkthrough']);
    await product.send('And the lexer?');
    await product.waitIdle();
    await product.expectReply('The lexer splits words.');
    await product.expectSessions(['Parser walkthrough']);
    const asked = kimi.requests('title');
    expect(asked, '拿到标题之后不再向账号要，重启后接着聊也不要').toHaveLength(1);
    expect(asked[0]?.body, '要标题时带上了第一回合的内容').toContain('Describe the parser.');
  },
);
