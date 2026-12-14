import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const UNDO = 'the user withdrew the last prompt, so the history ends before it';

scenario(
  'breaks the prompt cache only in the history, and continues from there, when the user withdraws the last prompt with undo and sends it again',
  {
    except: { acp: 'ACP has no request to withdraw a message, and an editor keeps its own input.' },
    workspace: { 'notes.txt': 'alpha\n' },
  },
  async ({ product, model }) => {
    const question = 'What does notes.txt say?';
    model.script(say('Hello there.'), read('notes.txt'), say('It says alpha.'), say('It still says alpha.'), say('Goodbye.'));

    await product.send('Hello.');
    await product.waitIdle();
    await product.expectReply('Hello there.');
    await product.send(question);
    await product.waitIdle();
    await product.expectReply('It says alpha.');

    await product.undo();
    await product.expectComposer(question);
    await product.expectReply('Hello there.');

    model.expectCacheBreak(UNDO, { at: 'history', keepsBefore: question });
    await product.submit(question);
    await product.waitIdle();
    await product.expectReply('It still says alpha.');

    await product.send('Thanks, that is all.');
    await product.waitIdle();
    await product.expectReply('Goodbye.');

    const requests = model.requests('main');
    expect(requests, '前提：撤销并重发前后共五次主通道请求').toHaveLength(5);
    expect(requests[2]?.texts('tool').join('\n'), '前提：撤销前，模型已收到文件读取结果').toContain('alpha');
    expect(requests[3]?.texts('tool'), '撤销再重发后，不再夹带被撤回的工具结果').toEqual([]);
    expect(requests[3]?.texts('assistant'), '撤销再重发后，不再夹带被撤回的回答').not.toContain('It says alpha.');
    expect(requests[3]?.texts('user').filter((text) => text === question), '撤销再重发后，用户问题只保留一份').toHaveLength(1);
    expect(requests.map((request) => request.view.system), '撤销再重发不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '撤销再重发不改工具列表').toEqual(requests.map(() => requests[0]?.tools));

    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.break?.part), '仅在撤销后重发的历史部分打断提示词缓存').toEqual([undefined, undefined, undefined, 'history', undefined]);
    expect(main[3]?.break?.region, '撤销造成的缓存断点位于消息区域').toBe('messages');
    expect(main[3]?.explanation, '提示词缓存账本将断点归因为用户撤回最后一条消息').toBe(UNDO);
    expect(main[3]?.reusedTokens, '撤销后仍完整复用开场请求的缓存前缀').toBeGreaterThanOrEqual(main[0]?.totalTokens ?? Number.POSITIVE_INFINITY);
    expect(main[4]?.baseline, '后续对话接续撤销后重发请求的缓存前缀').toBe(main[3]?.request);
  },
);
