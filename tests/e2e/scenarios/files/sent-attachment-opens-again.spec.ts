import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const LINE = 'Release checklist: bump the version, then tag the commit.';

scenario(
  'opens the file the user attached when they press it in the sent message, also after a restart',
  {
    onlyOn: ['web'],
    reason: 'Only the page opens an attachment in a tab the driver can read.',
    workspace: { 'notes.txt': `${LINE}\n` },
  },
  async ({ product, model }) => {
    const question = 'What does this checklist ask for?';
    model.script(say('Bump the version, then tag.'), say('Nothing else.'));
    await product.attach('notes.txt', question);
    await product.waitIdle();
    await product.expectReply('Bump the version, then tag.');
    await product.openSentAttachment('notes.txt', LINE);

    await product.restart();
    await product.expectTranscript(question);
    await product.openSentAttachment('notes.txt', LINE);
    await product.send('Is anything else on it?');
    await product.waitIdle();
    await product.expectReply('Nothing else.');
  },
);
