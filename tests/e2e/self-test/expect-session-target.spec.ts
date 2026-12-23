import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('expectSessionTarget', {
  positive: {
    'matches the session and the reply behind a rating': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('The first landing.'));
        await product.send('Locate the landing.');
        await product.waitIdle();
        await product.signIn();
        await product.rateReply('The first landing.', 'up');
        const body = kimi.feedback()[0]!.body;
        const info = body['info'] as Record<string, unknown>;
        await product.expectSessionTarget('The first landing.', String(body['session_id']), String(info['reply_id']));
      },
    },
  },
  negative: {
    'rejects a different session and a valid reply ID belonging to the other prompt': {
      kimiAccount: true,
      run: async ({ product, model, kimi }) => {
        model.script(say('The pier.'), say('The quay.'));
        await product.send('First place?');
        await product.waitIdle();
        await product.send('Second place?');
        await product.waitIdle();
        await product.signIn();
        await product.rateReply('The quay.', 'up');
        const body = kimi.feedback()[0]!.body;
        const info = body['info'] as Record<string, unknown>;
        const session = String(body['session_id']);
        const reply = String(info['reply_id']);
        await expect(product.expectSessionTarget('The quay.', 'session_wrong', reply)).rejects.toThrow('expected session');
        await expect(product.expectSessionTarget('The pier.', session, reply)).rejects.toThrow('expected reply');
        await product.expectSessionTarget('The quay.', session, reply);
      },
    },
  },
});
