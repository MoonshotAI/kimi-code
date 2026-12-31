import { say } from '@moonshot-ai/testkit/model';

import { ACCOUNT_PRO, expect, scenario } from '../../support/scenario';

const COSTS_MORE = "Switching to 'Max' thinking effort increases token usage.";
const LOSES_CACHE = 'It may also invalidate the current prompt cache';

function effortOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'thinking' in body ? body.thinking : undefined;
}

scenario(
  'asks before the thinking effort goes to Max in a new session and before any change in a running one, and changes it only once the user confirms',
  {
    kimiAccount: 'only',
    accountModels: [ACCOUNT_PRO],
    except: { acp: 'An editor sets the thinking effort of a session itself, and kimi acp has no request that asks the user about it.' },
  },
  async ({ product, model }) => {
    model.script(say('Thought hard about the route.'), say('Thought hard again.'), say('Thought a little.'));

    await product.signIn();
    await product.setThinkingEffort('max', { asks: { says: COSTS_MORE, choose: 'cancel' } });
    await product.send('Plan the route.');
    await product.waitIdle();
    await product.expectReply('Thought hard about the route.');

    await product.setThinkingEffort('low', { asks: { says: LOSES_CACHE, choose: 'cancel' } });
    await product.send('Check the route.');
    await product.waitIdle();
    await product.expectReply('Thought hard again.');

    await product.setThinkingEffort('low', { asks: { says: LOSES_CACHE, choose: 'continue' } });
    model.expectCacheBreak('the user changed the thinking effort, which is part of the model settings', { at: 'header' });
    await product.send('Name the first stop.');
    await product.waitIdle();
    await product.expectReply('Thought a little.');

    expect(model.requests('main').map((request) => effortOf(request.body)), '两次取消都保持 high，确认后才用 low').toEqual([
      expect.objectContaining({ effort: 'high' }),
      expect.objectContaining({ effort: 'high' }),
      expect.objectContaining({ effort: 'low' }),
    ]);
  },
);
