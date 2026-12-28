import { held, say, updateGoal } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const CONTINUE = /^Continue working toward the active goal\./;

scenario(
  'keeps the goal when the user types /goal pause, and goes on with it after /goal resume',
  { onlyOn: ['desktop', 'web'], reason: 'The goal scenarios press the buttons of these windows; on the terminal UI they already type the commands, and kimi acp does not publish /goal.' },
  async ({ product, model }) => {
    model.script(say('Drafted the changelog.'), held('polishing', say('Never shown.')), updateGoal('complete'), say('The changelog is complete.'));
    await product.startGoal('Write the changelog for the release');
    await model.hold('polishing').reached();
    await product.controlGoal('pause', 'command');
    model.hold('polishing').release();
    await product.waitIdle();
    await product.expectGoal('paused');
    expect(model.requests('main'), '暂停后不再续跑').toHaveLength(2);

    await product.controlGoal('resume', 'command');
    await product.waitIdle();
    await product.expectReply('The changelog is complete.');
    await product.expectGoal('none');
    expect(model.requests('main')[2]?.userTextsSinceReply.at(-1), '恢复后接着做同一个目标').toMatch(CONTINUE);
    expect(model.requests('main').flatMap((request) => request.texts('user')).filter((text) => text.startsWith('/goal')), '命令本身不发给模型').toEqual([]);
  },
);
