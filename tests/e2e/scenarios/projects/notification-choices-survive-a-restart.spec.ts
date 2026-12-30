import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const QUIET = { notifyMe: true, notifyThreads: 'Never' } as const;

scenario(
  'the user chooses which threads may notify, and the choice survives a restart',
  { onlyOn: ['desktop'], reason: 'The browser of the test gives the Web UI no permission to notify, so the project settings switch these choices off there.' },
  async ({ product, model }) => {
    await product.startProject('Atlas Reader');
    await product.expectProjectSettings({ notifyMe: true, notifyThreads: 'When they need you' });
    await product.changeProjectSettings(QUIET);
    await product.expectProjectSettings(QUIET);
    model.script(say('Ready.'), say('Still ready.'));
    await product.send('Are you ready?');
    await product.expectReply('Ready.');
    await product.restart();
    await product.openProject('Atlas Reader');
    await product.expectProjectSettings(QUIET);
    await product.send('Are you still ready?');
    await product.expectReply('Still ready.');
  },
);
