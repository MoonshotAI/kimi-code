import { bash, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps every request on one prompt cache prefix through tool calls, an approval and a restart',
  { provider: { modelName: 'k3.1-pro' }, workspace: { 'notes.txt': 'launch on friday\n' } },
  async ({ product, model, workspace }) => {
    model.script(read('notes.txt'), say('The notes say launch on friday.'));
    await product.send('Read notes.txt and tell me what it says.');
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'notes.txt', status: 'done' });
    await product.expectReply('The notes say launch on friday.');

    model.script(bash('echo checked | tee -a check.txt'), say('The check printed checked.'));
    await product.send('Append checked to check.txt with a shell command.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('The check printed checked.');

    await product.restart();
    await product.expectTranscript('The check printed checked.');

    model.script(read('notes.txt'), say('The notes still say launch on friday.'));
    await product.send('Read notes.txt once more.');
    await product.waitIdle();
    await product.expectReply('The notes still say launch on friday.');

    const requests = model.requests('main');
    expect(requests[1]?.texts('tool').join('\n'), '读取后，模型收到文件中的发布日期').toContain('launch on friday');
    expect(requests[3]?.texts('tool').join('\n'), '批准命令后，模型收到命令打印的 checked').toContain('checked');
    const main = model.promptCache().filter((entry) => entry.role === 'main' && !entry.rejected);
    expect(main, '工具、审批及重启前后共六次被接受的主通道请求').toHaveLength(6);
    expect(new Set(main.map((entry) => entry.cacheKey)).size, '工具、审批及重启前后始终使用同一个缓存键').toBe(1);
    expect(main.slice(1).map((entry) => entry.baseline), '工具、审批及重启后，主通道逐次接续缓存前缀').toEqual(main.slice(0, -1).map((entry) => entry.request));
    expect(main.slice(1).every((entry) => entry.reusedTokens > 0), '除首个请求外，每次主通道请求都复用了缓存').toBe(true);
    expect(model.promptCacheProblems(), '提示词缓存账本没有发现工具、审批或重启造成的异常').toEqual([]);
    await workspace.expectFile('notes.txt', 'launch on friday\n');
    await workspace.expectFile('check.txt', 'checked\n');
  },
);
