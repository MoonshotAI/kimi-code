import { requestCost, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function picturesIn(model: FakeModel, request: ModelRequest | undefined): readonly (string | undefined)[] {
  const urls = (request?.view.messages ?? []).flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
  return urls.map((url) => model.uploads().find((upload) => url === `ms://${upload.id}`)?.filename);
}

scenario(
  'opens a conversation of hundreds of thousands of tokens with many screenshots, reads back to its start, goes on, compacts it and finds all of it again after a restart',
  { longSession: true },
  async ({ product, model, longSession }) => {
    model.script(say('Part 7 needs a second look.'), say('The review found one open point.'), say('It was part 7.'));
    model.lane('compaction').script(say('All parts were reviewed, and part 7 needs a second look.'));

    await product.newSession();
    await product.openSession(longSession.title, longSession.turns);
    await product.expectReply(longSession.turns.at(-1)!.reply);
    await product.send('Which part needs a second look?');
    await product.waitIdle();
    await product.expectReply('Part 7 needs a second look.');
    await product.compact();
    await product.send('What is still open?');
    await product.waitIdle();
    await product.expectReply('The review found one open point.');
    await product.restart();
    await product.newSession();
    await product.openSession(longSession.title, [
      ...longSession.turns,
      { prompt: 'Which part needs a second look?', reply: 'Part 7 needs a second look.' },
      { prompt: 'What is still open?', reply: 'The review found one open point.' },
    ]);
    await product.expectReply('The review found one open point.');
    await product.send('Which part was it?');
    await product.waitIdle();
    await product.expectReply('It was part 7.');

    const [whole, compacted, reopened] = model.requests('main');
    const users = whole!.texts('user');
    expect(longSession.turns.filter(({ prompt }) => !users.some((text) => text.includes(prompt))), '追问时模型收到以前的每一句提问').toEqual([]);
    expect(picturesIn(model, whole), '以前的截图一张不少，顺序不变').toEqual(longSession.pictures);
    expect(whole!.texts('tool'), '读过的文件和搜索结果都还在').toHaveLength(longSession.files.length + longSession.turns.length);
    expect(requestCost(whole!).messageBytes, '发给模型的对话真的有这么长').toBeGreaterThan(longSession.textBytes);
    for (const request of [compacted!, reopened!]) {
      expect(request.view.messages.some(({ text }) => text.includes('part 7 needs a second look')), '压缩后模型拿到摘要').toBe(true);
      expect(requestCost(request).messageBytes, '压缩后的请求小得多，重启后不会变回整段对话').toBeLessThan(longSession.textBytes / 10);
    }
    expect(picturesIn(model, compacted), '压缩后最近的截图还在').toContain(longSession.pictures.at(-1));
    expect(picturesIn(model, reopened), '重启前后带的截图一样').toEqual(picturesIn(model, compacted));
  },
);
