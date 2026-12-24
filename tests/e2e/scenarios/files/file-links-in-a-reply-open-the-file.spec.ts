import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'opens the file behind a link in a reply beside the conversation, for a project file and for one in the home folder',
  {
    except: { tui: 'The terminal opens links itself.', acp: 'The editor opens the links.' },
    workspace: { 'docs/guide.txt': 'guide line one\nguide line two\n' },
    homeFiles: { 'my-notes.txt': 'remember the milk\n' },
  },
  async ({ product, model }) => {
    model.script(say('See [the guide](docs/guide.txt) and [your notes](~/my-notes.txt).'));
    await product.send('Where is this written down?');
    await product.waitIdle();
    await product.openLinkedFile('the guide', 'guide line two');
    await product.openLinkedFile('your notes', 'remember the milk');
    expect(model.requests('main'), '打开文件只在界面里发生，没有再请求模型').toHaveLength(1);
  },
);
