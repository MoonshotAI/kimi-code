import { describe, expect, it } from 'vitest';

import {
  isImageFormatStatusError,
  isRequestStructureStatusError,
  isThinkingSignatureError,
  isThinkingSignatureStatusError,
  isToolExchangeAdjacencyStatusError,
  toLlmStatusErrorMessage,
} from '#/llm/protocol/rules/status';
import type { LlmRemoteErrorMessage } from '#/llm/response';

function classifyStatus(statusCode: number, message: string, requestId?: string): LlmRemoteErrorMessage {
  return toLlmStatusErrorMessage({ statusCode, message, requestId, retryable: false });
}

describe('isImageFormatStatusError', () => {
  it('matches documented provider image format/data rejections', () => {
    expect(
      isImageFormatStatusError(400, 'The image data you provided does not represent a valid image'),
    ).toBe(true);
    expect(
      isImageFormatStatusError(
        400,
        "messages.0.content.1.image.source.base64.media_type: Input should be 'image/jpeg'",
      ),
    ).toBe(true);
    expect(isImageFormatStatusError(400, 'Could not process image')).toBe(true);
    expect(
      isImageFormatStatusError(400, 'Invalid request: unsupported image url: /tmp/photo.avif'),
    ).toBe(true);
    expect(isImageFormatStatusError(400, 'unsupported image format')).toBe(true);
    expect(isImageFormatStatusError(400, 'Unable to process input image')).toBe(true);
    expect(
      isImageFormatStatusError(400, 'The mime_type must accurately match the actual image format'),
    ).toBe(true);
  });

  it('does not match a non-image 400, an unrelated status, or context-overflow/413 messages', () => {
    expect(isImageFormatStatusError(400, 'max_tokens must be positive')).toBe(false);
    expect(isImageFormatStatusError(422, 'image is bad')).toBe(false);
    expect(isImageFormatStatusError(401, 'invalid api key')).toBe(false);
    expect(isImageFormatStatusError(400, 'context length exceeded for image model')).toBe(false);
    expect(isImageFormatStatusError(413, 'image request too large')).toBe(false);
  });

  it('does not match image count/size/support errors that stripping media cannot fix', () => {
    expect(isImageFormatStatusError(400, 'too many images in request')).toBe(false);
    expect(isImageFormatStatusError(400, 'image dimension 5000 exceeds maximum 2048')).toBe(false);
    expect(isImageFormatStatusError(400, 'image input is disabled for this model')).toBe(false);
    expect(isImageFormatStatusError(400, 'image_url is not allowed')).toBe(false);
    expect(
      isImageFormatStatusError(
        400,
        'messages.44.content.1.image.source.base64: image exceeds 5 MB maximum: 11641928 bytes > 5242880 bytes',
      ),
    ).toBe(false);
    expect(isImageFormatStatusError(400, 'Image Input Not Supported')).toBe(false);
    expect(isImageFormatStatusError(400, "`inlineData` isn't supported by this model.")).toBe(false);
    expect(
      isImageFormatStatusError(
        400,
        "messages.0.content.1.video.source.base64.media_type: Input should be 'video/mp4'",
      ),
    ).toBe(false);
    expect(isImageFormatStatusError(400, 'unsupported media type for audio input')).toBe(false);
    expect(isImageFormatStatusError(400, 'invalid media type')).toBe(false);
  });
});

