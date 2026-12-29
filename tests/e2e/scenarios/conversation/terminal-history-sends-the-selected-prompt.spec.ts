import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'walks back and forward through terminal history and sends only the selected prompt',
  { onlyOn: ['tui'], reason: 'Only the terminal driver navigates input history in both directions.' },
  async ({ product, model }) => {
    const older = 'Check shipment A.';
    const selected = 'Check shipment B.';
    const latest = 'Check shipment C.';
    model.script(say('Arrived.'), say('In transit.'), say('On hold.'), say('Now delivered.'));
    for (const prompt of [older, selected, latest]) {
      await product.send(prompt);
      await product.waitIdle();
    }

    for (const prompt of [latest, selected, older]) {
      await product.recallPrevious();
      await product.expectComposer(prompt);
    }
    await product.recallNext();
    await product.expectComposer(selected);
    expect(model.requests('main'), '浏览历史不发送消息').toHaveLength(3);

    await product.submit(selected);
    await product.waitIdle();
    await product.expectReply('Now delivered.');
    expect(model.requests('main').map(request => request.userTextsSinceReply), '只重新发送选中的中间一条').toEqual([
      [older], [selected], [latest], [selected],
    ]);
  },
);
