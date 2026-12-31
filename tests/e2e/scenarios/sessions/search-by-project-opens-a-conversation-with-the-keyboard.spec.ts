import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'lists the conversations of a project searched by name, and opens the one chosen with the arrow keys and Enter',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows search sessions by the name of their project.' },
  async ({ product, model }) => {
    const harbor = 'Draw the harbor';
    const meadow = 'Paint the meadow';
    model.script(say('The harbor is drawn.'), say('The meadow is painted.'), say('The boats are added.'));

    await product.send(harbor);
    await product.waitIdle();
    await product.newSession();
    await product.send(meadow);
    await product.waitIdle();
    await product.renameProject('workspace', 'Holiday plans');
    await product.searchSession('holiday', harbor, 'keyboard');
    await product.expectReply('The harbor is drawn.');
    await product.send('Add some boats');
    await product.waitIdle();
    await product.expectReply('The boats are added.');

    const continued = model.requests('main')[2];
    expect(continued?.texts('user'), '键盘打开的是所选会话，追问接在它的历史后面').toEqual(expect.arrayContaining([harbor, 'Add some boats']));
    expect(continued?.texts('assistant'), '键盘打开的会话不混入同一项目的另一段对话').toEqual(['The harbor is drawn.']);
  },
);
