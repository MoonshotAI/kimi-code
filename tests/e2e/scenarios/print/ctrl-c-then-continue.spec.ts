import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'Ctrl+C ends kimi -p together with the command it was running, and -c goes on with that session',
  { onlyOn: ['print'], reason: 'Only kimi -p ends as a whole on one Ctrl+C.' },
  async ({ product, model }) => {
    model.script(bash('sleep 600'), say('Picking up where you stopped me.'));

    await product.typeCommand("kimi -p 'Watch the build.'");
    await product.expectStartedProcess('sleep 600');
    await product.pressCtrlC();
    await product.expectExitCode(130);

    await product.typeCommand("kimi -c -p 'Go on without watching.'", { continues: true });
    await product.expectOnTerminal('• Picking up where you stopped me.');
    await product.expectExitCode(0);
    const [, continued] = model.requests('main');
    expect(continued!.texts('user').join('\n'), '接着的那次对话带着被中断的那条提问').toContain('Watch the build.');
  },
);