describe('isToolExchangeAdjacencyStatusError', () => {
  const ANTHROPIC_MISSING_RESULT =
    'messages.142: `tool_use` ids were found without `tool_result` blocks immediately after: ' +
    'toolu_01MWFhDRqdbB4nzCJNuWYiun. Each `tool_use` block must have a corresponding ' +
    '`tool_result` block in the next message.';

  it('matches the missing-tool_result 400', () => {
    expect(isToolExchangeAdjacencyStatusError(400, ANTHROPIC_MISSING_RESULT)).toBe(true);
  });

  it('matches the reverse unexpected-tool_result 400', () => {
    expect(
      isToolExchangeAdjacencyStatusError(
        400,
        'messages.5: `tool_result` block(s) provided when previous message does not ' +
          'contain any `tool_use` blocks',
      ),
    ).toBe(true);
    expect(isToolExchangeAdjacencyStatusError(400, 'unexpected `tool_result` block')).toBe(true);
  });

  it('also matches a 422 with the same shape', () => {
    expect(isToolExchangeAdjacencyStatusError(422, ANTHROPIC_MISSING_RESULT)).toBe(true);
  });

  const MOONSHOT_TOOL_CALL_ID_NOT_FOUND = '400 tool_call_id  is not found';

  it('matches the OpenAI/Moonshot tool_call_id-not-found 400', () => {
    expect(isToolExchangeAdjacencyStatusError(400, MOONSHOT_TOOL_CALL_ID_NOT_FOUND)).toBe(true);
    expect(isToolExchangeAdjacencyStatusError(400, "tool_call_id 'call_abc123' is not found")).toBe(
      true,
    );
  });

  it('also matches a 422 tool_call_id-not-found', () => {
    expect(isToolExchangeAdjacencyStatusError(422, MOONSHOT_TOOL_CALL_ID_NOT_FOUND)).toBe(true);
  });

  it('matches the OpenAI/DeepSeek role-tool-without-tool_calls 400', () => {
    expect(
      isToolExchangeAdjacencyStatusError(
        400,
        "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'",
      ),
    ).toBe(true);
    expect(
      isToolExchangeAdjacencyStatusError(
        400,
        'Role `tool` must be a response to a preceding message with `tool_calls`',
      ),
    ).toBe(true);
  });

  it('matches the assistant-tool_calls-without-response 400', () => {
    expect(
      isToolExchangeAdjacencyStatusError(
        400,
        "An assistant message with 'tool_calls' must be followed by tool messages responding to each " +
          "'tool_call_id'. The following tool_call_ids did not have response messages: call_hSmZB4G8",
      ),
    ).toBe(true);
    expect(
      isToolExchangeAdjacencyStatusError(
        400,
        'An assistant message with "tool_calls" must be followed by tool messages responding to each ' +
          '"tool_call_id". The following tool_call_ids did not have response messages: message[322].role',
      ),
    ).toBe(true);
    expect(
      isToolExchangeAdjacencyStatusError(400, '(insufficient tool messages following tool_calls message)'),
    ).toBe(true);
  });

  it('does not match a context-overflow 400 or unrelated errors', () => {
    expect(isToolExchangeAdjacencyStatusError(400, 'context length exceeded')).toBe(false);
    expect(isToolExchangeAdjacencyStatusError(400, 'Bad request')).toBe(false);
    expect(isToolExchangeAdjacencyStatusError(400, 'resource not found')).toBe(false);
    expect(isToolExchangeAdjacencyStatusError(400, '400 Not supported model example-model')).toBe(false);
    expect(isToolExchangeAdjacencyStatusError(500, ANTHROPIC_MISSING_RESULT)).toBe(false);
  });
});

