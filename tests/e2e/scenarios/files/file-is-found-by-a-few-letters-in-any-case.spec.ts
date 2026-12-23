import { read, say, type StepFactory } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const readTheMentionedFile: StepFactory = (request) => read(/[^\s@"'`<>]*addUser\.ts/.exec(request.userTextsSinceReply.join('\n'))?.[0] ?? 'the-mention-never-reached-the-model.ts');

scenario(
  'offers the file for a few letters typed in another case after @, and the model reads the file the user picked',
  {
    workspace: { 'src/addUser.ts': 'export const role = "member";\n', 'src/removeUser.ts': 'export const role = "none";\n' },
    except: { desktop: 'The driver types part of a name after @ only in the terminal UI; mention() covers the menu elsewhere.', web: 'The driver types part of a name after @ only in the terminal UI; mention() covers the menu elsewhere.', acp: 'The editor searches its own files after @.' },
  },
  async ({ product, model }) => {
    model.script(say('Workspace opened.'), readTheMentionedFile, say('New users are members.'));
    await product.send('Open the workspace.');
    await product.waitIdle();
    await product.mentionBy('ADDU', 'src/addUser.ts', 'Which role does it give?');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'src/addUser.ts', status: 'done' });
    await product.expectReply('New users are members.');
    expect(model.requests('main')[2]?.texts('tool').join('\n'), '模型读到用户选中的文件').toContain('export const role = "member";');
  },
);
