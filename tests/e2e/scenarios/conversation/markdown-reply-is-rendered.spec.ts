import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const REPLY = [
  '# Release summary',
  'The build is **ready to ship** and *fully tested*.',
  '- Pack the archive\n- Publish the notes',
  '| Package | Size |\n|---|---|\n| editor | 12 MB |\n| server | 30 MB |',
  '```sh\nmake publish\n```',
].join('\n\n');
const SHOWN = ['Release summary', 'The build is ready to ship and fully tested.', 'Publish the notes', 'Package', '12 MB', 'server', 'make publish'];
const MARKUP = ['# Release', '**', '*fully', '|---', '| editor'];

scenario(
  'shows a formatted reply instead of its Markdown source',
  { except: { acp: 'The agent sends Markdown to the editor as written; the editor renders it.' } },
  async ({ product, model }) => {
    model.script(say(REPLY));
    await product.send('Summarise the release.');
    await product.waitIdle();
    for (const text of SHOWN) await product.expectReply(text);
    for (const markup of MARKUP) await product.expectAbsent(markup);
  },
);
