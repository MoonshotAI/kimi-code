import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const KEPT = 'Name a river.';
const PICKED = 'Name a mountain.';
const COMMAND = 'cat notes.txt';
const OUTPUT = 'written in the workspace';

scenario(
  'withdraws only the prompt the user picks and what follows it when a ! command ran after that prompt, also after a restart',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI has a ! shell mode in its input box, and only it withdraws prompts from a list.',
    workspace: { 'notes.txt': `${OUTPUT}\n` },
  },
  async ({ product, model }) => {
    model.script(say('The Loire.'), say('Mont Blanc.'), say('The Matterhorn.'), say('The Eiger.'));
    await product.send(KEPT);
    await product.waitIdle();
    await product.send(PICKED);
    await product.waitIdle();
    await product.runShell(COMMAND);
    await product.expectShellOutput(COMMAND, OUTPUT);

    await product.undo(PICKED);
    await product.expectComposer(PICKED);
    await product.expectReply('The Loire.');
    await product.expectTranscript('Mont Blanc.', 0);
    await product.expectTranscript(OUTPUT, 0);
    await product.submit(PICKED);
    await product.waitIdle();
    await product.expectReply('The Matterhorn.');

    await product.runShell(COMMAND);
    await product.expectShellOutput(COMMAND, OUTPUT);
    await product.restart();
    await product.expectShellOutput(COMMAND, OUTPUT);
    await product.undo(PICKED);
    await product.expectComposer(PICKED);
    await product.expectReply('The Loire.');
    await product.expectTranscript('The Matterhorn.', 0);
    await product.submit(PICKED);
    await product.waitIdle();
    await product.expectReply('The Eiger.');

    const [, , resent, afterRestart] = model.requests('main');
    for (const [request, when] of [[resent, '撤回后'], [afterRestart, '重启再撤回后']] as const) {
      expect(request?.texts('assistant'), `${when}，模型还记得没有选中的那一轮，只忘掉选中的`).toEqual(['The Loire.']);
      expect(request?.texts('user').filter((text) => text === KEPT || text === PICKED), `${when}，模型收到保留的提问和重新提交的提问各一次`).toEqual([KEPT, PICKED]);
      expect(request?.texts('user').join('\n'), `${when}，选中的提问之后运行的命令一起撤回`).not.toContain(COMMAND);
    }
  },
);
