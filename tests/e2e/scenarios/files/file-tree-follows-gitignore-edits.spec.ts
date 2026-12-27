import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const ONLY_DOCS = '/*\n!/docs/\n';

scenario(
  'shows the folders that .gitignore lets back in, and another one as soon as the file lets it in too',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only the windows have a file tree.',
    workspace: { '.gitignore': ONLY_DOCS, 'docs/routes/east.txt': 'Stops at Elm.\n', 'plans/next.txt': 'Leave at nine.\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(say('Ready for the first trip.'), say('Ready for the next trip.'));
    await product.send('Open the travel notes.');
    await product.waitIdle();
    await product.previewTreeFile('docs/routes/east.txt', 'Stops at Elm.');

    await workspace.write('.gitignore', `${ONLY_DOCS}!/plans/\n`);
    await product.newSession();
    await product.send('Open the plans.');
    await product.waitIdle();
    await product.previewTreeFile('plans/next.txt', 'Leave at nine.');
    await product.expectReply('Ready for the next trip.');
  },
);
