import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'archives one session without touching the others, keeps it out of the list after a restart, and restores it with its conversation',
  { onlyOn: ['desktop', 'web'], reason: 'Only Desktop and Web can archive a session; the terminal UI and ACP can only delete one.' },
  async ({ product, model }) => {
    model.script(say('Alpha reply.'), say('Beta reply.'), say('Alpha again.'), say('Alpha once more.'), say('Beta again.'));

    await product.send('Alpha question');
    await product.expectReply('Alpha reply.');
    await product.newSession();
    await product.send('Beta question');
    await product.expectReply('Beta reply.');
    await product.waitIdle();

    await product.openSession('Alpha question');
    await product.archiveSession('Beta question');
    await product.expectSessions(['Alpha question']);
    await product.send('Alpha follow-up');
    await product.expectReply('Alpha again.');

    await product.waitIdle();
    await product.restart();
    await product.expectReply('Alpha again.');
    await product.expectSessions(['Alpha question']);
    await product.send('Alpha last question');
    await product.expectReply('Alpha once more.');
    await product.waitIdle();

    await product.restoreSession('Beta question');
    await product.expectSessions(['Alpha question', 'Beta question']);
    await product.openSession('Beta question');
    await product.send('Beta follow-up');
    await product.expectReply('Beta again.');
    await product.waitIdle();
    const restored = model.requests('main')[4];
    expect(restored?.texts('user')).toEqual(expect.arrayContaining(['Beta question', 'Beta follow-up']));
    expect(restored?.texts('assistant')).toContain('Beta reply.');
    expect(restored?.texts('user').some((text) => text.startsWith('Alpha'))).toBe(false);
  },
);
