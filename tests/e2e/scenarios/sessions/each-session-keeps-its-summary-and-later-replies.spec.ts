import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('keeps each compacted session’s summary and later messages together when reopening both after a restart', {}, async ({ product, model }) => {
  const lake = { title: 'Plan the lake outing.', first: 'We can rent a canoe.', summary: 'Canoe reserved at Cedar Lake.', update: 'Add lunch.', reply: 'A picnic is booked.' };
  const hill = { title: 'Plan the hill outing.', first: 'We can take a cable car.', summary: 'Tickets reserved for Pine Hill.', update: 'Add a guide.', reply: 'A ranger will join us.' };
  const followUp = 'Confirm this itinerary.';
  model.script(say(lake.first), say(lake.reply), say(hill.first), say(hill.reply), say('Hill trip confirmed.'), say('Lake trip confirmed.'));
  model.lane('compaction').script(say(lake.summary), say(hill.summary));

  for (const plan of [lake, hill]) {
    if (plan === hill) await product.newSession();
    await product.send(plan.title);
    await product.waitIdle();
    await product.expectReply(plan.first);
    await product.compact();
    await product.send(plan.update);
    await product.waitIdle();
    await product.expectReply(plan.reply);
  }
  const summaries = model.requests('compaction');
  expect(summaries.map(request => request.texts('assistant')), '两次压缩各自只处理当前会话的答复').toEqual([[lake.first], [hill.first]]);

  await product.restart();
  for (const [plan, other, answer] of [[hill, lake, 'Hill trip confirmed.'], [lake, hill, 'Lake trip confirmed.']] as const) {
    if (plan === lake) await product.openSession(lake.title);
    await product.expectReply(plan.reply);
    await product.expectAbsent(other.reply);
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply(answer);

    const request = model.requests('main').at(-1)!;
    const history = request.texts('user').join('\n');
    expect(history.split(plan.summary), '本会话的摘要恰好出现一次').toHaveLength(2);
    expect(history, '上下文不含另一会话的摘要').not.toContain(other.summary);
    expect(history, '上下文不含另一会话的补充要求').not.toContain(other.update);
    expect(history, '上下文不含另一会话的开场问题').not.toContain(other.title);
    expect(request.texts('user').filter(text => text === plan.update), '压缩后的补充要求保留一次').toHaveLength(1);
    expect(request.texts('assistant'), '只保留本会话压缩之后的一次答复').toEqual([plan.reply]);
    expect(request.userTextsSinceReply, '本次追问只发一次').toEqual([followUp]);
  }
  expect(model.requests('main'), '重开没有重发旧问题').toHaveLength(6);
  expect(model.requests('compaction'), '重开没有重新压缩').toHaveLength(2);
});
