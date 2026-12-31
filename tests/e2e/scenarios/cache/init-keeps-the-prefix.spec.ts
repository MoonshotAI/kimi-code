import { say, write } from '@moonshot-ai/testkit/model';

import { approveRepositoryEdit, expect, scenario } from '../../support/scenario';

const INSTRUCTIONS = '# Copper Finch\n\nRun the tests with make check.\n';

scenario(
  'keeps the system prompt, the tool list and the prompt cache prefix after the user generates AGENTS.md with /init and goes on',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI offers /init; the Desktop and Web slash menus and kimi acp have no command that generates AGENTS.md.',
  },
  async ({ product, model, workspace }) => {
    model.script(
      say('Hello there.'),
      write({ path: 'AGENTS.md', content: INSTRUCTIONS }),
      say('AGENTS.md is written.'),
      say('Run make check.'),
      say('It is called Copper Finch.'),
    );
    await product.send('Hello.');
    await product.waitIdle();
    await product.expectReply('Hello there.');

    await product.init();
    await approveRepositoryEdit(product, { name: 'Write', target: 'AGENTS.md' });
    await product.waitIdle();
    await workspace.expectFile('AGENTS.md', INSTRUCTIONS);

    await product.send('How do I run the tests?');
    await product.waitIdle();
    await product.expectReply('Run make check.');
    await product.send('What is the project called?');
    await product.waitIdle();
    await product.expectReply('It is called Copper Finch.');

    const requests = model.requests('main');
    expect(requests, '前提：问候、/init 主 Agent 回合（含工具续步）及后续两次提问共五次主通道请求').toHaveLength(5);
    const told = requests[2]?.remindersSinceReply.join('\n') ?? '';
    expect(told, '写完 AGENTS.md 后，同一回合的下一次请求就带上新的项目指令').toContain('Run the tests with make check.');
    expect(requests[0]?.view.system, '前提：生成前系统提示词不含新项目测试指令').not.toContain('Run the tests with make check.');
    expect(requests.map((request) => request.view.system), '/init 生成项目指令后不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '/init 生成项目指令后不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '生成项目指令后，主通道逐次接续缓存前缀').toEqual([
      undefined,
      main[0]?.request,
      main[1]?.request,
      main[2]?.request,
      main[3]?.request,
    ]);
    expect(main.every((entry) => entry.break === undefined), '/init 生成项目指令没有打断提示词缓存').toBe(true);
  },
);
