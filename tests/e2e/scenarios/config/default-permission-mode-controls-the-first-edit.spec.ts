import { edit, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

for (const mode of ['unset', 'auto'] as const) {
  scenario(
    mode === 'unset'
      ? 'waits for approval before the first edit when no default permission mode is configured'
      : 'applies the first edit without asking when auto is configured before startup',
    {
      outsideGit: 'The first edit has to ask, to tell the two modes apart.',
      workspace: { 'notes.txt': 'one\ntwo\n' },
      config: mode === 'auto' ? { defaultPermissionMode: mode } : {},
    },
    async ({ product, model, workspace }) => {
      model.script(edit({ path: 'notes.txt', old_string: 'two', new_string: 'three' }), say('The second line is updated.'));

      await product.send('Change the second line of notes.txt.');
      if (mode === 'unset') {
        await product.expectApproval({ name: 'Edit', target: 'notes.txt' });
        await workspace.expectFile('notes.txt', 'one\ntwo\n');
        expect(model.requests('main'), '首次编辑待批准时还没有工具结果回传').toHaveLength(1);
        await product.approve();
      }
      await product.waitIdle();
      await product.expectTool({ name: 'Edit', target: 'notes.txt', status: 'done' });
      await workspace.expectFile('notes.txt', 'one\nthree\n');
      await product.expectReply('The second line is updated.');
      expect(model.requests('main'), '首次编辑完成后只回传一次工具结果').toHaveLength(2);
    },
  );
}
