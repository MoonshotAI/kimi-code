import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const GUIDE = '---\nname: handoff\ndescription: Prepare the handoff.\n---\n\nSend the crate to the Cedar desk.\n';

scenario(
  'runs a project skill the user adds while the terminal UI is open, once /reload has loaded it',
  { onlyOn: ['tui'], reason: 'Only the terminal UI has a /reload command the user types; the other surfaces load skills when a session opens.' },
  async ({ product, model, workspace }) => {
    model.script(say('Ready.'), say('The crate is on its way.'));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.expectReply('Ready.');

    await workspace.write('.kimi-code/skills/handoff/SKILL.md', GUIDE);
    await product.reload();
    await product.useSkill('handoff');
    await product.waitIdle();
    await product.expectReply('The crate is on its way.');

    const requests = model.requests('main');
    expect(requests, '重新载入不请求模型，调用技能只请求一次').toHaveLength(2);
    expect(requests[0]?.texts('user').join('\n'), '前提：加技能之前模型没有它的正文').not.toContain('Cedar desk');
    expect(requests[1]?.userTextsSinceReply.join('\n'), '模型收到新技能的正文，而不是原样的命令文字').toContain('Send the crate to the Cedar desk.');
  },
);
