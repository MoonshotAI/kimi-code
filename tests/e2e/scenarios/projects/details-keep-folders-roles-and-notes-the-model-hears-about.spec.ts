import { call, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const WRITER = {
  name: 'Release scribe',
  whenToUse: 'For release notes and the changelog.',
  instructions: 'Write for people who use the app.',
  icon: 'Flask',
  colour: 'Teal',
} as const;
const LONGER = 'Write for people who use the app. Keep every line under twelve words.';

function memoryIndex(told: string): string {
  const path = /The memory index file: (.+?MEMORY\.md)/.exec(told)?.[1];
  if (path === undefined) throw new Error('The coordinator was not told where the memory index is.');
  return path;
}

scenario(
  'the user adds a folder, makes a role, changes it with a prompt and edits a note, and the model hears about each',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', outsideFiles: { 'drawings/plan.txt': 'North wall\n', 'drawings/roof.txt': 'Flat roof\n' } },
  async ({ product, model, outsideFolder }) => {
    const drawings = outsideFolder('drawings');
    await product.startProject('Atlas Reader');

    await product.addProjectFolder(drawings.path);
    await product.expectProjectFiles([{ name: 'drawings', note: '2 items' }]);

    await product.createRole(WRITER);
    await product.expectRole(WRITER);

    model.script(
      call('RoleWrite', { role: 'Release scribe', instructions: LONGER }),
      say('The role keeps its lines short now.'),
    );
    await product.changeRoleByPrompt('Release scribe', 'keep every line short.');
    await product.expectReply('The role keeps its lines short now.');
    await product.expectRoleChange('Release scribe', { field: 'Instructions', before: WRITER.instructions, after: LONGER });
    await product.expectRole({ ...WRITER, instructions: LONGER });
    const first = model.requests('main')[0]?.rawBody ?? '';
    expect(first, '模型知道用户加的文件夹').toContain('drawings');
    expect(first, '模型知道用户新建的角色').toContain('For release notes and the changelog.');

    model.script((request) => write({ path: memoryIndex(request.texts('user').join('\n')), content: 'The release goes out on Fridays.\n' }), say('I noted it.'));
    await product.send('Remember that the release goes out on Fridays.');
    await product.expectReply('I noted it.');
    await product.writeMemoryNote('MEMORY.md', 'The release goes out on Mondays.');
    model.script(say('Mondays it is.'));
    await product.send('When does the release go out?');
    await product.expectReply('Mondays it is.');
    expect(model.requests('main').at(-1)?.rawBody, '下一次请求带上改过的记忆').toContain('The release goes out on Mondays.');

    await drawings.remove();
    await product.restart();
    await product.openProject('Atlas Reader');
    await product.expectProjectFiles([{ name: 'drawings', note: 'Not found' }]);
    model.script(say('Still Mondays.'));
    await product.send('Is that still right?');
    await product.expectReply('Still Mondays.');
  },
);
