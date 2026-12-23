import { chatChunks, say, type RawStep } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

type Delta = Readonly<Record<string, unknown>>;

const tool = (...entries: readonly Delta[]): Delta => ({ tool_calls: entries });
const [ONE, TWO] = ['{"command":"echo one >> log.txt"}', '{"command":"echo two >> log.txt"}'] as const;
const halves = (text: string): readonly [string, string] => [text.slice(0, 14), text.slice(14)];

const SHAPES: readonly { readonly title: string; readonly step: RawStep; readonly log: string }[] = [
  {
    title: 'repeats the call ID and an empty name in every piece',
    step: chatChunks(halves(ONE).map((piece, index) => tool({ index: 0, id: 'call_0', type: 'function', function: { name: index === 0 ? 'Bash' : '', arguments: piece } })), { finish: 'tool_calls' }),
    log: 'one\n',
  },
  {
    title: 'leaves the ID empty after the first piece and finishes with "stop"',
    step: chatChunks(halves(ONE).map((piece, index) => tool({ index: 0, id: index === 0 ? 'call_0' : '', type: 'function', function: { name: index === 0 ? 'Bash' : null, arguments: piece } })), { finish: 'stop' }),
    log: 'one\n',
  },
  {
    title: 'announces the ID before the name',
    step: chatChunks([tool({ index: 0, id: 'call_0', type: 'function' }), tool({ index: 0, function: { name: 'Bash', arguments: '' } }), ...halves(ONE).map((piece) => tool({ index: 0, function: { arguments: piece } }))], { finish: 'tool_calls' }),
    log: 'one\n',
  },
  {
    title: 'sends whole calls without an index',
    step: chatChunks([tool({ id: 'call_0', type: 'function', function: { name: 'Bash', arguments: ONE } }), tool({ id: 'call_1', type: 'function', function: { name: 'Bash', arguments: TWO } })], { finish: 'tool_calls' }),
    log: 'one\ntwo\n',
  },
  {
    title: 'mixes the pieces of parallel calls',
    step: chatChunks([
      tool({ index: 0, id: 'call_0', type: 'function', function: { name: 'Bash', arguments: '' } }, { index: 1, id: 'call_1', type: 'function', function: { name: 'Bash', arguments: '' } }),
      ...[0, 1].map((half) => tool({ index: 0, function: { arguments: halves(ONE)[half] } }, { index: 1, function: { arguments: halves(TWO)[half] } })),
    ], { finish: 'tool_calls' }),
    log: 'one\ntwo\n',
  },
];

for (const { title, step, log } of SHAPES) {
  scenario(
    `runs each tool call once with its own arguments when a gateway ${title}`,
    { provider: { type: 'openai', capabilities: ['tool_use'] }, config: { defaultPermissionMode: 'auto' } },
    async ({ product, model, workspace }) => {
      const lines = log.trimEnd().split('\n').length;
      model.script(step, say('Logged.'), step, say('Logged again.'));

      await product.send('Log it.');
      await product.waitIdle();
      await product.expectReply('Logged.');
      await workspace.expectFile('log.txt', log);
      await product.restart();
      await product.send('Once more.');
      await product.waitIdle();
      await product.expectReply('Logged again.');
      await workspace.expectFile('log.txt', log + log);

      const requests = model.requests('main');
      expect(requests.map((request) => request.state), '每个请求都被接受').toEqual(Array.from({ length: 4 }, () => 'finished'));
      const messages = requests[3]!.view.messages;
      expect(messages.flatMap((message) => message.calls).map((invocation) => [invocation.name, JSON.parse(invocation.arguments)]), '历史里每个调用的名字和参数都完整').toEqual(
        [...log.trimEnd().split('\n'), ...log.trimEnd().split('\n')].map((word) => ['Bash', { command: `echo ${word} >> log.txt` }]),
      );
      expect(messages.filter((message) => message.role === 'tool'), '每个调用各有一个结果').toHaveLength(lines * 2);
    },
  );
}
