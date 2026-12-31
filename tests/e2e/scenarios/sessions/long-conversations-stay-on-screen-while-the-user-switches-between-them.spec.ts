import { held, paced, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function chapters(book: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Chapter ${index + 1} of ${book}: the travellers cross another valley, meet a stranger at the inn and argue about the map until the lamp goes out.\n\n`);
}

scenario(
  'keeps two long conversations on screen while the user switches between them, follows a streamed reply and restarts',
  {},
  async ({ product, model }) => {
    const sea = { title: 'Tell me the sea story.', end: 'The sea story ends here.' };
    const hill = { title: 'Tell me the hill story.', end: 'The hill story ends here.' };
    for (const story of [sea, hill]) {
      if (story === hill) await product.newSession();
      model.script(say([...chapters(story.title, 25), story.end]), say('Glad you liked it.'));
      await product.send(story.title);
      await product.waitIdle();
      await product.expectReply(story.end);
      await product.send('Thank you.');
      await product.waitIdle();
    }

    await product.openSession(sea.title);
    await product.expectReply('Glad you liked it.');
    model.script(held('sequel', paced(15, say([...chapters('the sequel', 40), 'The sequel ends here.'])), 1));
    await product.send('Now the sequel.');
    await model.hold('sequel').reached();
    model.hold('sequel').release();
    await product.waitIdle();
    await product.expectReply('The sequel ends here.');

    await product.openSession(hill.title);
    await product.expectReply('Glad you liked it.');
    await product.openSession(sea.title);
    await product.expectReply('The sequel ends here.');

    await product.restart();
    await product.expectReply('The sequel ends here.');
    model.script(say('Good night.'));
    await product.send('That was all.');
    await product.waitIdle();
    await product.expectReply('Good night.');
    expect(model.requests('main'), '切换和重启都不重发请求').toHaveLength(6);
  },
);
