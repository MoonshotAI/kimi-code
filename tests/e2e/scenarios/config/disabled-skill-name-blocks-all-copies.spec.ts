import { say, skill } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const local = '.kimi-code/skills/dispatch/SKILL.md';
const shared = 'team/dispatch/SKILL.md';
const note = 'team/dispatch-note/SKILL.md';
const noteText = '---\nname: dispatch-note\ndescription: Format a loading slip.\n---\n\nAdd the yellow label.\n';
const project = '---\nname: dispatch\ndescription: Dispatch from the depot.\n---\n\nChoose the river crossing.\n';
const team = '---\nname: dispatch\ndescription: Dispatch from the station.\n---\n\nChoose the mountain pass.\n';

scenario(
  'blocks every copy of a skill disabled by name even if the model asks for a particular file',
  {
    workspace: { [local]: project, [shared]: team, [note]: noteText },
    config: { extra: { extra_skill_dirs: ['team'], skills: { config: [{ name: 'DisPatch', enabled: false }] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(
      skill('dispatch'),
      skill({ skill: 'dispatch', path: workspace.path(local) }),
      skill({ skill: 'dispatch', path: workspace.path(shared) }),
      skill('dispatch-note'),
      say('The slip is ready without a route.'),
    );
    await product.send('Check which route is available for the dispatch.');
    await product.waitIdle();
    await product.expectReply('The slip is ready without a route.');
    const requests = model.requests('main');
    expect(requests, '分别按名和两个文件路径调用，再调用相似名称的技能').toHaveLength(5);
    expect(requests[0]?.view.system, '混合大小写的禁用规则隐藏所有同名技能').not.toContain('Dispatch from the');
    for (const result of requests.slice(1, 4)) {
      expect(result.texts('tool').at(-1), '每一次调用都明确告知模型该技能被禁用').toContain('Skill "dispatch" is disabled');
      expect(result.userTextsSinceReply.join('\n'), '两个来源的正文都没有交给模型').not.toMatch(/river crossing|mountain pass/);
    }
    expect(requests[0]?.view.system, '相似名称仍在技能清单中').toContain('Format a loading slip.');
    expect(requests[4]?.userTextsSinceReply.join('\n'), '相似名称可独立加载自己的正文').toContain('Add the yellow label.');
    await workspace.expectFile(note, noteText);
    await workspace.expectFile(local, project);
    await workspace.expectFile(shared, team);
  },
);
