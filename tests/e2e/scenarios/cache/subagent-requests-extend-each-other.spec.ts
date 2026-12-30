import { agent, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the prompt cache prefix for a subagent that uses a tool and for the main agent around it, and starts the next subagent of the same type from the same instructions and tools',
  { provider: { modelName: 'k3.1-pro' }, workspace: { 'notes.txt': 'launch on friday\n', 'agenda.txt': 'review on monday\n' } },
  async ({ product, model, workspace }) => {
    model.script(agent({ prompt: 'Read notes.txt and report what it says.', description: 'read notes' }), say('The helper says the notes mention friday.'));
    model.lane('subagent').script(read('notes.txt'), say('notes.txt says launch on friday.'));
    await product.send('Ask a helper to read notes.txt.');
    await product.waitIdle();
    await product.expectReply('The helper says the notes mention friday.');
    model.script(agent({ prompt: 'Read agenda.txt and report what it says.', description: 'read agenda' }), say('The agenda mentions monday.'));
    model.lane('subagent').script(read('agenda.txt'), say('agenda.txt says review on monday.'));
    await product.send('Ask another helper to read agenda.txt.');
    await product.waitIdle();
    await product.expectReply('The agenda mentions monday.');

    expect(model.requests('main')[1]?.texts('tool').join('\n'), '主通道收到子 agent 读出的文件内容').toContain('notes.txt says launch on friday.');
    const entries = model.promptCache();
    const subagent = entries.filter((entry) => entry.role === 'subagent');
    expect(subagent.map((entry) => entry.continues), '两个子 agent 的工具结果请求各自延续自己的首个请求').toEqual([false, true, false, true]);
    expect(subagent.map((entry) => entry.baseline), '两个子 agent 都用自己的前一个请求作为缓存基线').toEqual([undefined, subagent[0]?.request, undefined, subagent[2]?.request]);
    const [first, , second] = model.requests('subagent');
    expect(second?.view.system, '同类型的下一个子 agent 用一字不差的系统提示词，能读到前一个的缓存').toBe(first?.view.system);
    expect(second?.view.tools, '同类型的下一个子 agent 用同样顺序的同一组工具，能读到前一个的缓存').toEqual(first?.view.tools);
    const main = entries.filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '子 agent 调用前后，主通道逐次接续缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request, main[2]?.request]);
    expect(entries.every((entry) => entry.break === undefined), '子 agent 用工具及主通道继续都没有打断提示词缓存').toBe(true);
    await workspace.expectFile('notes.txt', 'launch on friday\n');
    await workspace.expectFile('agenda.txt', 'review on monday\n');
  },
);
