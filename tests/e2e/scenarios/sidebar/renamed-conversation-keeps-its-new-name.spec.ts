import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'renames an open and another conversation in the sidebar, finds one by its new name and keeps both names after a restart',
  { onlyOn: ['desktop', 'web'], reason: 'The sidebar with its editable names belongs to the windows; the terminal UI renames with /title.' },
  async ({ product, model }) => {
    model.script(say('Coach four.'), say('Meet beside the pond.'), say('Row two.'));
    await product.send('Book a train seat');
    await product.waitIdle();
    await product.newSession();
    await product.send('Arrange a walking tour');
    await product.waitIdle();

    await product.renameListedSession('Book a train seat', 'Train to the coast');
    await product.expectReply('Coach four.');
    await product.renameListedSession('Arrange a walking tour', 'Sunday walk');
    await product.expectSessions(['Sunday walk', 'Train to the coast']);
    await product.expectReply('Meet beside the pond.');

    await product.restart();
    await product.expectSessions(['Sunday walk', 'Train to the coast']);
    await product.searchSession('coast', 'Train to the coast', 'keyboard', 'Book a train seat');
    await product.expectReply('Coach four.');
    await product.send('Which row?');
    await product.waitIdle();
    await product.expectReply('Row two.');
    await product.expectSessions(['Train to the coast', 'Sunday walk']);
    const continued = model.requests('main')[2];
    expect(continued?.texts('assistant'), '用新名字找到的是改名前的那段对话').toEqual(['Coach four.']);
    expect(JSON.stringify(continued?.texts('user')), '新名字没有混进发给模型的话里').not.toContain('Train to the coast');
  },
);
