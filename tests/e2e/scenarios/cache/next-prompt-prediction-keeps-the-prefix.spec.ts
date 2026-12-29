import { held, predictionLane, read, say, suggest } from '@moonshot-ai/testkit/model';

import { expect, expectPredictionsKeepThePrefix, scenario } from '../../support/scenario';

const SUGGESTED = 'publish the release notes';

scenario(
  'keeps the prompt cache prefix while the product predicts the next prompt after every turn, whether the user waits for the suggestion or sends the next message first',
  {
    promptPrediction: 'product default',
    except: { acp: 'An editor draws its own input box and has no place for the suggestion.' },
    workspace: { 'notes.md': 'The release is on Friday.\n' },
  },
  async ({ product, model }) => {
    const predictions = predictionLane(model);
    predictions.script(suggest(SUGGESTED), held('second prediction', suggest(SUGGESTED)), suggest(SUGGESTED));
    model.script(read('notes.md'), say('It ships on Friday.'), say('Three days are left.'), say('Start with the changelog.'));

    await product.send('When is the release?');
    await product.waitIdle();
    await product.expectReply('It ships on Friday.');
    await expect.poll(() => predictions.requests()[0]?.state, { message: '第一轮结束后，预测请求已经答完' }).toBe('finished');

    await product.send('How many days are left?');
    await product.waitIdle();
    await product.expectReply('Three days are left.');
    await model.hold('second prediction').reached();

    await product.send('What should I start with?');
    await product.waitIdle();
    await product.expectReply('Start with the changelog.');
    await expect.poll(() => predictions.requests().map((request) => request.state), { message: '用户先发了下一条，等着的那次预测被取消，最后一轮照常预测' }).toEqual(['finished', 'aborted', 'finished']);

    expectPredictionsKeepThePrefix(model, ['main', 'main', 'prediction', 'main', 'prediction', 'main', 'prediction']);
    const last = model.requests('main').at(-1)!;
    expect(last.texts('user').filter((text) => !text.startsWith('<system-reminder>')), '主对话里只有用户自己发的三条，没有建议，也没有预测用的指令').toEqual([
      'When is the release?',
      'How many days are left?',
      'What should I start with?',
    ]);
    expect(last.texts('assistant').filter((text) => text !== ''), '预测的回答不进主对话').toEqual(['It ships on Friday.', 'Three days are left.']);
  },
);
