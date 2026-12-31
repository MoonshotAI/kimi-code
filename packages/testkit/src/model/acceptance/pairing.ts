import type { ChatDialect } from '#/model/acceptance/shared';
import type { ProtocolName, ViewMessage } from '#/model/types';

export interface PairingFault {
  /** `late-result` answers a call of an earlier step again. */
  readonly kind: 'missing-result' | 'unknown-call' | 'repeated-result' | 'late-result';
  readonly ids: readonly string[];
}

const KIMI_RESULT_REFUSALS = {
  'unknown-call': 'tool_call_id  is not found',
  'repeated-result': 'Invalid request: tokenization failed',
  'late-result': "messages with role 'tool' must be a response to a preceeding message with 'tool_calls'",
} as const;

export function refusesPairing(protocol: ProtocolName, messages: readonly ViewMessage[]): boolean {
  if (protocol !== 'google') return true;
  const calls = messages.reduce((total, message) => total + message.calls.length, 0);
  return calls !== messages.filter((message) => message.role === 'tool').length;
}

export function pairingMessage(protocol: ProtocolName, dialect: ChatDialect, { kind, ids }: PairingFault): string {
  const names = ids.join(', ');
  const missing = kind === 'missing-result';
  switch (protocol) {
    case 'anthropic':
      return missing
        ? `messages: \`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${names}. Each \`tool_use\` block must have a corresponding \`tool_result\` block in the next message.`
        : `messages: unexpected \`tool_use_id\` found in \`tool_result\` blocks: ${names}. Each \`tool_result\` block must have a corresponding \`tool_use\` block in the previous message.`;
    case 'google':
      return 'Please ensure that the number of function response parts is equal to the number of function call parts of the function call turn.';
    case 'openai-responses':
      return missing ? `No tool output found for function call ${names}.` : `No tool call found for function call output with call_id ${names}.`;
    case 'openai':
      if (dialect === 'kimi' && kind !== 'missing-result') return KIMI_RESULT_REFUSALS[kind];
      if (missing) return `${dialect === 'kimi' ? 'an' : 'An'} assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'. The following tool_call_ids did not have response messages: ${names}`;
      return "Invalid parameter: messages with role 'tool' must be a response to a preceding message with 'tool_calls'.";
  }
}
