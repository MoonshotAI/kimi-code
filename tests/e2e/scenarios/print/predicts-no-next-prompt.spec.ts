import { predictionLane, read, say } from '@moonshot-ai/testkit/model';

import { expectPredictionsKeepThePrefix, scenario } from '../../support/scenario';

scenario(
  'kimi -p spends no request on predicting a next prompt that nobody will type, and kimi -c -p goes on from the same prefix',
  {
    onlyOn: ['print'],
    reason: 'Only kimi -p ends after the reply; the other surfaces suggest the next prompt.',
    promptPrediction: 'product default',
    workspace: { 'notes.md': 'The release is on Friday.\n' },
  },
  async ({ product, model }) => {
    predictionLane(model);
    model.script(read('notes.md'), say('The release is on Friday.'), say('Start with the changelog.'));

    await product.typeCommand("kimi -p 'When is the release?'");
    await product.expectExitCode(0);
    await product.expectOnTerminal('• The release is on Friday.');

    await product.typeCommand("kimi -c -p 'What should I start with?'", { continues: true });
    await product.expectExitCode(0);
    await product.expectOnTerminal('• Start with the changelog.');

    expectPredictionsKeepThePrefix(model, ['main', 'main', 'main']);
  },
);
