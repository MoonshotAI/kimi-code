import { isDeepStrictEqual } from 'node:util';

import { RICH_CONTINUE_PROMPT, RICH_FINAL_ANSWER } from '@moonshot-ai/testkit/fixtures';
import type { FakeModel } from '@moonshot-ai/testkit/model';
import { expect } from 'vitest';

import { contextOf, type ContextMessage } from './released-corpus';

export interface ContinuedContext {
  readonly writer: string;
  readonly firstSent: readonly ContextMessage[];
  readonly lastSent: readonly ContextMessage[];
  readonly model: FakeModel;
  readonly requestsBefore?: number;
  readonly lastAnswer?: string;
}

export function expectContinuedContext({ writer, firstSent, lastSent, model, requestsBefore = 0, lastAnswer = RICH_FINAL_ANSWER }: ContinuedContext): void {
  const requests = model.requests('main').slice(requestsBefore);
  const [request] = requests;
  expect(requests, `requests continuing ${writer}`).toHaveLength(1);
  const sent = contextOf(request!.view.messages);
  const history = sent.slice(0, lastSent.length);
  expect(history, `history as ${writer} first sent it, or as it last sent it`).toEqual(
    history.map((message, index) => (isDeepStrictEqual(message, lastSent[index]) ? lastSent[index] : firstSent[index])),
  );
  expect(sent[lastSent.length], `the last answer ${writer} recorded`).toEqual({ role: 'assistant', text: lastAnswer });
  expect(sent.slice(lastSent.length + 1).map((message) => message.role), 'messages after the recorded history').toEqual(sent.slice(lastSent.length + 1).map(() => 'user'));
  expect(request!.userTextsSinceReply).toEqual([RICH_CONTINUE_PROMPT]);
}
