import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to bake.';
const BAKE = 'Bake the bread.';
const ASK = 'Is it done?';

scenario(
  'sends a message that a refused takeover gave back once the user takes the session over later',
  {
    except: {
      tui: 'Product gap: after a refused or cancelled takeover the terminal UI answers every further message in that session with "[session.not_found]".',
      acp: 'kimi acp has no "Session in use" prompt to take a session over from.',
      desktop: 'Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
    },
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to bake.'), held('bake', say('The bread is baked.')), say('It is done.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await terminal.send(BAKE);
    await model.hold('bake').reached();

    await product.restart();
    await product.expectTranscript(BAKE);
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver({ refusedBecause: 'is running a turn right now' });

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    model.hold('bake').release();
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('It is done.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '同一条消息试了两次，只发出一次').toEqual([[FIRST], [BAKE], [ASK]]);
    expect(requests[2]?.texts('assistant'), '带着对方在拒绝之后才写完的回答').toEqual(['Ready to bake.', 'The bread is baked.']);
  },
);
