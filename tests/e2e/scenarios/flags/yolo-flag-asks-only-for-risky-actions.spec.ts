import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'starts in Ask When Needed mode when the user passes --yolo',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI is started from a shell with command-line arguments.',
    args: ['--yolo'],
    workspace: { 'keep/k.txt': 'kept\n' },
  },
  async ({ product, model, workspace }) => {
    const routine = "printf 'y\\n' > y.txt";
    const risky = 'rm -rf keep';
    model.script(bash(routine), bash(risky), say('I kept the directory.'));

    await product.send('Write y.txt, then remove keep.');
    await product.expectApproval({ name: 'Bash', target: risky });
    await product.reject();
    await product.waitIdle();

    await product.expectTool({ name: 'Bash', target: routine, status: 'done' });
    await product.expectTool({ name: 'Bash', target: risky, status: 'rejected' });
    await product.expectReply('I kept the directory.');
    await workspace.expectFile('y.txt', 'y\n');
    await workspace.expectFile('keep/k.txt', 'kept\n');
  },
);
