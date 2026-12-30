import { held, read, say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, scenario } from '../../support/scenario';

const SECOND = 'Second Model';

scenario(
  'finishes the running turn on the model it started with, and answers the next message with the model the user picked meanwhile, also after a restart',
  { config: { models: { second: { provider: 'testkit', model: 'testkit-second-model', maxContextSize: 262_144, displayName: SECOND } } } },
  async ({ product, model, workspace }) => {
    const date = 'Release on Friday.';
    const requirement = 'Hold until Mae signs off.';
    await workspace.write('notes.txt', `${date}\n${requirement}\n`);
    const reply = 'The release is on Friday.';
    model.script(held('looking', read('notes.txt')), say(reply), say('Answered by the second model.'), say('Still the second model.'));

    await product.send('When is the release?');
    await model.hold('looking').reached();
    await product.switchModelDuringTurn(SECOND);
    model.hold('looking').release();
    await product.waitIdle();
    await product.expectReply(reply);

    await product.send('Who answers now?');
    await product.waitIdle();
    await product.expectReply('Answered by the second model.');
    expect(model.requests('main').map((request) => [request.view.model, request.state]), '进行中的回合用原来的模型做完，下一条才换').toEqual([
      [DEFAULT_MODEL.modelName, 'finished'],
      [DEFAULT_MODEL.modelName, 'finished'],
      ['testkit-second-model', 'finished'],
    ]);

    await product.restart();
    await product.send('And after a restart?');
    await product.waitIdle();
    await product.expectReply('Still the second model.');
    const requests = model.requests('main');
    expect(requests, '重启后只新增一次追问').toHaveLength(4);
    expect(requests[3]?.view.model, '重启后会话还用换过的模型').toBe('testkit-second-model');

    const readId = model.callId(0, 0);
    for (const request of requests.slice(1)) {
      const results = request.view.messages.filter(message => message.role === 'tool' && message.callId === readId);
      expect(results, '读取后、换模型后和重启后各保留一份原文件结果').toHaveLength(1);
      expect(results[0]!.text, '模型收到文件中的发布日期').toContain(date);
      expect(results[0]!.text, '模型仍收到上一条回复未提及的发布条件').toContain(requirement);
    }
  },
);
