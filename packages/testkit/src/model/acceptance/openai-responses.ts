import { rejection, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const MAX_CALL_ID_LENGTH = 64;

export function openaiResponsesRejections(input: AcceptanceInput): Rejection[] {
  return asArray(asRecord(input.body)['input']).flatMap((raw, index) => {
    const item = asRecord(raw);
    if (item['type'] !== 'function_call_output') return [];
    const id = item['call_id'];
    if (typeof id === 'string' && id.length >= 1 && id.length <= MAX_CALL_ID_LENGTH) return [];
    return [rejection(`input[${index}] (function_call_output) has call_id ${JSON.stringify(id)}, which OpenAI rejects: it must be 1 to ${MAX_CALL_ID_LENGTH} characters`)];
  });
}
