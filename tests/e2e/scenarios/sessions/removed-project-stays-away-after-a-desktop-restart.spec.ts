import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'removes the project from the Desktop sidebar without touching its folder, and it stays removed after a restart',
  {
    onlyOn: ['desktop'],
    reason: 'Desktop opens with the folder it was started in and keeps its own record of projects across restarts; the Web interface adds the folder back in removed-project-keeps-its-folder-and-comes-back-empty instead.',
    workspace: { 'notes.txt': 'keep me\n' },
    noRequestAfterRebuild: 'The removal takes the only project and its session out of Desktop, and Desktop adds the folder back only through the native folder picker, so no conversation is left to continue after the restart.',
  },
  async ({ product, model, workspace }) => {
    model.script(say('First reply.'));

    await product.send('First question');
    await product.expectReply('First reply.');
    await product.waitIdle();
    await product.removeWorkspace();
    await product.expectSessions([]);
    await workspace.expectFile('notes.txt', 'keep me\n');

    await product.restart();
    await product.expectSessions([]);
    await expect(product.removeWorkspace(), '重启后仍无项目可移除，已移除的项目未回来').rejects.toThrow('found no project');
    await workspace.expectFile('notes.txt', 'keep me\n');
  },
);
