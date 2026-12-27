import { bash, say } from '@moonshot-ai/testkit/model';

import { DIRECT_TERMINAL_WRITE, expect, scenario } from '../../support/scenario';

scenario(
  'keeps the input box as it was when a command writes straight to the terminal',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI draws on a terminal that a command could reach.',
    workspace: { 'write.cjs': DIRECT_TERMINAL_WRITE.script },
  },
  async ({ product, model }) => {
    const command = 'node write.cjs';
    model.script(bash(command), say('The command has run.'));

    await product.send('Run the terminal test command.');
    await product.approve();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: command, status: 'done', output: DIRECT_TERMINAL_WRITE.output });
    await product.expectReply('The command has run.');
    await product.expectComposer('');
    expect(model.requests('main')[1]?.texts('tool').join('\n'), '命令的标准输出仍照常交给模型').toContain(DIRECT_TERMINAL_WRITE.output);
  },
);
