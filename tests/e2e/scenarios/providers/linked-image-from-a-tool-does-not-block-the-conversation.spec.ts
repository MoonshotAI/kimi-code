import { call, say, selectTools } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PICTURE = 'http://127.0.0.1:9/pet.png';
const DRAW = {
  name: 'draw',
  description: 'Draw a picture and return a link to it.',
  reply: { text: 'Your picture is ready.', content: [{ type: 'resource_link' as const, uri: PICTURE, name: 'pet.png', mimeType: 'image/png' }] },
};

scenario(
  'goes on with the conversation, also after a restart, when a tool returned a link to an image nobody can download',
  { mcp: { studio: { tools: [DRAW] } }, config: { defaultPermissionMode: 'auto' } },
  async ({ product, model }) => {
    model.script(selectTools('mcp__studio__draw'), call('mcp__studio__draw', {}), say('The picture is ready.'), say('It shows a pet.'), say('Yes, still a pet.'));

    await product.send('Draw a pet.');
    await product.waitIdle();
    await product.expectReply('The picture is ready.');
    await product.send('What does it show?');
    await product.waitIdle();
    await product.expectReply('It shows a pet.');
    await product.restart();
    await product.send('Still?');
    await product.waitIdle();
    await product.expectReply('Yes, still a pet.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '每个请求都被模型服务接受').toEqual(['finished', 'finished', 'finished', 'finished', 'finished']);
    expect(requests.slice(2).map((request) => request.texts('tool').some((text) => text.includes(PICTURE))), '模型一直看得到图片的地址').toEqual([true, true, true]);
  },
);
