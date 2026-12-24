import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'shows the permission mode, plan mode and Swarm mode the session is in on the status line again after the user restarts the terminal UI',
  { onlyOn: ['tui'], reason: 'Only the terminal UI lists the modes on one status line; Desktop and the web UI show them in the composer, and an editor draws its own mode picker.' },
  async ({ product, model }) => {
    model.script(say('I would start with the parser.'), say('The parser needs two agents.'), say('Both agents are ready.'));
    await product.expectModes([]);

    await product.setPermissionMode('auto');
    await product.setPlanMode('on');
    await product.send('Where would you start?');
    await product.waitIdle();
    await product.expectReply('I would start with the parser.');
    await product.expectModes(['auto', 'plan']);

    await product.restart();
    await product.expectModes(['auto', 'plan']);

    await product.setPlanMode('off');
    await product.setSwarmMode('on');
    await product.send('How many agents does it need?');
    await product.waitIdle();
    await product.expectReply('The parser needs two agents.');
    await product.expectModes(['auto', 'swarm']);

    await product.restart();
    await product.expectModes(['auto', 'swarm']);
    await product.send('Are they ready?');
    await product.waitIdle();
    await product.expectReply('Both agents are ready.');

    const requests = model.requests('main');
    expect(requests, '两次重启都没有多发请求').toHaveLength(3);
    expect(requests[0]?.remindersSinceReply.join('\n'), '底栏显示计划模式时，模型也收到计划模式提醒').toContain('Plan mode is active');
  },
);
