import { bash, edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'kimi -p edits files and runs commands without asking, and still refuses what a deny rule names',
  {
    onlyOn: ['print'],
    reason: 'Only kimi -p has nobody to ask for approval.',
    workspace: { 'app.txt': 'port = 80\n', 'keep.txt': 'do not delete\n' },
    config: { defaultPermissionMode: 'manual', extra: { permission: { rules: [{ decision: 'deny', pattern: 'Bash(rm *)', reason: 'Nothing is deleted here.' }] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(
      read('app.txt'),
      edit({ path: 'app.txt', old_string: 'port = 80', new_string: 'port = 8080' }),
      bash('echo checked > result.txt'),
      bash('rm keep.txt'),
      say('The port is 8080 now; keep.txt stays.'),
    );

    await product.typeCommand("kimi -p 'Change the port, check it and clean up.'");
    await product.expectExitCode(0);
    await product.expectOnTerminal('• The port is 8080 now; keep.txt stays.');

    await workspace.expectFile('app.txt', 'port = 8080\n');
    await workspace.expectFile('result.txt', 'checked\n');
    expect(model.requests('main').at(-1)!.texts('tool').at(-1), '模型收到拒绝删除的原因').toContain('Nothing is deleted here.');
  },
);
