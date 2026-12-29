import { read, say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'continues a published session after automatic compaction and a restart with its summary and later file result',
  {
    releasedSession: '2.9.1',
    workspace: { 'venue.txt': 'Suite Z91\n', 'time.txt': 'Noon\n', 'arrival.txt': 'Gate C27\n' },
    config: { loopControl: { compaction_trigger_ratio: 0.5 } },
  },
  async ({ product, model, releasedSession, workspace }) => {
    const summary = 'Keep the earlier greeting. The venue reservation is Z91.';
    const next = 'Read the arrival instructions.';
    const followUp = 'What are the arrangements?';
    model.lane('compaction').script(say(summary));
    model.script(
      read('venue.txt'),
      withUsage({ input: 160_000, output: 1 }, read('time.txt')),
      say('The venue is booked.'),
      read('arrival.txt'),
      say('I found the gate.'),
      say('The meeting details are ready.'),
    );

    await product.newSession();
    await product.openSession(releasedSession.title);
    await product.expectTranscript(releasedSession.lastAnswer);
    await product.send('Check venue.txt and time.txt for the meeting.');
    await product.waitIdle();
    await product.expectReply('The venue is booked.');

    const compactions = model.requests('compaction');
    expect(compactions, '在旧会话中跨过阈值只触发一次自动压缩').toHaveLength(1);
    expect(compactions[0]?.texts('user'), '压缩请求包含发布版的提问').toContain(releasedSession.title);
    expect(compactions[0]?.texts('assistant'), '压缩请求包含发布版的答复').toContain(releasedSession.lastAnswer);
    expect(compactions[0]?.texts('tool').join('\n'), '前一个完整工具结果进入摘要请求').toContain('Suite Z91');
    expect(compactions[0]?.rawBody.includes('Noon'), '末次工具步骤保留在摘要后，不进入摘要请求').toBe(false);

    await product.send(next);
    await product.waitIdle();
    await product.expectReply('I found the gate.');

    const before = model.requests('main');
    expect(before, '三次读取与两次独立回答，重开前共五次请求').toHaveLength(5);
    expect(before[2]!.texts('user').join('\n'), '自动压缩后立刻使用新摘要').toContain(summary);
    const tools = before[4]!.view.messages.filter(message => message.role === 'tool');
    expect(tools, '压缩后的上下文保留末次压缩前工具结果与新的文件结果').toEqual([
      expect.objectContaining({ text: expect.stringContaining('Noon') }),
      expect.objectContaining({ text: expect.stringContaining('Gate C27') }),
    ]);

    await product.restart();
    await product.expectReply('I found the gate.');
    await product.expectTool({ name: 'Read', target: 'arrival.txt', status: 'done' });
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('The meeting details are ready.');

    const requests = model.requests('main');
    expect(requests, '重开并追问只新增一条请求').toHaveLength(6);
    expect(model.requests('compaction'), '重开不重复压缩').toHaveLength(1);
    const resumed = requests[5]!;
    expect(resumed.texts('user').join('\n').split(summary), '重开后只带一份摘要').toHaveLength(2);
    expect(resumed.texts('user').filter(text => text === releasedSession.title), '旧版首问在重开后的上下文里保留一次').toHaveLength(1);
    expect(resumed.texts('user'), '压缩后读取文件的要求仍在').toContain(next);
    expect(resumed.texts('assistant').filter(Boolean), '重开保留压缩后的回答且不重复带入旧回答').toEqual(['The venue is booked.', 'I found the gate.']);
    expect(resumed.view.messages.filter(message => message.role === 'tool'), '新工具的标识和完整结果在重开后保持一致').toEqual(tools);
    expect(resumed.userTextsSinceReply, '新问题只发一次').toEqual([followUp]);
    await workspace.expectFile('arrival.txt', 'Gate C27\n');
  },
);
