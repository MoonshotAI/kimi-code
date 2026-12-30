import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const summary = 'The user asked about the parser module, which tokenizes input and builds a syntax tree.';

scenario(
  'keeps the prompt cache prefix after the user compacts the context by hand, also across a restart',
  { provider: { modelName: 'k3.1-pro' } },
  async ({ product, model }) => {
    model.script(say('The parser tokenizes the input.'), say('The emitter writes the files.'), say('The linker joins them.'));
    model.lane('compaction').script(say(summary));

    await product.send('Describe the parser.');
    await product.waitIdle();
    await product.expectReply('The parser tokenizes the input.');
    await product.compact();

    await product.send('Describe the emitter.');
    await product.waitIdle();
    await product.expectReply('The emitter writes the files.');

    await product.restart();
    await product.send('Describe the linker.');
    await product.waitIdle();
    await product.expectReply('The linker joins them.');

    expect(model.requests('compaction'), '手动压缩及后续重启只触发一次压缩请求').toHaveLength(1);
    const requests = model.requests('main');
    expect(requests, '前提：手动压缩及重启前后共三次主通道请求').toHaveLength(3);
    for (const request of requests.slice(1)) {
      expect(request.texts('user').some((text) => text.includes(summary)), '手动压缩后及重启后，模型都收到压缩摘要').toBe(true);
      expect(request.texts('assistant'), '手动压缩后及重启后，不再夹带已压缩的原回答').not.toContain('The parser tokenizes the input.');
    }
    expect(requests[2]?.texts('assistant'), '重启后仍保留手动压缩之后的新回答').toContain('The emitter writes the files.');
    expect(requests.map((request) => request.view.system), '手动压缩及重启都不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '手动压缩及重启都不改工具列表').toEqual(requests.map(() => requests[0]?.tools));

    const entries = model.promptCache().filter((entry) => entry.role === 'main' || entry.role === 'compaction');
    expect(entries.map((entry) => entry.role), '手动压缩只在两次主通道请求之间发一次压缩请求').toEqual(['main', 'compaction', 'main', 'main']);
    expect(entries.map((entry) => entry.baseline), '压缩先与原主请求比较缓存，重启后接续压缩后前缀').toEqual([undefined, entries[0]?.request, entries[0]?.request, entries[2]?.request]);
    expect(entries.map((entry) => entry.break?.part), '手动压缩只在压缩后首个请求的历史处打断缓存').toEqual([undefined, undefined, 'history', undefined]);
    expect(entries[2]?.explanation, '提示词缓存账本将手动压缩断点归因为历史重建').toBe('the history restarts after compaction');
  },
);
