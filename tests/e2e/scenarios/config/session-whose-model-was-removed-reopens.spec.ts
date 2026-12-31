import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'reopens a session with its history after the user removed its model from the config file, and carries on with the model the user switches to',
  {
    config: ({ other }) => ({ models: { backup: other } }),
    noRequestAfterRebuild: 'The user removed the model the session used, so the next request goes to another model, which keeps a prompt cache of its own.',
  },
  async ({ product, model, configure, models }) => {
    const reply = 'The parser reads tokens.';
    model.script(say(reply), say('The backup model carries on.'));

    await product.send('Describe the parser.');
    await product.waitIdle();
    await product.expectReply(reply);

    await configure((config) => ({ ...config, defaultModel: 'backup', models: { backup: models.other } }));
    await product.restart();
    await product.expectTranscript('Describe the parser.');
    await product.expectTranscript(reply);
    expect(model.requests('main'), '模型被移除后恢复历史不会自动请求模型').toHaveLength(1);

    await product.switchModel(models.other.model);
    await product.send('Carry on with the parser.');
    await product.waitIdle();
    await product.expectReply('The backup model carries on.');
    const [, next] = model.requests('main');
    expect(next?.view.model, '换模型后接着聊，请求发给新选的模型').toBe(models.other.model);
    expect(next?.texts('user').join('\n'), '接着聊的请求带着重开前的历史').toContain('Describe the parser.');
  },
);
