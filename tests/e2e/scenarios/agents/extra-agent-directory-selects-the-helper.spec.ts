import { agent, read, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const profile = 'team roles/river-guide.md';
const shared = '---\nname: river-guide\ndescription: Locate the team pier.\ntools: [Read]\n---\nUse the river chart for each request.\n';
const personal = '---\nname: river-guide\ndescription: Check personal maps.\ntools: [Glob]\n---\nUse the personal atlas for each request.\n';

function helperChoices(request: ModelRequest | undefined) {
  return request?.remindersSinceReply.find((reminder) => reminder.includes('Available agent types')) ?? '';
}

function pier(request: ModelRequest) {
  return /Pier (\d+) is open\./.exec(request.texts('tool').at(-1) ?? '')?.[1];
}

scenario(
  'picks a named helper from the configured agent directory over a personal copy and returns its file result',
  {
    workspace: { [profile]: shared, 'chart.txt': 'Pier 17 is open.\n' },
    homeFiles: { '.agents/agents/river-guide.md': personal },
    config: { extra: { extra_agent_dirs: ['team roles'] } },
  },
  async ({ product, model, workspace, configure }) => {
    model.script(
      agent({ subagent_type: 'river-guide', description: 'Find the pier', prompt: 'Read chart.txt and identify the open pier.' }),
      (request) => say(`Meet at pier ${pier(request)}.`),
      say('The current trip is complete.'),
      agent({ subagent_type: 'river-guide', description: 'Check equipment', prompt: 'Which chart do you use?' }),
      say('Checked the fallback guide.'),
    );
    model.lane('subagent').script(
      read('chart.txt'),
      (request) => say(`Pier ${pier(request)} is open.`),
      say('The personal guide is ready.'),
    );
    await product.send('Ask the river guide which pier is open.');
    await product.waitIdle();
    await product.expectReply('Meet at pier 17.');
    const main = model.requests('main');
    const child = model.requests('subagent');
    expect(main, '主模型只派出一次助手并取得一次结果').toHaveLength(2);
    expect(child, '子 agent 只读一次文件并返回').toHaveLength(2);
    const choices = helperChoices(main[0]);
    expect(choices, '主模型看到额外目录中的助手和用途').toContain('river-guide: Locate the team pier.');
    expect(choices, '同名个人助手没有冒充该选项').not.toContain('Check personal maps.');
    expect(child[0]?.view.system, '实际启动的子 agent 采用团队指令').toContain('Use the river chart for each request.');
    expect(child[0]?.view.system, '团队指令没有混入同名个人副本').not.toContain('personal atlas');
    expect(child[0]?.tools, '子 agent 只获得团队允许的读取工具').toEqual(['Read', 'select_tools']);
    expect(child[1]?.texts('tool').at(-1), '子 agent 读到工作区文件里的真实位置').toContain('Pier 17 is open.');
    const result = main[1]?.texts('tool').at(-1);
    expect(result, '父模型收到实际调用的助手类型').toContain('actual_subagent_type: river-guide');
    expect(result, '父模型收到了助手从文件中读出的结果').toContain('Pier 17 is open.');
    await configure((config) => ({ ...config, extra: { ...config.extra, extra_agent_dirs: [] } }));
    await product.restart();
    await product.send('Finish this trip.');
    await product.waitIdle();
    await product.expectReply('The current trip is complete.');
    await product.newSession();
    await product.send('Ask the river guide what maps are available.');
    await product.waitIdle();
    await product.expectReply('Checked the fallback guide.');
    const current = model.requests('main');
    const helpers = model.requests('subagent');
    expect(current, '重启后续聊一次，新会话派出同名助手一次').toHaveLength(5);
    expect(helpers, '新会话只有一次新的助手请求').toHaveLength(3);
    const listing = helperChoices(current[3]);
    expect(listing, '移除额外目录后主模型看到个人助手').toContain('river-guide: Check personal maps.');
    expect(listing, '清单中移除团队版').not.toContain('Locate the team pier.');
    expect(helpers[2]?.view.system, '新助手使用个人指令').toContain('Use the personal atlas for each request.');
    expect(helpers[2]?.tools, '工具集跟随同名助手切换').toEqual(['Glob', 'select_tools']);
    expect(current[4]?.texts('tool').at(-1), '新助手的回复交给本次主模型').toContain('The personal guide is ready.');
    await workspace.expectFile('chart.txt', 'Pier 17 is open.\n');
    await workspace.expectFile(profile, shared);
  },
);
