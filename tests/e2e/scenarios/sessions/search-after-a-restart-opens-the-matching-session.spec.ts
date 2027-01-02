import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const HARBOR = '帮我规划港口旅行';
const MEADOW = '整理草地上的笔记';
const SUMMIT = '列出登山要带的装备';

scenario(
  'finds an earlier session by searching after a restart, and continues only its conversation',
  { onlyOn: ['tui', 'desktop', 'web'], reason: 'ACP has no search: session/list takes only a folder and a cursor, and the editor filters the list itself.' },
  async ({ product, model }) => {
    model.script(say('Harbor plan ready.'), say('Meadow notes ready.'), say('Summit list ready.'), say('Added the ferry.'));

    await product.send(HARBOR);
    await product.expectReply('Harbor plan ready.');
    await product.newSession();
    await product.send(MEADOW);
    await product.expectReply('Meadow notes ready.');
    await product.newSession();
    await product.send(SUMMIT);
    await product.expectReply('Summit list ready.');
    await product.waitIdle();

    await product.restart();
    await product.expectReply('Summit list ready.');
    await product.searchSession('港口', HARBOR);
    await product.send('再加一趟渡轮');
    await product.expectReply('Added the ferry.');
    await product.waitIdle();

    const continued = model.requests('main')[3];
    expect(continued?.texts('user'), '搜索打开的会话带着自己的原问题和追问').toEqual(expect.arrayContaining([HARBOR, '再加一趟渡轮']));
    expect(continued?.texts('assistant'), '搜索打开的会话保留自己的模型回复').toContain('Harbor plan ready.');
    expect(continued?.texts('user').some((text) => text === MEADOW || text === SUMMIT), '搜索打开的会话不混入其他会话的问题').toBe(false);
    await product.expectSessions([HARBOR, MEADOW, SUMMIT]);
  },
);
