import anthropicHeic from './anthropic-heic';
import { anthropicKfcErrorFixtures } from './anthropic-kfc-errors';
import anthropicTraceId from './anthropic-trace-id';
import { openAIKfcErrorFixtures } from './openai-kfc-errors';
import openAIQuotaError from './openai-quota-error';
import openAITraceId from './openai-trace-id';
import responsesKfcQuotaError from './responses-kfc-quota-error';
import responsesTraceId from './responses-trace-id';

export const kimiOpenAITransportFixtures = [openAITraceId, openAIQuotaError, ...openAIKfcErrorFixtures];
export const kimiResponsesTransportFixtures = [responsesTraceId, responsesKfcQuotaError];
export const kimiAnthropicTransportFixtures = [anthropicTraceId, ...anthropicKfcErrorFixtures, anthropicHeic];
