import { say, skill, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const local = '.kimi-code/skills/handoff/SKILL.md';
const shared = 'team guides/handoff/SKILL.md';
const projectGuide = '---\nname: handoff\ndescription: Prepare the local handoff.\n---\n\nSend crate $0 to the Cedar desk.\n';
const teamGuide = '---\nname: handoff\ndescription: Prepare the team handoff.\n---\n\nSend crate $0 to the Linden desk.\n';

function destination(request: ModelRequest) {
  const instruction = request.userTextsSinceReply.join('\n');
  return say(/Send crate \w+ to the \w+ desk\./.exec(instruction)?.[0] ?? 'No delivery instruction.');
}

scenario(
  'uses the project skill first and falls back to the extra directory after disabling only the project copy',
  {
    workspace: { [local]: projectGuide, [shared]: teamGuide },
    config: { extra: { extra_skill_dirs: ['team guides'] } },
  },
  async ({ product, model, configure, workspace }) => {
    model.script(skill({ skill: 'handoff', args: 'A14' }), destination);
    await product.send('Prepare the handoff for A14.');
    await product.waitIdle();
    await product.expectReply('Send crate A14 to the Cedar desk.');
    const [first, loaded] = model.requests('main');
    expect(first?.tools, '宿主向模型提供技能调用工具').toContain('Skill');
    const listed = first?.remindersSinceReply.join('\n');
    expect(listed, '第一次请求列出项目版技能').toContain('Prepare the local handoff.');
    expect(listed, '技能清单没有提前泄漏正文').not.toContain('Cedar desk');
    expect(loaded?.texts('tool').at(-1), '模型收到指定技能已加载的回执').toContain('Skill "handoff" loaded');
    expect(loaded?.userTextsSinceReply.join('\n'), '按名调用优先读取项目副本且展开实参').toContain('Send crate A14 to the Cedar desk.');
    expect(loaded?.userTextsSinceReply.join('\n'), '首次调用没有混入额外目录中的正文').not.toContain('Linden desk');

    const path = workspace.path(local);
    await configure((config) => ({ ...config, extra: { ...config.extra, skills: { config: [{ path, enabled: false }] } } }));
    await product.restart();
    model.script(skill({ skill: 'handoff', path }), skill({ skill: 'handoff', args: 'B27' }), destination);
    await product.send('Recheck the original guide and prepare the handoff for B27.');
    await product.waitIdle();
    await product.expectReply('Send crate B27 to the Linden desk.');
    const resumed = model.requests('main');
    expect(resumed, '之前的路径和同名默认项各调用一次').toHaveLength(5);
    expect(resumed[3]?.texts('tool').at(-1), '指定先前的绝对路径不能重新载入停用副本').toContain('Skill "handoff" is disabled');
    expect(resumed[3]?.userTextsSinceReply.join('\n'), '被拒绝的调用没有补发旧正文').not.toContain('Cedar desk');
    expect(resumed[4]?.userTextsSinceReply.join('\n'), '同名调用改用额外目录中的新正文和本次实参').toContain('Send crate B27 to the Linden desk.');
    expect(resumed[4]?.userTextsSinceReply.join('\n'), '同一轮不再引入已禁用的项目副本').not.toContain('Cedar desk');

    await product.newSession();
    model.script(say('Ready for another delivery.'), say('The delivery checklist is open.'));
    await product.send('Which guides are available?');
    await product.waitIdle();
    await product.expectReply('Ready for another delivery.');
    const fresh = model.requests('main');
    expect(fresh, '只用新会话的首个请求核对当前清单').toHaveLength(6);
    const relisted = fresh[5]?.remindersSinceReply.join('\n');
    expect(relisted, '新会话列出同名团队版').toContain('Prepare the team handoff.');
    expect(relisted, '新会话不再列出本地版').not.toContain('Prepare the local handoff.');
    await product.useSkill('handoff');
    await product.waitIdle();
    await product.expectReply('The delivery checklist is open.');
    const manual = model.requests('main');
    expect(manual, '用户选择技能只发送一次').toHaveLength(7);
    expect(manual[6]?.userTextsSinceReply.join('\n'), '手动调用与模型调用选中同一份团队指令').toContain('Linden desk');
    expect(manual[6]?.userTextsSinceReply.join('\n'), '手动调用也不能触发已禁用的项目版').not.toContain('Cedar desk');
    await workspace.expectFile(local, projectGuide);
    await workspace.expectFile(shared, teamGuide);
  },
);
