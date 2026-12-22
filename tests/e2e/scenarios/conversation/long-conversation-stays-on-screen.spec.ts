import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const DAYS = Array.from({ length: 14 }, (_, index) => `day ${index + 1}`);
const PACKING = Array.from({ length: 24 }, (_, index) => `- item ${index + 1}`).join('\n');
const FILES = ['flights.txt', 'hotel.txt', 'museum.txt', 'train.txt', 'dinner.txt', 'weather.txt'];

function dayPlan(day: string, index: number): string {
  const stops = Array.from({ length: 2 + ((index * 7) % 11) }, (_, stop) => `Stop ${stop + 1} on ${day}: walk through the old town, take the tram to the river and leave time for a slow lunch before the next visit.`);
  return [`Plan for ${day}.`, ...stops, `That is all for ${day}.`].join('\n\n');
}

scenario(
  'keeps a long conversation on screen while the user comes back to it, sends messages and compacts it',
  { workspace: Object.fromEntries(FILES.map((file) => [file, `Booked: ${file}\n`])) },
  async ({ product, model }) => {
    for (const [index, day] of DAYS.entries()) {
      model.script(say(dayPlan(day, index)));
      await product.send(`Plan ${day}.`);
      await product.waitIdle();
    }
    model.script(...FILES.map((file) => read(file)), say(dayPlan('the whole trip', 2)));
    await product.send('Check every booking.');
    await product.waitIdle();
    await product.expectReply('That is all for the whole trip.');

    await product.restart();
    await product.expectReply('That is all for the whole trip.');
    model.script(say(`Pack this:\n\n${PACKING}\n\nThat is the packing list.`));
    await product.send('What should I pack?');
    await product.waitIdle();
    await product.expectReply('That is the packing list.');

    model.lane('compaction').script(say('The trip is planned and every booking is checked.'));
    await product.compact();
    model.script(say('Have a good trip.'));
    await product.send('Anything else?');
    await product.waitIdle();
    await product.expectReply('Have a good trip.');
    expect(model.requests('compaction'), '只压缩了一次').toHaveLength(1);
  },
);
