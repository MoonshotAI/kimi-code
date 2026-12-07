import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { mediaPlaceholderText, type ContentPart } from '@moonshot-ai/core/llm/message';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';

import type { ILogService } from '#/_base/log/log';
import type { IConfigService } from '#/app/config/config';
import {
  LLM_REQUEST_BYTE_BUDGET_ENV,
  LLM_REQUESTER_SECTION,
} from '#/agent/llmRequester/configSection';
import { createRequestBudgetResolver } from '#/agent/loop/requestBudget';
import { IAgentProfileService } from '#/index';

import { createTestAgent, type TestAgentContext } from '../../harness';

const OLDEST_URL = `data:image/png;base64,${'a'.repeat(20_000)}`;
const MIDDLE_URL = `data:image/png;base64,${'b'.repeat(20_000)}`;
const NEWEST_URL = `data:image/png;base64,${'c'.repeat(20_000)}`;

const BUDGET_PLACEHOLDER = mediaPlaceholderText('image', 'budget');

type HistoryMessage = TestAgentContext['llmCalls'][number]['history'][number];

function imagePart(url: string, id: string) {
  return { type: 'image_url' as const, imageUrl: { url, id } };
}

function imageUrls(message: HistoryMessage): string[] {
  return message.content.flatMap((part) => (part.type === 'image_url' ? [part.imageUrl.url] : []));
}

