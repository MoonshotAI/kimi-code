import { createAssistantMessage, type ToolCall } from '#/llm/message';
import type { LlmRequest } from '#/llm/request';
import type { LlmOutcome } from '#/llm/response';
import type { LlmRunControl } from '#/llm/policy/policy';
import { emptyUsage } from '#/llm/usage';
import {
  contentsOf,
  mergeFields,
  requesterContents,
  type LlmDimension,
  type LlmRequestPart,
  type LlmRequester,
} from '#/llm/requester';
import type { FullLoopLlmRequester } from '#/loop/request';

type Fields = Readonly<Record<string, unknown>>;
type Generate = (request: LlmRequest, control: LlmRunControl) => LlmOutcome | Promise<LlmOutcome>;

export function fullRequester(generate: Generate, filled: LlmRequestPart = {}): FullLoopLlmRequester {
  const complete = (rest: LlmRequestPart): LlmRequest =>
    mergeFields(filled as Fields, rest as Fields) as unknown as LlmRequest;
  return {
    [requesterContents]: filled,
    with: ((next: LlmRequestPart | LlmRequester<LlmDimension>) =>
      fullRequester(generate, mergeFields(filled as Fields, contentsOf(next) as Fields) as LlmRequestPart)) as FullLoopLlmRequester['with'],
    request: complete,
    generate: async (rest, control) => generate(complete(rest), control),
  };
}

export function done(
  text: string,
  extra: { finish?: Extract<LlmOutcome, { type: 'done' }>['finish']; toolCalls?: ToolCall[]; requestId?: string } = {},
): LlmOutcome {
  const usage = emptyUsage();
  return {
    type: 'done',
    message: createAssistantMessage(
      text.length === 0 ? [] : [{ type: 'text', text }],
      extra.toolCalls ?? [],
      { usage },
    ),
    usage,
    ...(extra.finish === undefined ? {} : { finish: extra.finish }),
    ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
  };
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
