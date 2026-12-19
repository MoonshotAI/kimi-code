import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'delivers a prompt of several lines, blank and indented lines included, to the model as the user typed it, and keeps it that way after a restart',
  {},
  async ({ product, model }) => {
    const prompt = ['Plan the migration:', '', '  - move the config loader', '  - rename the env flags', '', 'Keep the old flags working.'].join('\n');
    const followUp = 'What comes first?';
    model.script(say('Migration plan noted.'), say('Move the loader first.'));

    await product.send(prompt);
    await product.waitIdle();
    await product.expectReply('Migration plan noted.');
    expect(model.requests('main')[0]?.userTextsSinceReply, '多行提示的空行和缩进原样交给模型').toEqual([prompt]);

    await product.restart();
    await product.expectTranscript('Keep the old flags working.');
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('Move the loader first.');

    const requests = model.requests('main');
    expect(requests, '重启前后两次提问各发一次请求').toHaveLength(2);
    expect(requests[1]?.texts('user').filter((text) => text === prompt), '重启后多行原提示完整保留且只出现一次').toHaveLength(1);
    expect(requests[1]?.userTextsSinceReply, '重启后的追问单独原样交给模型').toEqual([followUp]);
  },
);
