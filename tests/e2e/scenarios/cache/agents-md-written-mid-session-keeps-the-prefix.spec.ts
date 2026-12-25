import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const instructions = 'Summarize each module in one line.\n';
const revised = 'Summarize each module in two lines.\n';

scenario(
  'announces a new AGENTS.md with the next prompt and a changed one after a restart, once each, and keeps the prompt cache prefix when file watching is off',
  { config: { extra: { watch: { enabled: false } } } },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'), say('Two modules.'), say('Start with the service.'), say('Review the library.'));
    await product.send('Help me review this project.');
    await product.waitIdle();
    await product.expectReply('Ready.');

    await workspace.write('AGENTS.md', instructions);
    await product.send('How many modules are there?');
    await product.waitIdle();
    await product.expectReply('Two modules.');

    await workspace.write('AGENTS.md', revised);
    await product.restart();
    await product.send('What should I check first?');
    await product.waitIdle();
    await product.expectReply('Start with the service.');
    await product.send('And next?');
    await product.waitIdle();
    await product.expectReply('Review the library.');

    await workspace.expectFile('AGENTS.md', revised);
    const requests = model.requests('main');
    expect(requests, '重启前后各两轮，每轮一次主请求').toHaveLength(4);
    const reminders = requests.map((request) =>
      request.remindersSinceReply.filter((text) => text.includes('AGENTS.md')),
    );
    expect(reminders.map((items) => items.length), '关闭监听后，新写入的文件在下一轮提醒一次，改过的文件在重启后的首轮提醒一次，再下一轮不重复').toEqual([0, 1, 1, 0]);
    const path = workspace.path('AGENTS.md').replaceAll('\\', '/');
    expect(reminders[1]?.[0], '新写入的项目指令全文交给模型').toContain(instructions.trim());
    expect(reminders[2]?.[0]?.replaceAll('\\', '/'), '重启后的提醒指向改过的项目指令文件').toContain(path);
    expect(reminders[2]?.[0], '重启后的提醒不是把旧指令再发一遍').not.toContain(instructions.trim());

    expect(requests[0]?.view.system, '首轮还没有项目指令').not.toContain(instructions.trim());
    expect(requests.map((request) => request.view.system), '新增指令和重启都不重写系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '四轮请求逐次接续前一轮缓存').toEqual([undefined, main[0]?.request, main[1]?.request, main[2]?.request]);
    expect(main.every((entry) => entry.break === undefined), '新增指令和重启都没有打断缓存').toBe(true);
  },
);
