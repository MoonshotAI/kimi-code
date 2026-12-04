import type { Message } from '#/llm/message';
import type { LlmPolicy } from '#/llm/policy/policy';
import type { LlmRequest } from '#/llm/request';
import { contentsOf, mergeFields, requesterContents, type LlmRequestPart } from '#/llm/requester';
import type { LoopProfile } from './contract/profile';
import {
  normalizeLlmOutcome,
  requestProfileOf,
  type FullLoopLlmRequester,
} from './request';

type Fields = Readonly<Record<string, unknown>>;

export function createRawLoopRequester(
  requester: () => FullLoopLlmRequester,
  messages: () => readonly Message[],
  profile: () => LoopProfile,
  policy: () => LlmPolicy,
): FullLoopLlmRequester {
  const accumulate = (part: LlmRequestPart): FullLoopLlmRequester => {
    const resolve = (): FullLoopLlmRequester => requester().with({
      content: { messages: messages() },
      profile: requestProfileOf(profile()),
      policy: policy(),
    }).with(part);
    return {
      [requesterContents]: part,
      with: ((next: LlmRequestPart | FullLoopLlmRequester) =>
        accumulate(mergeFields(part as Fields, contentsOf(next) as Fields) as LlmRequestPart)) as FullLoopLlmRequester['with'],
      request: (rest) => resolve().request(rest),
      generate: (rest, control) => {
        let activeRequest: LlmRequest | undefined;
        return resolve().with(rest).generate({}, {
          ...control,
          onAttempt: (attemptRequest, info) => {
            activeRequest = attemptRequest;
            control.onAttempt?.(attemptRequest, info);
          },
        }).then((outcome) => normalizeLlmOutcome(outcome, activeRequest));
      },
    };
  };
  return accumulate({});
}
