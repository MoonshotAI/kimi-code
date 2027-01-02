import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const original = 'Answer in one line.\n';
const revised = 'Answer in two lines.\n';

scenario(
  'tells the model once, without a restart, that the user edited AGENTS.md outside the product while the session is open',
  { config: { extra: { watch: { enabled: true } } }, workspace: { 'AGENTS.md': original } },
  async ({ product, model, workspace }) => {
    let turns = 0;
    const ask = async (): Promise<readonly string[]> => {
      turns += 1;
      model.script(say(['Answer ', `${turns}.`], { intervalMs: 500 }));
      await product.send(`Question ${turns}?`);
      await product.waitIdle();
      await product.expectReply(`Answer ${turns}.`);
      return model.requests('main').at(-1)?.remindersSinceReply.filter((text) => text.includes('AGENTS.md')) ?? [];
    };

    expect((await ask()).join('\n'), '前提：首轮已把项目指令全文交给模型').toContain(original.trim());

    await workspace.write('AGENTS.md', revised);
    let told: readonly string[] = [];
    while (told.length === 0 && turns < 12) told = await ask();
    expect(told, '不重启，改动在随后的提问里提醒一次').toHaveLength(1);
    expect(told[0]?.replaceAll('\\', '/'), '提醒指向改过的项目指令文件').toContain(workspace.path('AGENTS.md').replaceAll('\\', '/'));
    expect(told[0], '不是把旧指令再发一遍').not.toContain(original.trim());

    expect(await ask(), '没有新的改动时不再提醒').toEqual([]);
    await workspace.expectFile('AGENTS.md', revised);
  },
);
