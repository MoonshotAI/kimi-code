import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const ERRANDS = ['Buy milk', 'Mend the gate', 'Post the parcel', 'Water the ferns', 'Return the books', 'Oil the bike', 'Call the vet'];

scenario(
  'lists the older conversations of a project after the oldest one on screen was continued, and opens one of them',
  { onlyOn: ['desktop', 'web'], reason: 'Only the windows list the conversations of a project a few at a time.' },
  async ({ product, model }) => {
    model.script(...ERRANDS.map((errand) => say(`Noted: ${errand}.`)), say('Two pints.'), say('Red paint.'));
    for (const errand of ERRANDS) {
      if (errand !== ERRANDS[0]) await product.newSession();
      await product.send(errand);
      await product.waitIdle();
    }
    await product.restart();
    await product.expectSessions(ERRANDS.slice(-5));
    await product.openSession('Post the parcel');
    await product.send('How much milk?');
    await product.waitIdle();
    await product.expectReply('Two pints.');

    await product.showMoreSessions('workspace');
    await product.expectSessions(ERRANDS);
    await product.openSession('Mend the gate');
    await product.expectReply('Noted: Mend the gate.');
    await product.send('Which paint?');
    await product.waitIdle();
    await product.expectReply('Red paint.');
  },
);
