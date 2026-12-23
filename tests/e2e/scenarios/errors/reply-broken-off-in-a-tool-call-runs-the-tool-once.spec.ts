import { bash, call, cutShort, disconnect } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const APPEND = "printf 'arrived\\n' >> log.txt";

for (const { name, provider, calls, answer } of [KIMI, ...PROTOCOLS]) {
  scenario(
    `runs a command once when the replies that asked for it broke off, on a model with the ${name} protocol`,
    { provider, config: { defaultPermissionMode: 'auto' } },
    async ({ product, model, workspace }) => {
      const half = name === 'Google' ? [] : [disconnect(call('Bash', {}, { rawArguments: '{"command":"printf half > half.txt' }))];
      model.script(
        ...half,
        disconnect(calls('dropped', bash(APPEND))),
        cutShort(calls('ended', bash(APPEND))),
        calls('whole', bash(APPEND)),
        answer('done', 'The arrival is logged.'),
      );

      await product.send('Log the arrival.');
      await product.waitIdle();
      await product.expectReply('The arrival is logged.');
      await workspace.expectFile('log.txt', 'arrived\n');
      await workspace.expectMissing('half.txt');

      const requests = model.requests('main');
      expect(requests, '中断的回复各重问一次，工具只执行完整的那一次').toHaveLength(half.length + 4);
      expect(requests.at(-1)?.texts('tool'), '历史里只有一次工具结果').toHaveLength(1);
      expect(requests.at(-1)?.view.messages.flatMap((message) => message.calls), '历史里只有一次工具调用').toHaveLength(1);
    },
  );
}