describe('isRequestStructureStatusError', () => {
  it('matches the whole tool_use/tool_result adjacency family', () => {
    expect(
      isRequestStructureStatusError(400, '`tool_use` ids were found without `tool_result` blocks'),
    ).toBe(true);
  });

  it('matches the OpenAI/Moonshot tool_call_id-not-found 400', () => {
    expect(isRequestStructureStatusError(400, '400 tool_call_id  is not found')).toBe(true);
  });

  it('matches the OpenAI-compatible role-tool / assistant-tool_calls pairing 400s', () => {
    expect(
      isRequestStructureStatusError(
        400,
        "Messages with role 'tool' must be a response to a preceding message with 'tool_calls'",
      ),
    ).toBe(true);
    expect(
      isRequestStructureStatusError(
        400,
        "An assistant message with 'tool_calls' must be followed by tool messages responding to each " +
          "'tool_call_id'. The following tool_call_ids did not have response messages: call_hSmZB4G8",
      ),
    ).toBe(true);
  });

  it('matches the Anthropic duplicate tool_use id rejection', () => {
    expect(isRequestStructureStatusError(400, 'messages: `tool_use` ids must be unique')).toBe(true);
  });

  it('matches empty / whitespace-only text content rejections', () => {
    expect(isRequestStructureStatusError(400, 'messages: text content blocks must be non-empty')).toBe(
      true,
    );
    expect(
      isRequestStructureStatusError(400, 'text content blocks must contain non-whitespace text'),
    ).toBe(true);
  });

  it('matches first-message-must-be-user and role-alternation rejections', () => {
    expect(isRequestStructureStatusError(400, 'messages: first message must use the "user" role')).toBe(
      true,
    );
    expect(
      isRequestStructureStatusError(
        400,
        'messages: roles must alternate between "user" and "assistant", but found multiple "user" roles in a row',
      ),
    ).toBe(true);
  });

  it('matches the Moonshot/Kimi vacuous-message rejection', () => {
    expect(
      isRequestStructureStatusError(
        400,
        "400 the message at position 105 with role 'assistant' must not be empty",
      ),
    ).toBe(true);
  });

  it('does not match context overflow or auth errors', () => {
    expect(isRequestStructureStatusError(400, 'context length exceeded')).toBe(false);
    expect(isRequestStructureStatusError(401, 'unauthorized')).toBe(false);
    expect(isRequestStructureStatusError(400, 'Bad request')).toBe(false);
  });
});

