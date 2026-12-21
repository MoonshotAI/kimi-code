import { expect } from '@playwright/test';

import { test } from './acp-editor';

for (const bare of [false, true]) {
  test.describe(bare ? 'bare editor' : 'editor with file and terminal support', () => {
    test.use({ bare });

    test('accepts target history before the load response', async ({ editor }) => {
      editor.onLoad = editor.replay;
      await editor.driver.open('b');
      await editor.driver.expectReply('earlier answer');
    });

    test('a reply from an unknown session cannot stand in for the loaded history', async ({ editor }) => {
      editor.onLoad = () => editor.replay('other');
      await expect(async () => {
        await editor.driver.open('b');
        await editor.driver.expectReply('earlier answer');
      }).rejects.toThrow('unexpected session "other"');
    });

    test('a live reply must belong to the session that received the prompt', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = () => editor.reply('other', 'answer');
      await expect(async () => {
        await editor.driver.send('question');
        await editor.driver.expectReply('answer');
      }).rejects.toThrow('unexpected session "other"');
    });

    test('a command advertised by an unknown session cannot start a turn', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.commands('other');
      await expect(editor.driver.useSkill('notes')).rejects.toThrow('unexpected session "other"');
      expect(editor.requests).toEqual([]);
    });

    test('retains early commands of a new session and drains late notifications from the session it left', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onCreate = (id) => editor.commands(id);
      await editor.driver.newSession();
      editor.onPrompt = (id) => {
        editor.reply('a', 'old answer');
        editor.reply(id, 'new answer');
      };
      await editor.driver.useSkill('notes');
      await editor.driver.waitIdle();
      await editor.driver.expectReply('new answer');
      await editor.driver.expectAbsent('old answer');
      expect(editor.requests).toEqual(['b']);
    });

    test('checks buffered commands against the ID the new session actually returned', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onCreate = () => editor.commands('other');
      await expect(editor.driver.newSession()).rejects.toThrow('unexpected session "other"');
    });

    test('returning to a session accepts its replay but not updates from the session just left', async ({ editor }) => {
      await editor.driver.open(undefined);
      await editor.driver.newSession();
      editor.onLoad = (id) => {
        editor.replay(id);
        editor.reply('b', 'not in the replay');
      };
      await editor.driver.openSession('question');
      await editor.driver.expectReply('earlier answer');
      await editor.driver.expectAbsent('not in the replay');
    });

    test('the active session can still ask for and receive a permission decision', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = editor.approval;
      await editor.driver.send('where am I?');
      await editor.driver.expectApproval({ name: 'Bash', target: 'pwd' });
      await editor.driver.reject();
      expect(editor.answers).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject' } }]);
    });

    test('an approval for another session cannot satisfy the current prompt', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.onPrompt = () => editor.approval('other');
      await expect(async () => {
        await editor.driver.send('where am I?');
        await editor.driver.expectApproval({ name: 'Bash', target: 'pwd' });
        await editor.driver.reject();
      }).rejects.toThrow('unexpected session "other"');
      await expect.poll(() => editor.answers).toEqual([{ outcome: { outcome: 'cancelled' } }]);
    });

    test('resume must still reject history from the target session', async ({ editor }) => {
      editor.onLoad = (id) => editor.reply(id, 'already shown');
      await expect(editor.driver.open('b', 'resume')).rejects.toThrow(/history updates/);
    });

    test('wrong-session traffic still fails teardown even without a subsequent assertion', async ({ editor }) => {
      await editor.driver.open(undefined);
      editor.reply('other', 'unsolicited reply');
      await expect(editor.driver.close()).rejects.toThrow('unexpected session "other"');
    });
  });
}
