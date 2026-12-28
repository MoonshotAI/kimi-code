import { read, say, type StepFactory } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const NOTICE = /Attached file "notes\.txt" \([^)]*\): (.+?) — open it with the Read tool/;

const readTheAttachedFile: StepFactory = (request) => read(NOTICE.exec(request.userTextsSinceReply.join('\n'))?.[1] ?? 'the-file-never-reached-the-model.txt');

scenario(
  'sends a file the user drags into the message input, and the model can open that very file',
  {
    except: { tui: 'A terminal turns a dropped file into typed text itself.', acp: 'The editor owns drag and drop.' },
    workspace: { 'notes/notes.txt': 'ship on Friday\n' },
  },
  async ({ product, model }) => {
    model.script(readTheAttachedFile, say('It ships on Friday.'));

    await product.dropFile('notes/notes.txt', 'When does it ship?');
    await product.waitIdle();
    await product.expectReply('It ships on Friday.');
    expect(model.requests('main')[1]?.texts('tool').join('\n'), '模型打开的正是用户拖进来的文件').toContain('ship on Friday');
  },
);