describe('toLlmStatusErrorMessage', () => {
  it('classifies HTTP 429 as rate_limit', () => {
    const error = classifyStatus(429, 'Too many requests', 'req-rate');
    expect(error).toMatchObject({ kind: 'rate_limit', statusCode: 429, requestId: 'req-rate' });
  });

  it('carries the provider-requested retry delay', () => {
    const error = toLlmStatusErrorMessage({
      statusCode: 429,
      message: 'Too many requests',
      requestId: 'req-rate',
      retryAfterMs: 7_000,
      retryable: true,
    });
    expect(error).toMatchObject({ kind: 'rate_limit', retryAfterMs: 7_000 });
  });

  it.each([
    'Too many requests',
    'request reached user+model max RPM: 50',
    'Your account org-0123456789abcdef <ak-test> is suspended due to insufficient balance, please recharge your account or check your plan and billing details',
  ])('keeps the vendor-neutral 429 a rate limit, not quota exhaustion, for "%s"', (message) => {
    expect(classifyStatus(429, message).kind).toBe('rate_limit');
  });

  it('does not apply message recovery patterns without a real HTTP status', () => {
    expect(
      toLlmStatusErrorMessage({ message: 'tool_use followed by tool_result', retryable: false }).kind,
    ).toBe('status');
    expect(toLlmStatusErrorMessage({ message: 'unsupported image format', retryable: false }).kind).toBe(
      'status',
    );
  });

  it.each([
    [400, 'Context length exceeded'],
    [400, 'Exceeded max tokens'],
    [413, 'Context length exceeded'],
    [422, 'Maximum context window exceeded'],
    [400, 'context_length_exceeded'],
    [422, 'Too many tokens in prompt'],
    [400, 'prompt is too long: 210000 tokens exceeds the maximum'],
    [400, 'input token count 131072 exceeds the maximum number of tokens allowed'],
    [400, 'Invalid request: Your request exceeded model token limit: 262144 (requested: 274613)'],
  ])('classifies %i "%s" as context_overflow', (statusCode, message) => {
    const error = classifyStatus(statusCode, message, 'req-context');
    expect(error).toMatchObject({ kind: 'context_overflow', statusCode, requestId: 'req-context' });
  });

  it.each([
    [401, 'Context length exceeded'],
    [500, 'Context length exceeded'],
    [400, 'Bad request'],
    [422, 'Invalid tool schema'],
    [400, 'max_tokens must be less than or equal to 4096'],
    [422, 'max_output_tokens must not exceed 8192'],
    [400, 'max tokens must not exceed the configured output limit'],
  ])('does not classify %i "%s" as context_overflow', (statusCode, message) => {
    const error = classifyStatus(statusCode, message);
    expect(error).toMatchObject({ statusCode });
    expect(error.kind).not.toBe('context_overflow');
  });

  it('classifies 529 as overloaded regardless of message', () => {
    const error = classifyStatus(529, 'Overloaded', 'req-overload');
    expect(error).toMatchObject({ kind: 'overloaded', statusCode: 529, requestId: 'req-overload' });
    expect(classifyStatus(529, '<html>529</html>').kind).toBe('overloaded');
  });

  it.each([
    [503, 'The server is currently overloaded with other requests'],
    [500, 'overloaded_error: Overloaded'],
    [503, 'The model is overloaded. Please try again later.'],
  ])('classifies %i "%s" as overloaded', (statusCode, message) => {
    const error = classifyStatus(statusCode, message);
    expect(error).toMatchObject({ kind: 'overloaded', statusCode });
  });

  it.each([
    [503, 'Service Unavailable'],
    [502, 'Bad Gateway'],
    [500, 'Internal Server Error'],
    [503, '<html><head><title>503 Service Unavailable</title></head></html>'],
  ])('does not classify bare %i "%s" as overloaded', (statusCode, message) => {
    const error = classifyStatus(statusCode, message);
    expect(error).toMatchObject({ statusCode });
    expect(error.kind).not.toBe('overloaded');
  });

  it.each([
    [413, 'Request exceeds the maximum size'],
    [413, '413 <html><head><title>413 Request Entity Too Large</title></head></html>'],
    [413, 'request_too_large: Request exceeds the maximum allowed number of bytes'],
    [413, 'Payload Too Large'],
    [413, 'Content Too Large'],
    [413, 'Request too large'],
    [413, 'Request body too large'],
    [413, 'http: request body too large'],
  ])('classifies %i "%s" as request_too_large', (statusCode, message) => {
    const error = classifyStatus(statusCode, message, 'req-large');
    expect(error).toMatchObject({ kind: 'request_too_large', statusCode, requestId: 'req-large' });
  });

  it('keeps a 413 with token-overflow wording as context_overflow', () => {
    const error = classifyStatus(413, 'prompt is too long: 210000 tokens > 200000 maximum');
    expect(error.kind).toBe('context_overflow');
  });

  it.each([
    [413, 'Request failed'],
    [400, 'Payload too large'],
    [422, 'Request entity too large'],
  ])('does not classify %i "%s" as request_too_large or context_overflow', (statusCode, message) => {
    const error = classifyStatus(statusCode, message);
    expect(error).toMatchObject({ statusCode });
    expect(error.kind).not.toBe('request_too_large');
    expect(error.kind).not.toBe('context_overflow');
  });
});

describe('isThinkingSignatureStatusError', () => {
  it.each([
    [
      400,
      'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.',
    ],
    [400, 'messages.2.content.0: Invalid `data` in `redacted_thinking` block'],
    [400, 'messages.1.content.0.thinking.signature: Field required'],
    [
      400,
      'messages.1.content.0: `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified.',
    ],
    [422, 'Invalid signature in thinking block'],
  ])('matches %i "%s"', (statusCode, message) => {
    expect(isThinkingSignatureStatusError(statusCode, message)).toBe(true);
    expect(isThinkingSignatureError(classifyStatus(statusCode, message))).toBe(true);
  });

  it.each([
    [400, 'thinking.type.disabled is not supported for this model'],
    [400, 'adaptive thinking is not supported on this model'],
    [500, 'Invalid `signature` in `thinking` block'],
    [401, 'Invalid signature in authorization header'],
  ])('does not match %i "%s"', (statusCode, message) => {
    expect(isThinkingSignatureStatusError(statusCode, message)).toBe(false);
    expect(isThinkingSignatureError(classifyStatus(statusCode, message))).toBe(false);
  });
});
