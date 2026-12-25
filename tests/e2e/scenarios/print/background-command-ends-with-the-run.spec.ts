import { bash, held, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'kimi -p stops waiting for a background command at the configured limit and takes the command down with it',
  { onlyOn: ['print'], reason: 'Only kimi -p ends by itself while a background command still runs.', config: { extra: { task: { print_wait_ceiling_s: 8 } } } },
  async ({ product, model }) => {
    model.script(bash({ command: 'sleep 600', description: 'Preview server', run_in_background: true }), held('answer', say('The preview server is up.')));
    model.lane('main').unscripted({ reply: say('The preview server was stopped.') });

    await product.typeCommand("kimi -p 'Start the preview server.'");
    await product.expectStartedProcess('sleep 600');
    model.hold('answer').release();
    await product.expectExitCode(0);
    await product.expectOnTerminal('• The preview server is up.');
  },
);
