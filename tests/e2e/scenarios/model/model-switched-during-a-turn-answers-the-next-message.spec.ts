import { held, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SECOND = 'Second Model';

scenario(
  'finishes the running turn on the model it started with, and answers the next message with the model the user picked meanwhile, also after a restart',
  { config: { models: { second: { provider: 'testkit', model: 'testkit-second-model', maxContextSize: 262_144, displayName: SECOND } } } },
  async ({ product, model, workspace }) => {
    await workspace.write('notes.txt', 'Release on Friday.\n');
    const reply = 'The release is on Friday.';
    model.script(held('looking', read('notes.txt')), say(reply), say('Answered by the second model.'), say('Still the second model.'));

    await product.send('When is the release?');
    await model.hold('looking').reached();
    await product.switchModelDuringTurn(SECOND);
    model.hold('looking').release();
    await product.waitIdle();
    await product.expectReply(reply);

    await product.send('Who answers now?');
    await product.waitIdle();
    await product.expectReply('Answered by the second model.');
    expect(model.requests('main').map((request) => [request.view.model, request.state]), '进行中的回合用原来的模型做完，下一条才换').toEqual([
      ['testkit-model', 'finished'],
      ['testkit-model', 'finished'],
      ['testkit-second-model', 'finished'],
    ]);

    await product.restart();
    await product.send('And after a restart?');
    await product.waitIdle();
    await product.expectReply('Still the second model.');
    expect(model.requests('main').at(-1)?.view.model, '重启后会话还用换过的模型').toBe('testkit-second-model');
  },
);
