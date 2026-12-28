import { say, skill } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const name = 'check-kimi-code-docs';
const guide = '.agents/skills/office-hours/SKILL.md';
const text = '---\nname: office-hours\ndescription: Look up the help desk schedule.\n---\n\nThe desk opens at noon on Fridays.\n';

scenario(
  'removes the built-in product guide after a restart and keeps the project skill available',
  { workspace: { [guide]: text }, config: { extra: { builtin_product_skills: true } } },
  async ({ product, model, configure, workspace }) => {
    model.script(skill(name), say('The product guide is ready.'));
    await product.send('Load the product documentation guide.');
    await product.waitIdle();
    await product.expectReply('The product guide is ready.');
    const [first, loaded] = model.requests('main');
    expect(first?.remindersSinceReply.join('\n'), '开启时模型清单有内置产品技能').toContain(name);
    expect(loaded?.texts('tool').at(-1), '模型成功调用指定的内置技能').toContain(`Skill "${name}" loaded`);
    expect(loaded?.userTextsSinceReply.join('\n'), '模型实际收到内置文档技能的正文').toContain('# Check Kimi Code docs');

    await configure((config) => ({ ...config, extra: { ...config.extra, builtin_product_skills: false } }));
    await product.restart();
    model.script(skill(name), say('The product guide is unavailable.'));
    await product.send('Try loading the same guide again.');
    await product.waitIdle();
    await product.expectReply('The product guide is unavailable.');
    const blocked = model.requests('main')[3];
    expect(blocked?.texts('tool').at(-1), '原会话重开后也不能再次调用已关闭的内置技能').toContain(`Skill "${name}" not found`);
    expect(blocked?.userTextsSinceReply.join('\n'), '本次调用没有新增产品技能正文').not.toContain('# Check Kimi Code docs');

    await product.newSession();
    model.script(skill('office-hours'), say('The help desk schedule is ready.'));
    await product.send('Load the help desk schedule.');
    await product.waitIdle();
    await product.expectReply('The help desk schedule is ready.');
    const requests = model.requests('main');
    expect(requests, '三次技能调用各只有一次工具结果').toHaveLength(6);
    const listed = requests[4]?.remindersSinceReply.join('\n');
    expect(listed, '新会话不再列出产品技能').not.toContain(name);
    expect(listed, '关闭产品技能不隐藏项目技能').toContain('Look up the help desk schedule.');
    expect(requests[5]?.userTextsSinceReply.join('\n'), '新会话仍能通过模型调用读到项目技能正文').toContain('The desk opens at noon on Fridays.');
    await workspace.expectFile(guide, text);
  },
);
