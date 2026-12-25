import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'kimi -p waits for a background command, tells the model how it ended and prints that answer too',
  { onlyOn: ['print'], reason: 'Only kimi -p has to stay alive by itself until its background commands end.' },
  async ({ product, model, workspace }) => {
    model.script(
      bash({ command: 'sleep 3; echo 12 tests passed | tee tests.txt', description: 'Run the tests', run_in_background: true }),
      say('The tests are running.'),
      say('All 12 tests passed.'),
    );

    await product.typeCommand("kimi -p 'Run the tests in the background and report.' > report.txt");
    await product.expectExitCode(0);

    await workspace.expectFile('tests.txt', '12 tests passed\n');
    await workspace.expectFile('report.txt', '• The tests are running.\n\n• All 12 tests passed.\n\n');
    expect(model.requests('main').at(-1)!.userTextsSinceReply.join('\n'), '模型收到后台命令跑完的通知').toContain('Run the tests');
  },
);
