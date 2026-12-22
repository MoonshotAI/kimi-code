import { cutShort, disconnect, reply, say, streamError, type ReplyStep } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const OVERLOADS: Readonly<Record<string, { readonly status: number; readonly type: string; readonly message: string }>> = {
  Kimi: { status: 429, type: 'engine_overloaded_error', message: 'The engine is currently overloaded, please try again later' },
  Anthropic: { status: 529, type: 'overloaded_error', message: 'Overloaded' },
  Google: { status: 503, type: 'UNAVAILABLE', message: 'The model is overloaded. Please try again later.' },
};

for (const { name, provider, answer } of [KIMI, ...PROTOCOLS]) {
  const breaks: readonly (readonly [string, (step: ReplyStep) => ReplyStep])[] = [
    ['the service reports that it is overloaded', (step) => streamError(step, OVERLOADS[name])],
    ['the connection drops', (step) => disconnect(step)],
    ['the stream ends without its closing event', (step) => cutShort(step)],
  ];
  scenario(
    `asks again when a reply breaks off midway, and keeps only the complete answer, on a model with the ${name} protocol`,
    { provider },
    async ({ product, model }) => {
      const prompt = 'When does the ferry leave?';
      const partial = 'Departure would be';
      model.script(...breaks.map(([, broken]) => broken(reply(say(partial)))), answer('ferry', 'It leaves at nine.'), answer('pier', 'From the north pier.'));

      await product.send(prompt);
      await product.waitIdle();
      await product.expectReply('It leaves at nine.');
      await product.expectAbsent(partial);
      await product.restart();
      await product.expectAbsent(partial);
      await product.send('From where?');
      await product.waitIdle();
      await product.expectReply('From the north pier.');

      const requests = model.requests('main');
      expect(requests, `依次遇到：${breaks.map(([what]) => what).join('; ')}，每次都再问一遍`).toHaveLength(breaks.length + 2);
      expect(requests.slice(0, breaks.length + 1).map((request) => request.userTextsSinceReply), '每次重试都带着同一个问题').toEqual(Array.from({ length: breaks.length + 1 }, () => [prompt]));
      expect(requests.at(-1)?.texts('assistant'), '历史里只留下完整的答复').toEqual(['It leaves at nine.']);
    },
  );
}
