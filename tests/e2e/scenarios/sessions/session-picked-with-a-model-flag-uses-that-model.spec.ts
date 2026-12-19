import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BACKUP = { provider: 'testkit', model: 'testkit-backup', maxContextSize: 262_144 };

scenario(
  'carries on a session picked in the kimi -S picker with the model the user gave with -m',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI is started from a command the user types, so only there do -S and -m choose the session and the model.',
    config: { models: { backup: BACKUP } },
    noRequestAfterRebuild: 'The user reopens the session with another model, so the next request goes to that model, which keeps a prompt cache of its own.',
  },
  async ({ product, model }) => {
    model.script(say('About the parser.'), say('The backup model on the parser.'));

    await product.send('Describe the parser.');
    await product.waitIdle();

    await product.relaunch({ pick: 'Describe the parser.', model: 'backup' });
    await product.send('Carry on with the parser.');
    await product.waitIdle();
    await product.expectReply('The backup model on the parser.');
    const [, next] = model.requests('main');
    expect(next?.view.model, '用 kimi -S -m 选中会话后，请求发给 -m 指定的模型').toBe('testkit-backup');
    expect(next?.texts('user'), '换模型接着聊的请求带着这个会话之前的提问').toContain('Describe the parser.');
    expect(next?.texts('assistant'), '换模型接着聊的请求带着这个会话之前的回答').toContain('About the parser.');
  },
);
