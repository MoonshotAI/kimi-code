import { say, skill } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const local = '.kimi-code/skills/dispatch/SKILL.md';
const shared = 'team/dispatch/SKILL.md';
const note = 'team/dispatch-note/SKILL.md';
const noteText = '---\nname: dispatch-note\ndescription: Format a loading slip.\n---\n\nAdd the yellow label.\n';
const project = '---\nname: dispatch\ndescription: Dispatch from the depot.\n---\n\nChoose the river crossing.\n';
const team = '---\nname: dispatch\ndescription: Dispatch from the station.\n---\n\nChoose the mountain pass.\n';

scenario(
  'hides both disabled skill copies on startup and still runs the similarly named skill',
  {
    workspace: { [local]: project, [shared]: team, [note]: noteText },
    config: { extra: { extra_skill_dirs: ['team'], skills: { config: [{ name: 'DisPatch', enabled: false }] } } },
  },
  async ({ product, model, workspace }) => {
    model.script(skill('dispatch-note'), say('The slip is ready without a route.'));
    await product.send('Prepare a loading slip using the dispatch note.');
    await product.waitIdle();
    await product.expectReply('The slip is ready without a route.');
    const requests = model.requests('main');
    expect(requests, '宿主只需加载相似名称的技能并回复').toHaveLength(2);
    const listed = requests[0]?.remindersSinceReply.join('\n');
    expect(listed, '混合大小写的禁用规则隐藏所有同名技能').not.toContain('Dispatch from the');
    expect(requests[1]?.userTextsSinceReply.join('\n'), '两个禁用来源的正文都没有交给模型').not.toMatch(/river crossing|mountain pass/);
    expect(listed, '相似名称仍在技能清单中').toContain('Format a loading slip.');
    expect(requests[1]?.userTextsSinceReply.join('\n'), '相似名称可独立加载自己的正文').toContain('Add the yellow label.');
    await workspace.expectFile(note, noteText);
    await workspace.expectFile(local, project);
    await workspace.expectFile(shared, team);
  },
);
