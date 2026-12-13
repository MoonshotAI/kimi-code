import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PRINT_SESSION_ONLY_IN_THE_CLI = 'The released session was written by kimi -p, so it has no title and no last prompt: the Desktop and Web session lists leave it out, and ACP lists it without a title, which openSession() cannot pick. See the README.';

scenario(
  'opens a session the last released version wrote, shows where it ended, and carries on with its history in the request',
  { releasedSession: true, except: { desktop: PRINT_SESSION_ONLY_IN_THE_CLI, web: PRINT_SESSION_ONLY_IN_THE_CLI, acp: PRINT_SESSION_ONLY_IN_THE_CLI } },
  async ({ product, model, releasedSession }) => {
    model.script(say(releasedSession.continueAnswer));

    await product.openSession(releasedSession.id);
    await product.expectReply(releasedSession.lastAnswer);
    expect(model.requests('main'), '打开旧会话本身不发请求').toHaveLength(0);

    await product.send(releasedSession.continuePrompt);
    await product.waitIdle();
    await product.expectReply(releasedSession.continueAnswer);

    const [request] = model.requests('main');
    expect(request?.texts('assistant'), '接着聊的请求带着旧版本写下的最后一个回答').toContain(releasedSession.lastAnswer);
    expect(request?.texts('user'), '请求里有这次发的消息（旧版本之后工具描述变了，产品还会附一条提醒）').toContain(releasedSession.continuePrompt);
  },
);
