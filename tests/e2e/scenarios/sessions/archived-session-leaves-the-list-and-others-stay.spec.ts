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
    expect(restored?.texts('user'), '恢复归档会话后原问题和追问都交给模型').toEqual(expect.arrayContaining(['Beta question', 'Beta follow-up']));
    expect(restored?.texts('assistant'), '恢复归档会话后模型仍收到它原来的回复').toContain('Beta reply.');
    expect(restored?.texts('user').some((text) => text.startsWith('Alpha')), '恢复的会话不混入另一个会话的用户消息').toBe(false);
  },
);

scenario(
  'keeps a session where the user last put it, in the list or in the archive, when what the server sends arrives late or another tab reopens it',
  {
    onlyOn: ['web'],
    reason:
      'Only the Web driver can hold back what the server sends the page and open a second tab; Desktop runs the same list code.',
    serverMessagesCanBeHeld: true,
  },
  async ({ product, model, secondClient }) => {
    model.script(
      say('Alpha reply.'),
      say('Beta reply.'),
      say('Alpha again.'),
      say('Alpha once more.'),
      say('Alpha third.'),
    );
    await product.send('Alpha question');
    await product.expectReply('Alpha reply.');
    await product.newSession();
    await product.send('Beta question');
    await product.expectReply('Beta reply.');
    await product.waitIdle();
    await product.openSession('Alpha question');

    await product.holdServerMessages();
    await product.archiveSession('Beta question');
    await product.undoArchive();
    await product.releaseServerMessages();
    await product.expectSessions(['Alpha question', 'Beta question']);
    await product.send('Alpha after the undo');
    await product.expectReply('Alpha again.');
    await product.waitIdle();
    await product.expectSessions(['Alpha question', 'Beta question']);

    await product.holdServerMessages();
    await product.archiveSession('Beta question');
    await product.releaseServerMessages();
    await product.send('Alpha after the archive');
    await product.expectReply('Alpha once more.');
    await product.waitIdle();
    await product.expectSessions(['Alpha question']);

    const other = await secondClient();
    await other.restoreSession('Beta question');
    await product.expectSessions(['Alpha question', 'Beta question']);
    await product.send('Alpha after the other tab restored');
    await product.expectReply('Alpha third.');
    await product.waitIdle();
    await product.expectSessions(['Alpha question', 'Beta question']);
  },
);

for (const from of ['first', 'second'] as const) {
  scenario(
    `both tabs keep the current conversation when the ${from} tab archives another session`,
    { onlyOn: ['web'], reason: 'Only Web opens the same session in two tabs with separate sidebars.' },
    async ({ product, secondClient, model }) => {
      model.script(say('Beta original.'), say('Alpha original.'), say('Alpha continues.'));
      await product.send('Beta question');
      await product.expectReply('Beta original.');
      await product.waitIdle();
      await product.newSession();
      await product.send('Alpha question');
      await product.expectReply('Alpha original.');
      await product.waitIdle();
      await product.expectSessions(['Alpha question', 'Beta question']);

      const other = await secondClient();
      const archiving = from === 'second' ? other : product;
      await archiving.archiveSession('Beta question');
      await product.expectSessions(['Alpha question']);
      await product.send('Follow up in Alpha');
      await product.expectReply('Alpha continues.');
      await product.waitIdle();
      await product.expectSessions(['Alpha question']);
      await other.expectReply('Alpha continues.');

      const requests = model.requests('main');
      expect(requests, '两个会话各一次提问，归档后只追问一次').toHaveLength(3);
      const followUp = requests[2]!;
      expect(followUp.userTextsSinceReply, '归档后只提交了这次追问').toEqual(['Follow up in Alpha']);
      expect(followUp.texts('assistant'), '追问仍带着当前会话先前的回答').toContain('Alpha original.');
      expect(followUp.texts('user'), '被归档会话的问题没有混进追问').not.toContain('Beta question');
    },
  );
}