function textParts(message: HistoryMessage): string[] {
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

function mediaUrlsOf(parts: readonly ContentPart[]): (string | null)[] {
  return parts.map((part) => (part.type === 'image_url' ? part.imageUrl.url : null));
}

function userRequest(parts: readonly unknown[]): LlmRequest {
  return {
    model: { spec: { name: 'test-model' } },
    content: { messages: [{ role: 'user', content: parts }] },
  } as unknown as LlmRequest;
}

function resolveControl(appliedRecoveries: readonly { strategy: string; action: string }[] = []) {
  return {
    signal: new AbortController().signal,
    appliedRecoveries,
    report: () => {},
  };
}

function configStub(section: Record<string, unknown> | undefined): IConfigService {
  return {
    get: (domain: string) => (domain === LLM_REQUESTER_SECTION ? section : undefined),
  } as unknown as IConfigService;
}

function budgetConfig(budget: number): IConfigService {
  return configStub({ requestByteBudget: budget });
}

function defaultBudgetConfig(): IConfigService {
  return configStub(undefined);
}

function loggerStub(warnings: string[]): ILogService {
  return {
    warn: (message: string) => {
      warnings.push(message);
    },
  } as unknown as ILogService;
}

function resolverFor(config: IConfigService, warnings: string[] = []) {
  return createRequestBudgetResolver({ config, logger: loggerStub(warnings) });
}

describe('request byte budget resolver', () => {
  it('leaves a request under the budget untouched', async () => {
    const request = userRequest([{ type: 'text', text: 'hello' }, imagePart(OLDEST_URL, 'oldest')]);
    const warnings: string[] = [];

    const resolved = await resolverFor(defaultBudgetConfig(), warnings).resolve(
      request,
      resolveControl(),
    );

    expect(resolved).toBe(request);
    expect(warnings).toEqual([]);
  });

  it('degrades the oldest media when the degraded request fits', async () => {
    const request = userRequest([
      imagePart(OLDEST_URL, 'oldest'),
      imagePart(MIDDLE_URL, 'middle'),
      imagePart(NEWEST_URL, 'newest'),
    ]);
    const warnings: string[] = [];

    const resolved = await resolverFor(budgetConfig(50_000), warnings).resolve(
      request,
      resolveControl(),
    );

    expect(resolved).not.toBe(request);
    const parts = resolved.content.messages[0]!.content;
    expect(mediaUrlsOf(parts)).toEqual([OLDEST_URL, MIDDLE_URL, NEWEST_URL]);
    expect(parts[0]).toMatchObject({ type: 'image_url', omitted: 'budget' });
    expect(parts[1]).not.toMatchObject({ omitted: 'budget' });
    expect(parts[2]).not.toMatchObject({ omitted: 'budget' });
    expect(warnings).toEqual([
      'estimated request size exceeds the budget; evicting older media before send',
    ]);
  });

  it('strips every media part when degrading is not enough', async () => {
    const request = userRequest([
      imagePart(OLDEST_URL, 'oldest'),
      imagePart(MIDDLE_URL, 'middle'),
      imagePart(NEWEST_URL, 'newest'),
    ]);
    const warnings: string[] = [];

    const resolved = await resolverFor(budgetConfig(5_000), warnings).resolve(
      request,
      resolveControl(),
    );

    const parts = resolved.content.messages[0]!.content;
    expect(parts).toHaveLength(3);
    for (const part of parts) expect(part).toMatchObject({ type: 'image_url', omitted: 'budget' });
    expect(warnings).toEqual([
      'estimated request size exceeds the budget; evicting older media before send',
    ]);
  });

  it('leaves a media-free request alone and says so', async () => {
    const request = userRequest([{ type: 'text', text: 'x'.repeat(10_000) }]);
    const warnings: string[] = [];

    const resolved = await resolverFor(budgetConfig(1), warnings).resolve(request, resolveControl());

    expect(resolved).toBe(request);
    expect(warnings).toEqual([
      'estimated request size exceeds the budget; no media left to evict',
    ]);
  });

  it('skips a request that already carries a media recovery', async () => {
    const request = userRequest([
      imagePart(OLDEST_URL, 'oldest'),
      imagePart(MIDDLE_URL, 'middle'),
      imagePart(NEWEST_URL, 'newest'),
    ]);
    const warnings: string[] = [];

    const resolved = await resolverFor(budgetConfig(1), warnings).resolve(
      request,
      resolveControl([{ strategy: 'media-degrade', action: 'degraded' }]),
    );

    expect(resolved).toBe(request);
    expect(warnings).toEqual([]);
  });
});

describe('loop request byte budget', () => {
  let ctx: TestAgentContext;

  beforeEach(async () => {
    ctx = createTestAgent();
    await ctx.restorePersisted();
    ctx.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        max_context_tokens: 1_000_000,
      },
    });
    ctx.get(IAgentProfileService).update({ activeToolNames: [] });
  });

  afterEach(async () => {
    delete process.env[LLM_REQUEST_BYTE_BUDGET_ENV];
    await ctx.dispose();
  });

  it('evicts the oldest media before the first provider call', async () => {
    process.env[LLM_REQUEST_BYTE_BUDGET_ENV] = '50000';
    ctx.mockNextProviderResponse({ parts: [{ type: 'text', text: 'done' }] });

    await ctx.rpc.prompt({
      input: [
        imagePart(OLDEST_URL, 'oldest'),
        imagePart(MIDDLE_URL, 'middle'),
        imagePart(NEWEST_URL, 'newest'),
      ],
    });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(1);
    const first = ctx.llmCalls[0]!.history[0]!;
    expect(imageUrls(first)).toEqual([MIDDLE_URL, NEWEST_URL]);
    expect(textParts(first)).toContain(BUDGET_PLACEHOLDER);
  });

  it('strips every media part when the degraded request still exceeds the budget', async () => {
    process.env[LLM_REQUEST_BYTE_BUDGET_ENV] = '5000';
    ctx.mockNextProviderResponse({ parts: [{ type: 'text', text: 'done' }] });

    await ctx.rpc.prompt({
      input: [
        imagePart(OLDEST_URL, 'oldest'),
        imagePart(MIDDLE_URL, 'middle'),
        imagePart(NEWEST_URL, 'newest'),
      ],
    });
    await ctx.untilTurnEnd();

    expect(ctx.llmCalls).toHaveLength(1);
    const first = ctx.llmCalls[0]!.history[0]!;
    expect(imageUrls(first)).toEqual([]);
    expect(textParts(first).filter((text) => text === BUDGET_PLACEHOLDER)).toHaveLength(3);
  });
});
