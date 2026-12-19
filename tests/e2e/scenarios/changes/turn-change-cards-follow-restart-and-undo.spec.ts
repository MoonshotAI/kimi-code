import { bash, edit, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const README = '# Demo\n\nOld intro line.\nKeep me.\n';
const GREET = 'export const greet = "Hi";\n';
const FIRST = 'Add a greeter and refresh the intro.';
const SECOND = 'Retire the legacy file.';
const FIRST_CHANGES = {
  'README.md': { added: ['New intro line.', 'Second intro line.'], removed: ['Old intro line.'] },
  'src/greet.ts': { added: ['export const greet = "Hi";'] },
};
const SECOND_CHANGES = { 'legacy.txt': { removed: ['one', 'two', 'three'] } };

scenario(
  'lists the files each turn changed under its reply with their changed lines, keeps them after a restart, and drops the card of a turn the user undoes while its changes stay on disk',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web put a card of the files a turn changed under its reply; the terminal UI and an ACP editor show each edit on its own tool call.',
    workspace: { 'README.md': README, 'legacy.txt': 'one\ntwo\nthree\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(
      write({ path: 'src/greet.ts', content: GREET }),
      edit({ path: 'README.md', old_string: 'Old intro line.', new_string: 'New intro line.\nSecond intro line.' }),
      say('Added the greeter and refreshed the intro.'),
      edit({ path: 'legacy.txt', old_string: 'two', new_string: 'TWO' }),
      bash({ command: 'rm legacy.txt', description: 'Remove the legacy file' }),
      say('Removed legacy.txt.'),
      say('legacy.txt is already gone.'),
    );

    await product.setPermissionMode('yolo');
    await product.send(FIRST);
    await product.waitIdle();
    await product.expectReply('Added the greeter and refreshed the intro.');
    await product.expectTurnChanges(FIRST_CHANGES);

    await product.restart();
    await product.expectTurnChanges(FIRST_CHANGES);

    await product.send(SECOND);
    await product.waitIdle();
    await product.expectReply('Removed legacy.txt.');
    await product.expectTurnChanges(SECOND_CHANGES);

    await product.undo();
    await product.expectComposer(SECOND);
    await product.expectTurnChanges(FIRST_CHANGES);
    await workspace.expectMissing('legacy.txt');
    await workspace.expectFile('src/greet.ts', GREET);
    await workspace.expectFile('README.md', '# Demo\n\nNew intro line.\nSecond intro line.\nKeep me.\n');

    model.expectCacheBreak('undo rewrites the history', { at: 'history', keepsBefore: SECOND });
    await product.submit(SECOND);
    await product.waitIdle();
    await product.expectReply('legacy.txt is already gone.');
    await product.expectTurnChanges(FIRST_CHANGES);
    expect(model.requests('main'), '撤销并重发后只增加一次模型请求').toHaveLength(7);
  },
);
