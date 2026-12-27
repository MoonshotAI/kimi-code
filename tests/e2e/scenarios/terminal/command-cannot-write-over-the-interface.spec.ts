import { bash, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const WRITE_TO_TERMINAL = `
const fs = require('fs');
let terminal = 'none';
try {
  fs.writeSync(fs.openSync(process.platform === 'win32' ? '\\\\\\\\.\\\\CONOUT$' : '/dev/tty', 'w'), 'WRITTEN-OVER-KIMI');
  terminal = 'its-own';
} catch {}
console.log('terminal=' + terminal);
`;

scenario(
  'keeps the input box as it was when a command writes straight to the terminal',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI draws on a terminal that a command could reach.',
    workspace: { 'write.cjs': WRITE_TO_TERMINAL },
  },
  async ({ product, model }) => {
    const command = 'node write.cjs';
    model.script(bash(command), say('The command has run.'));

    await product.send('Run the terminal test command.');
    await product.approve();
    await product.waitIdle();
    await product.expectTool({ name: 'Bash', target: command, status: 'done', output: process.platform === 'win32' ? 'terminal=its-own' : 'terminal=none' });
    await product.expectReply('The command has run.');
    await product.expectComposer('');
  },
);
