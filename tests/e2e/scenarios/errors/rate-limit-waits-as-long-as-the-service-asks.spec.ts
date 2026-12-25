import { httpError } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const LIMITS: Readonly<Record<string, { readonly type: string; readonly message: string }>> = {
  Kimi: { type: 'rate_limit_reached_error', message: 'Your account reached the organization max RPM: 20, please try again after 2 seconds' },
  Anthropic: { type: 'rate_limit_error', message: 'This request would exceed the rate limit for your organization of 50 requests per minute.' },
  Google: { type: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota, please check your plan and billing details. Please retry in 2s.' },
};

for (const { name, provider, answer } of [KIMI, ...PROTOCOLS]) {
  scenario(
    `waits as long as the service asks when it limits the request rate, then answers, on a model with the ${name} protocol`,
    { provider },
    async ({ product, model }) => {
      const prompt = 'Summarise the project status.';
      const { type, message } = LIMITS[name]!;
      model.script(httpError(429, { type, message, retryAfterSeconds: 2 }), answer('status', 'The project is on track.'));

      await product.send(prompt);
      await product.expectRetrying(2);
      await product.waitIdle();
      await product.expectReply('The project is on track.');

      const requests = model.requests('main');
      expect(requests.map((request) => request.state), '限流后自动再问一次').toEqual(['failed', 'finished']);
      expect(requests[1]!.receivedAt - requests[0]!.receivedAt, '等够服务要求的两秒再发').toBeGreaterThanOrEqual(1950);
      expect(requests[1]!.userTextsSinceReply, '重试带着同一个问题').toEqual([prompt]);
    },
  );
}
