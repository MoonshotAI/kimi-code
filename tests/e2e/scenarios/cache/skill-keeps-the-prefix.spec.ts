import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SKILL_FILE = '.kimi-code/skills/release-notes/SKILL.md';
const SKILL_BODY = 'List every change as one bullet that starts with Changed.';
const SKILL = `---\nname: release-notes\ndescription: Write release notes for the project.\n---\n\n${SKILL_BODY}\n`;

scenario(
  'keeps the system prompt, the tool list and the prompt cache prefix when the user starts a turn with a skill between two turns',
  { workspace: { [SKILL_FILE]: SKILL } },
  async ({ product, model, workspace }) => {
    model.script(say('Ready for the notes.'), say('Changed: the parser.'), say('That is the only change.'));
    await product.send('I want release notes.');
    await product.waitIdle();
    await product.expectReply('Ready for the notes.');

    await product.useSkill('release-notes');
    await product.waitIdle();
    await product.expectReply('Changed: the parser.');

    await product.send('Is that all?');
    await product.waitIdle();
    await product.expectReply('That is the only change.');

    const requests = model.requests('main');
    expect(requests, '前提：调用技能前后共三次主通道请求').toHaveLength(3);
    expect(requests[0]?.texts('user').join('\n'), '调用前，用户历史里没有提前加入技能正文').not.toContain(SKILL_BODY);
    expect(requests[1]?.userTextsSinceReply.join('\n'), '调用技能的回合将技能正文交给模型').toContain(SKILL_BODY);
    expect(requests[2]?.texts('user').filter((text) => text.includes(SKILL_BODY)), '后续对话里技能正文只保留一份').toHaveLength(1);
    expect(requests.map((request) => request.view.system), '调用技能不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '调用技能不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '调用技能后，主通道逐次接续缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.every((entry) => entry.break === undefined), '调用技能没有打断提示词缓存').toBe(true);
    await workspace.expectFile(SKILL_FILE, SKILL);
  },
);
