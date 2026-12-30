import { predictionLane, read, say, suggest, think } from '@moonshot-ai/testkit/model';

import { expect, expectPredictionsKeepThePrefix, expectSummary, scenario, solidPng } from '../../support/scenario';

const LIKE_KIMI = { maxContextSize: 262_144, capabilities: ['thinking', 'image_in'], extra: { support_efforts: ['low', 'high'], default_effort: 'high' } };
const SUMMARY = 'The user is checking the colors of a poster, which is red.';

scenario(
  'predicts the next prompt from the cached request of the turn that just ended, also after a restart, on another model and after compaction',
  {
    promptPrediction: 'product default',
    except: { acp: 'An editor draws its own input box and has no place for the suggestion.' },
    workspace: { 'poster.png': solidPng(16, 12, [200, 30, 30, 255]) },
    config: {
      models: {
        testkit: { provider: 'testkit', model: 'testkit-model', ...LIKE_KIMI },
        second: { provider: 'testkit', model: 'testkit-second-model', displayName: 'Second Model', ...LIKE_KIMI },
      },
    },
  },
  async ({ product, model }) => {
    const predictions = predictionLane(model);
    predictions.unscripted({ reply: suggest('print the poster') });
    model.lane('compaction').script(say(SUMMARY));
    const turn = async (prompt: string, reply: string) => {
      const before = predictions.requests().length;
      await product.send(prompt);
      await product.waitIdle();
      await product.expectReply(reply);
      await expect.poll(() => predictions.requests()[before]?.state, { message: `「${prompt}」答完后，产品预测了一次下一句` }).toBe('finished');
    };

    model.script(think('Look at it first.', read('poster.png')), think('It is red.', say('The poster is red.')));
    await turn('What color is poster.png?', 'The poster is red.');

    await product.restart();
    model.script(think('White on red.', say('White text reads best.')));
    await turn('Which text color fits?', 'White text reads best.');

    await product.switchModel('Second Model');
    model.script(think('Gold fits.', say('A thin gold frame.')));
    await turn('And which frame?', 'A thin gold frame.');

    await product.compact();
    model.script(think('No glare.', say('Matte paper.')));
    await turn('Which paper?', 'Matte paper.');

    const [, withPicture, reopened, switched, compacted] = model.requests('main');
    const pictures = [withPicture, reopened, switched].map((request) => request!.view.messages.flatMap((message) => message.parts).filter((part) => part.type === 'image').length);
    expect(pictures, '前提：读过的图片一直在历史里，重开和换模型后也在').toEqual([1, 1, 1]);
    expect(compacted!.body, '前提：主请求带着思考设置').toMatchObject({ thinking: { type: 'enabled', effort: 'high' } });
    expect(switched!.view.model, '前提：第三轮由另一个模型回答').toBe('testkit-second-model');
    expectSummary(compacted!, SUMMARY);
    expectPredictionsKeepThePrefix(model, ['main', 'main', 'prediction', 'main', 'prediction', 'main', 'prediction', 'compaction', 'main', 'prediction']);
  },
);
