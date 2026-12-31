import { call, reply, say, saySigned, think, thinkRedacted, thinkSigned, type ReplyStep } from '@moonshot-ai/testkit/model';

import type { ScenarioProvider } from './scenario';

const IDENTITY_HEADERS = ['x-msh-platform', 'x-msh-version', 'x-msh-device-name', 'x-msh-device-model', 'x-msh-os-version', 'x-msh-device-id'];

export function deviceHeaderNames(request: { readonly headers: Readonly<Record<string, string>> }): string[] {
  return Object.keys(request.headers).filter((name) => IDENTITY_HEADERS.includes(name.toLowerCase()));
}

export interface ProtocolCase<P extends ScenarioProvider = ScenarioProvider> {
  readonly name: string;
  readonly provider: P;
  calls(step: string, ...calls: readonly ReplyStep[]): ReplyStep;
  answer(step: string, text: string): ReplyStep;
  carries(body: string, step: string): boolean;
}

function base64(text: string): string {
  return Buffer.from(text).toString('base64');
}

function signedCalls(step: string, calls: readonly ReplyStep[]): ReplyStep {
  const [first, ...rest] = reply(...calls).parts;
  if (first?.type !== 'call') throw new Error('A Gemini step needs at least one tool call.');
  const { name, args, ...options } = first.call;
  const signed = call(name, args, { ...options, extras: { thought_signature_b64: base64(step) } });
  return { ...reply(...calls), parts: [...signed.parts, ...rest] };
}

export const KIMI: ProtocolCase = {
  name: 'Kimi',
  provider: {},
  calls: (step, ...calls) => think(`Working on ${step}.`, reply(...calls)),
  answer: (step, text) => think(`Answering ${step}.`, say(text)),
  carries: (body, step) => body.includes(`"reasoning_content":"Working on ${step}."`),
};

export const RESPONSES: ProtocolCase<ScenarioProvider & { readonly modelName: string }> = {
  name: 'OpenAI Responses',
  provider: { type: 'openai_responses', modelName: 'gpt-5.2', capabilities: ['thinking', 'tool_use', 'image_in'] },
  calls: (step, ...calls) => thinkSigned(`Working on ${step}.`, base64(`signed ${step}`), reply(...calls)),
  answer: (step, text) => thinkSigned(`Answering ${step}.`, base64(`signed ${step}`), say(text)),
  carries: (body, step) => body.includes(`"encrypted_content":"${base64(`signed ${step}`)}"`),
};

export const PROTOCOLS: readonly ProtocolCase<ScenarioProvider & { readonly modelName: string }>[] = [
  {
    name: 'Anthropic',
    provider: { type: 'anthropic', modelName: 'claude-sonnet-5', capabilities: ['thinking', 'tool_use', 'image_in'] },
    calls: (step, ...calls) => thinkSigned(`Working on ${step}.`, base64(`signed ${step}`), thinkRedacted(base64(`sealed ${step}`), reply(...calls))),
    answer: (step, text) => thinkSigned(`Answering ${step}.`, base64(`signed ${step}`), thinkRedacted(base64(`sealed ${step}`), say(text))),
    carries: (body, step) => body.includes(`"signature":"${base64(`signed ${step}`)}"`) && body.includes(`"data":"${base64(`sealed ${step}`)}"`),
  },
  {
    name: 'Google',
    provider: { type: 'google-genai', modelName: 'gemini-3-flash-preview', capabilities: ['thinking', 'tool_use', 'image_in'] },
    calls: (step, ...calls) => signedCalls(step, calls),
    answer: (step, text) => saySigned(text, base64(step)),
    carries: (body, step) => body.includes(`"thoughtSignature":"${base64(step)}"`),
  },
];
