import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'reads back a new terminal title and reopens only the renamed conversation after a restart',
  { onlyOn: ['tui'], reason: 'Only the terminal UI sets and reads the session title through /title.' },
  async ({ product, model }) => {
    const first = 'Plan the east route';
    const second = 'Plan the west route';
    const renamed = 'West route by rail';
    const followUp = 'Which stop was that?';
    const returnTrip = 'How do we get back?';
    model.script(say('Take the harbor ferry.'), say('Get off at the museum.'), say('The museum stop.'), say('Take the evening ferry.'));
    await product.send(first);
    await product.waitIdle();
    await product.newSession();
    await product.send(second);
    await product.waitIdle();
    await product.expectSessions([first, second]);

    await product.renameSession(renamed);
    await product.expectSessions([first, renamed]);
    await product.openSession(first);
    await product.expectReply('Take the harbor ferry.');
    await product.relaunch({ pick: renamed, firstPrompt: second });
    await product.expectSessions([first, renamed]);
    await product.expectReply('Get off at the museum.');
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('The museum stop.');
    await product.openSession(first);
    await product.expectReply('Take the harbor ferry.');
    await product.expectTranscript('The museum stop.', 0);
    await product.send(returnTrip);
    await product.waitIdle();
    await product.expectReply('Take the evening ferry.');

    const requests = model.requests('main');
    expect(requests, '改名、查看标题和重开会话均未产生额外模型请求').toHaveLength(4);
    expect(requests[1]?.texts('user'), '改名前西线会话已有自己的问题').toContain(second);
    expect(requests[1]?.texts('user'), '改名前西线会话没有东线的问题').not.toContain(first);
    expect(requests[2]?.texts('user'), '按新标题进入后，原有输入和提醒之后只多了追问').toEqual([...requests[1]!.texts('user'), followUp]);
    expect(requests[2]?.texts('assistant'), '改名会话只保留西线的原回答').toEqual(['Get off at the museum.']);
    expect(requests[3]?.texts('user'), '未改名的东线会话只新增了返程问题').toEqual([...requests[0]!.texts('user'), returnTrip]);
    expect(requests[3]?.texts('assistant'), '返回东线会话后只保留东线的原回答').toEqual(['Take the harbor ferry.']);
  },
);
