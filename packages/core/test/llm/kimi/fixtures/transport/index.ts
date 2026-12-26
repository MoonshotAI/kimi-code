import anthropicHeic from './anthropic-heic';
import anthropicTraceId from './anthropic-trace-id';
import openAIQuotaError from './openai-quota-error';
import openAIStreamOptions from './openai-stream-options';
import openAITraceId from './openai-trace-id';
import responsesTraceId from './responses-trace-id';

export const kimiOpenAITransportFixtures = [openAITraceId, openAIQuotaError, openAIStreamOptions];
export const kimiResponsesTransportFixtures = [responsesTraceId];
export const kimiAnthropicTransportFixtures = [anthropicTraceId, anthropicHeic];
