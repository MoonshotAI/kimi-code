import { read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the system prompt, the tool list and the prompt cache prefix when the user reloads the session without changing the configuration',
  {
    except: { acp: 'ACP has no request to reload a session, and kimi acp does not offer /reload to the editor.' },
    workspace: { 'notes.txt': 'alpha\n' },
  },
  async ({ product, model, workspace }) => {
    model.script(read('notes.txt'), say('It says alpha.'), say('It still says alpha.'));
    await product.send('Read notes.txt.');
    await product.waitIdle();
    await product.expectReply('It says alpha.');

    await product.reload();
    await product.send('What did it say?');
    await product.waitIdle();
    await product.expectReply('It still says alpha.');

    const requests = model.requests('main');
    expect(requests, '重新加载没有重发，读取及追问共三次主通道请求').toHaveLength(3);
    expect(requests[2]?.texts('user'), '重新加载后，模型仍收到原来的读文件请求').toContain('Read notes.txt.');
    expect(requests[2]?.texts('tool').join('\n'), '重新加载后，模型仍收到原来的文件读取结果').toContain('alpha');
    expect(requests.map((request) => request.view.system), '配置未变时，重新加载不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '配置未变时，重新加载不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '重新加载后，主通道逐次接续缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.every((entry) => entry.break === undefined), '配置未变时，重新加载没有打断提示词缓存').toBe(true);
    await workspace.expectFile('notes.txt', 'alpha\n');
  },
);
