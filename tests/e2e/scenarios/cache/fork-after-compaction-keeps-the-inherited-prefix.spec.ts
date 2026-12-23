import { read, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, expectSummary, scenario } from '../../support/scenario';

function inheritedPrefix(request: ModelRequest, length?: number) {
  const body = request.body as { messages: readonly unknown[]; tools: readonly unknown[]; model: string; thinking?: unknown; reasoning_effort?: unknown; response_format?: unknown };
  return {
    protocol: request.protocol,
    model: body.model,
    thinking: body.thinking,
    effort: body.reasoning_effort,
    format: body.response_format,
    tools: body.tools,
    messages: body.messages.slice(0, length),
  };
}

scenario(
  'keeps the compacted source prefix on the first fork request and isolates the next compaction across a restart',
  { workspace: { 'port.txt': 'North quay N47\n' } },
  async ({ product, model, workspace }) => {
    const title = 'Plan the delivery.';
    const source = 'A delivery route has been drafted.';
    const branch = 'The alternate route goes by rail.';
    const alternate = 'Try a rail route.';
    model.lane('compaction').script(say(source), say(branch));
    model.script(
      say('Draft complete.'), read('port.txt'), say('The port is available.'),
      say('Rail route selected.'), say('The train is ready.'), say('The ship is ready.'), say('Depart by rail.'),
    );

    await product.send(title);
    await product.waitIdle();
    await product.expectReply('Draft complete.');
    await product.compact();
    await product.send('Read port.txt.');
    await product.waitIdle();
    await product.expectReply('The port is available.');
    await product.fork();
    await product.expectTranscript('The port is available.');
    await product.send(alternate);
    await product.waitIdle();
    await product.expectReply('Rail route selected.');

    const before = model.requests('main')[2]!;
    const fork = model.requests('main')[3]!;
    expectSummary(before, source, ['Draft complete.']);
    expect(before.texts('tool').join('\n'), '分叉前的前缀实际含有工具结果').toContain('North quay N47');
    const shared = inheritedPrefix(before);
    expect(JSON.stringify(inheritedPrefix(fork, shared.messages.length)) === JSON.stringify(shared), '换键首请求原样继承系统、工具定义、摘要和调用结果').toBe(true);
    expectSummary(fork, source, ['Draft complete.']);
    expect(fork.texts('tool'), '分支不应额外复制读取结果').toEqual(before.texts('tool'));
    expect(fork.texts('assistant').filter(Boolean), '分叉承接刚刚读完文件的答复').toEqual(['The port is available.']);
    expect(fork.userTextsSinceReply, '首个分支问题只发送一次').toEqual([alternate]);

    await product.compact();
    await product.send('Is the train ready?');
    await product.waitIdle();
    await product.expectReply('The train is ready.');
    await product.openSession(title);
    await product.send('Is the ship ready?');
    await product.waitIdle();
    await product.expectReply('The ship is ready.');
    await product.restart();
    await product.expectReply('The ship is ready.');
    await product.openSession(`Fork: ${title}`);
    await product.expectReply('The train is ready.');
    await product.send('How should we depart?');
    await product.waitIdle();
    await product.expectReply('Depart by rail.');
    await workspace.expectFile('port.txt', 'North quay N47\n');

    const requests = model.requests('main');
    for (const request of [requests[4]!, requests[6]!]) {
      expectSummary(request, branch, [source, 'North quay N47', 'The ship is ready.']);
      expect(request.texts('user'), '分支重新压缩后保留改道请求').toContain(alternate);
    }
    expectSummary(requests[5]!, source, [alternate, branch, 'Rail route selected.', 'The train is ready.']);
    expect(requests[6]!.texts('assistant'), '分支重启后接上自己的最近答复').toContain('The train is ready.');

    const entries = model.promptCache().filter(entry => entry.role === 'main' || entry.role === 'compaction');
    expect(entries.map(entry => entry.role), '只在源会话和分支各压缩一次').toEqual(['main', 'compaction', 'main', 'main', 'main', 'compaction', 'main', 'main', 'main']);
    const a = entries[0]!.cacheKey;
    const b = entries[4]!.cacheKey;
    expect(b, '分支使用新缓存键').not.toBe(a);
    expect(entries.map(entry => entry.cacheKey), '两次压缩、切回和重启都使用各自的键').toEqual([a, a, a, a, b, b, b, a, b]);
    expect(entries.map(entry => entry.baseline), '分叉首请求没有同键基线，源与分支随后各自接续').toEqual([
      undefined, entries[0]!.request, entries[0]!.request, entries[2]!.request, undefined, entries[4]!.request, entries[4]!.request, entries[3]!.request, entries[6]!.request,
    ]);
    expect(entries.map(entry => entry.break?.part), '只有各自压缩后首次主请求的历史可变').toEqual([undefined, undefined, 'history', undefined, undefined, undefined, 'history', undefined, undefined]);
  },
);
