import { finishWith, read, say, think, withUsage } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const WINDOW = 131_072;

scenario(
  'compacts and answers when the model runs out of its context window before writing anything',
  { provider: { capabilities: ['thinking'], maxContextSize: WINDOW }, workspace: { 'east.txt': 'Eastbound E19\n' } },
  async ({ product, model }) => {
    const summary = 'The east route file was read; it says Eastbound E19.';
    const question = 'Which route should I take?';
    model.expectCacheBreak('the summary covers the conversation before the question that did not fit', { at: 'history', keepsBefore: question });
    model.lane('compaction').script(say(summary));
    model.script(
      read('east.txt'),
      say('The east route is E19.'),
      withUsage({ input: WINDOW - 600, output: 500 }, finishWith('truncated', think('Weighing the routes'))),
      withUsage({ input: 12_000, output: 5 }, say('Take the east route.')),
      withUsage({ input: 12_100, output: 5 }, say('It leaves at noon.')),
    );

    await product.send('Read east.txt.');
    await product.waitIdle();
    await product.expectReply('The east route is E19.');
    await product.send(question);
    await product.waitIdle();
    await product.expectReply('Take the east route.');
    await product.send('When does it leave?');
    await product.waitIdle();
    await product.expectReply('It leaves at noon.');

    expect(model.requests().map((request) => request.lane), '窗口用尽后压缩一次，再问一次原来的问题').toEqual(['main', 'main', 'main', 'compaction', 'main', 'main']);
    const rebuilt = model.requests('main')[3];
    expect(rebuilt?.texts('user').some((text) => text.includes(summary)), '压缩后从摘要接着回答').toBe(true);
    expect(rebuilt?.texts('user').filter((text) => text === question), '原来的问题保留一次').toHaveLength(1);
  },
);
