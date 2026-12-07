import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'delivers a prompt of several lines, blank and indented lines included, to the model as the user typed it, and keeps it that way after a restart',
  {},
  async ({ product, model }) => {
    const prompt = ['Plan the migration:', '', '  - move the config loader', '  - rename the env flags', '', 'Keep the old flags working.'].join('\n');
    const followUp = 'What comes first?';
    model.script(say('Migration plan noted.'), say('Move the loader first.'));

    await product.send(prompt);
    await product.waitIdle();
    await product.expectReply('Migration plan noted.');
    expect(model.requests('main')[0]?.userTextsSinceReply).toEqual([prompt]);

    await product.restart();
    await product.expectTranscript('Keep the old flags working.');
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('Move the loader first.');

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.texts('user').filter((text) => text === prompt)).toHaveLength(1);
    expect(requests[1]?.userTextsSinceReply).toEqual([followUp]);
  },
);
