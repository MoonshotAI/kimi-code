import type { Message, ThinkPart } from '#/llm/message';

import { convertToolResultToPlainText } from '../builtin/protocol/tool-result-text';
import type { Pattern } from './pattern';

export interface MergeUsersPolicy<T> {
  readonly isUser: (message: T) => boolean;
  readonly canMerge: (last: T, next: T) => boolean;
  readonly merge: (last: T, next: T) => T;
}

/**
 * Builds a pattern that merges runs of consecutive user messages starting at `index` while
 * `canMerge(acc, next)` holds (`merge` combines `acc` with `next`); returns `null` when nothing
 * merges, and otherwise `{ consumed, replacement: [acc] }` for one merged message.
 *
 * @example google-genai request tail: tool results followed by a reminder and a prompt
 * Input `items` (`index` 0 is a `model` functionCall content; `index` 1..3 are 3 consecutive
 * `role: 'user'` contents, since tool results lower to `role: 'user'` with `functionResponse`):
 *
 * [
 *   { role: 'model', parts: [{ functionCall: { name: 'Skill' } }, { functionCall: { name: 'Read' } }] },
 *   { role: 'user', parts: [{ functionResponse: { name: 'Skill' } }, { functionResponse: { name: 'Read' } }] },
 *   { role: 'user', parts: [{ text: '<system-reminder>Skill loaded</system-reminder>' }] },
 *   { role: 'user', parts: [{ text: 'Continue' }] },
 * ]
 *
 * Problem shape (`canMerge: () => true`, `merge` concatenating parts): `rewrite(items, 1)` merges
 * all 3 user contents into one replacement element (`consumed: 3, replacement: [merged]`):
 *
 * merged = { role: 'user', parts: [{ functionResponse: ... }, { functionResponse: ... },
 *                                  { text: '<system-reminder>Skill loaded</system-reminder>' },
 *                                  { text: 'Continue' }] }
 *
 * Vertex rejects that trailing user content (`functionResponse` followed by `text`) with HTTP 400
 * "Requests ending with a model turn are not supported.". The model never replies, so history
 * keeps ending with this content and retries merge more text into it (session stuck on 400).
 *
 * With `canMerge(a, b)` comparing whether `a.parts[0]` / `b.parts[0]` is a `functionResponse`:
 * - `rewrite(items, 1)` returns `null` (tool results cannot merge with following text), so
 *   `applyPatterns` keeps items[1] unchanged and advances to index 2;
 * - `rewrite(items, 2)` merges only the two text contents into `{ consumed: 2, replacement: [t] }`,
 *   where `t = { role: 'user', parts: [{ text: ...reminder }, { text: 'Continue' }] }`.
 *
 * `applyPatterns(items, [pattern])` therefore returns 3 contents (index 0 model, 1 tool-result
 * user, 2 text user):
 *
 * [
 *   { role: 'model', parts: [{ functionCall: { name: 'Skill' } }, { functionCall: { name: 'Read' } }] },
 *   { role: 'user', parts: [{ functionResponse: { name: 'Skill' } }, { functionResponse: { name: 'Read' } }] },
 *   { role: 'user', parts: [{ text: '<system-reminder>Skill loaded</system-reminder>' }, { text: 'Continue' }] },
 * ]
 */
export function mergeConsecutiveUsers<T>(policy: MergeUsersPolicy<T>): Pattern<T> {
  return {
    name: 'mergeConsecutiveUsers',
    rewrite(items, index) {
      const first = items[index];
      if (first === undefined || !policy.isUser(first)) return null;
      let acc: T = first;
      let end = index + 1;
      while (end < items.length) {
        const next = items[end] as T;
        if (!policy.isUser(next) || !policy.canMerge(acc, next)) break;
        acc = policy.merge(acc, next);
        end += 1;
      }
      if (end === index + 1) return null;
      return { consumed: end - index, replacement: [acc] };
    },
  };
}

export const toolResultToPlainText: Pattern<Message> = {
  name: 'toolResultToPlainText',
  rewrite(items, index) {
    const message = items[index];
    if (message === undefined || message.role !== 'tool') return null;
    return {
      consumed: 1,
      replacement: [
        {
          ...message,
          content: [
            { type: 'text', text: convertToolResultToPlainText(message) },
            ...message.content.filter((part): part is ThinkPart => part.type === 'think'),
          ],
        },
      ],
    };
  },
};
