import { describe, expect, it } from 'bun:test';

import { IAgentLoopService } from '#/agent/loop/loop';
import { SESSION_HEADER } from '#/provider-catalog/session-header';

import { createTestAgent } from '../../harness';

describe('loop request session header', () => {
  it('sends the session id on outbound requests', async () => {
    const ctx = createTestAgent();
    try {
      ctx.mockNextResponse({ type: 'text', text: 'answer' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await ctx.untilTurnEnd();

      const request = ctx.get(IAgentLoopService).requester.request({});
      expect(request.endpoint?.headers?.[SESSION_HEADER]).toBe('test-session');
    } finally {
      await ctx.dispose();
    }
  });

  it('keeps a configured session header', async () => {
    const previous = process.env['KIMI_CODE_CUSTOM_HEADERS'];
    process.env['KIMI_CODE_CUSTOM_HEADERS'] = `${SESSION_HEADER}: ses_configured`;
    const ctx = createTestAgent();
    try {
      ctx.mockNextResponse({ type: 'text', text: 'answer' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
      await ctx.untilTurnEnd();

      const request = ctx.get(IAgentLoopService).requester.request({});
      expect(request.endpoint?.headers?.[SESSION_HEADER]).toBe('ses_configured');
    } finally {
      await ctx.dispose();
      if (previous === undefined) delete process.env['KIMI_CODE_CUSTOM_HEADERS'];
      else process.env['KIMI_CODE_CUSTOM_HEADERS'] = previous;
    }
  });
});
