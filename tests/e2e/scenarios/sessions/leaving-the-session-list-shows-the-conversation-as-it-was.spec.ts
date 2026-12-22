import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows the conversation as it was, with the summary of the last turn, when the session gets its title behind the open session list and the user leaves the list with Esc',
  {
    kimiAccount: 'only',
    config: { extra: { auto_session_title: true } },
    except: { desktop: 'The session list stays in the sidebar beside the conversation, so there is nothing to leave.', web: 'The session list stays in the sidebar beside the conversation, so there is nothing to leave.', acp: 'The editor draws its own session list.' },
  },
  async ({ product, model, kimi }) => {
    model.script(say('The build is green.'), say('Still green.'));
    kimi.title('Build status');
    const title = kimi.holdNext('title');

    await product.signIn();
    await product.send('Is the build green?');
    await product.waitIdle();
    await title.reached();
    await product.openSessionList();
    title.release();
    await expect.poll(() => kimi.requests('title')[0]?.state, { message: '会话列表开着时，标题已经送达产品' }).toBe('finished');
    await product.leaveSessionList();
    await product.expectReply('The build is green.');

    await product.expectSessions(['Build status']);
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still green.');
    expect(model.requests('main').map((request) => request.userTextsSinceReply.at(-1)), '离开会话列表后接着对话').toEqual(['Is the build green?', 'And now?']);
  },
);
