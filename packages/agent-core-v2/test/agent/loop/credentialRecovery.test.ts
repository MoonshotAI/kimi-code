import { describe, expect, it } from 'bun:test';

import { IAgentLoopService } from '#/agent/loop/loop';
import { APIStatusError } from '#/llm-adapter/contract/errors';
import { IModelOAuthTokens } from '#/llm-adapter/model/model-oauth';

import {
  appServices,
  requesterFromGenerateFn,
  testAgent,
  type LegacyGenerateResult,
  type TestAgentContext,
  type TestAgentOptions,
  type TestAgentServiceOverride,
} from '../../harness';

function textResult(text: string): LegacyGenerateResult {
  return {
    id: 'mock-credential-recovery',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
      toolCalls: [],
    },
    usage: {
      inputOther: 1,
      output: 1,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    },
    finishReason: 'completed',
    rawFinishReason: 'stop',
  };
}

function recoveringGenerate(authKeys: string[]): ReturnType<typeof requesterFromGenerateFn> {
  return requesterFromGenerateFn(
    (_provider, _system, _tools, _history, _callbacks, options) => {
      authKeys.push(options?.auth?.apiKey ?? '<missing>');
      if (authKeys.length === 1) throw new APIStatusError(401, 'Unauthorized', false);
      return Promise.resolve(textResult('recovered'));
    },
  );
}

function rejectingGenerate(authKeys: string[]): ReturnType<typeof requesterFromGenerateFn> {
  return requesterFromGenerateFn(
    (_provider, _system, _tools, _history, _callbacks, options) => {
      authKeys.push(options?.auth?.apiKey ?? '<missing>');
      throw new APIStatusError(401, 'Unauthorized', false);
    },
  );
}

function oauthTokenSource(
  tokenCalls: Array<boolean | undefined>,
): (options?: { readonly force?: boolean }) => Promise<string> {
  return (options) => {
    tokenCalls.push(options?.force);
    return Promise.resolve(options?.force === true ? 'forced-refresh-token' : 'fresh-token');
  };
}

function oauthTestAgentOptions(
  getAccessToken: (options?: { readonly force?: boolean }) => Promise<string>,
): {
  readonly initialConfig: TestAgentOptions['initialConfig'];
  readonly services: TestAgentServiceOverride;
} {
  return {
    initialConfig: {
      defaultModel: 'kimi-code',
      providers: {
        'managed:kimi-code': {
          type: 'google-genai',
          baseUrl: 'https://api.example/v1',
          oauth: { storage: 'file', key: 'oauth/kimi-code' },
        },
      },
      models: {
        'kimi-code': {
          provider: 'managed:kimi-code',
          model: 'kimi-for-coding',
          maxContextSize: 1_000_000,
        },
      },
    },
    services: appServices((reg) => {
      reg.defineInstance(IModelOAuthTokens, {
        _serviceBrand: undefined,
        hasCachedAccessToken: () => Promise.resolve(true),
        getAccessToken: (_provider, _oauthRef, options) =>
          getAccessToken(options?.force === true ? { force: true } : undefined),
      } satisfies IModelOAuthTokens);
    }),
  };
}

function turnEndedArgs(ctx: TestAgentContext): unknown {
  return ctx.allEvents.find((event) => event.type === '[rpc]' && event.event === 'turn.ended')
    ?.args;
}

describe('agent loop credential recovery', () => {
  it('refreshes a recoverable credential and retries a request-level 401 once', async () => {
    const tokenCalls: Array<boolean | undefined> = [];
    const authKeys: string[] = [];
    const oauth = oauthTestAgentOptions(oauthTokenSource(tokenCalls));
    const ctx = testAgent(oauth.services, {
      initialConfig: oauth.initialConfig,
      generate: recoveringGenerate(authKeys),
    });
    try {
      await ctx.restorePersisted();
      await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'kimi-code' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();

      expect(authKeys).toEqual(['fresh-token', 'forced-refresh-token']);
      expect(tokenCalls).toEqual([undefined, true]);
      expect(turnEndedArgs(ctx)).toMatchObject({ reason: 'completed' });
    } finally {
      await ctx.dispose();
    }
  });

  it('does not refresh again when the retried request is rejected with another 401', async () => {
    const tokenCalls: Array<boolean | undefined> = [];
    const authKeys: string[] = [];
    const oauth = oauthTestAgentOptions(oauthTokenSource(tokenCalls));
    const ctx = testAgent(oauth.services, {
      initialConfig: oauth.initialConfig,
      generate: rejectingGenerate(authKeys),
    });
    try {
      await ctx.restorePersisted();
      await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'kimi-code' });
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
      await ctx.untilTurnEnd();

      expect(authKeys).toEqual(['fresh-token', 'forced-refresh-token']);
      expect(tokenCalls).toEqual([undefined, true]);
      expect(turnEndedArgs(ctx)).toMatchObject({ reason: 'failed' });
    } finally {
      await ctx.dispose();
    }
  });
});
