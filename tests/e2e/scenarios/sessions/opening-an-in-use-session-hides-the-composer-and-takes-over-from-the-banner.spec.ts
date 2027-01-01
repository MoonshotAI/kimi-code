import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Light the kiln.';
const WATCH = 'Keep watching the kiln.';
const ASK = 'Is it hot enough?';

scenario(
  'opening a session another terminal is using hides the composer and takes it over from the banner without asking',
  {
    onlyOn: ['web'],
    reason:
      'Web and Desktop share the read-only dock; Web opens CLI sessions from the sidebar directly, while Desktop imports them first (covered by the expectSessionInUse self-test).',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(
      say('The kiln is lit.'),
      held('warming', say('Still warming.')),
      say('Hot enough.'),
    );
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.restart();
    await product.expectTranscript('The kiln is lit.');
    await product.newSession();
    await idleSessionsReleased();

    await terminal.send(WATCH);
    await model.hold('warming').reached();

    await product.openSession(FIRST);
    await product.expectSessionInUse('Kimi Code CLI');
    await product.takeOverHere();
    await product.send(ASK);
    await product.waitIdle();
    await product.expectReply('Hot enough.');

    const requests = model.requests('main');
    expect(requests, '打开被占用会话本身不发请求，点接管直接中断对方回复后发出新消息一次').toHaveLength(3);
    expect(requests[1]?.state, '对方正在进行的回复被接管中断').toBe('aborted');
    expect(requests[2]?.texts('user').filter((text) => [FIRST, WATCH, ASK].includes(text)), '接管后按顺序带着两边的提问').toEqual([FIRST, WATCH, ASK]);
  },
);
