import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const instructions = 'Use the project name Copper Finch in summaries.\n';

scenario(
  'keeps the prompt cache prefix across turns and a restart after the user trusts a new folder',
  {
    except: { acp: 'kimi acp never asks whether to trust the folder an editor opens.' },
    workspace: { 'AGENTS.md': instructions },
    workspaceTrust: 'trust',
  },
  async ({ product, model, workspace }) => {
    model.script(say('Copper Finch is ready.'), say('Copper Finch has two modules.'), say('Copper Finch ships on friday.'));
    await product.send('Summarize this project.');
    await product.waitIdle();
    await product.expectReply('Copper Finch is ready.');
    await product.send('How many modules does it have?');
    await product.waitIdle();
    await product.expectReply('Copper Finch has two modules.');

    await product.restart();
    await product.send('When does it ship?');
    await product.waitIdle();
    await product.expectReply('Copper Finch ships on friday.');

    const requests = model.requests('main');
    expect(requests, '前提：信任文件夹后及重启前后共三次主通道请求').toHaveLength(3);
    expect(requests.every((request) => request.texts('user').some((text) => text.includes(instructions.trim()))), '信任后每轮及重启后，请求都带着项目指令').toBe(true);
    expect(requests.map((request) => request.remindersSinceReply.filter((text) => text.includes(instructions.trim())).length), '项目指令只随首轮交给模型一次，没有改动时重启后不重复').toEqual([1, 0, 0]);
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.slice(1).map((entry) => entry.baseline), '信任后的连续对话及重启后逐次接续缓存前缀').toEqual(main.slice(0, -1).map((entry) => entry.request));
    expect(main.every((entry) => entry.break === undefined), '信任后的连续对话及重启都没有打断提示词缓存').toBe(true);
    await workspace.expectFile('AGENTS.md', instructions);
  },
);
