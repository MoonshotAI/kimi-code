import { errorStatusCode } from '#/llm/protocol/errors';
import type { DecodeSink, Decoder, Protocol } from '#/llm/protocol/protocol';
import {
  llmStatusErrorMessage,
  type LlmErrorMessage,
  type LlmRemoteErrorMessage,
  type LlmStatusErrorKind,
} from '#/llm/response';

export interface ErrorRuleWhen {
  readonly kinds?: readonly LlmStatusErrorKind[];
  readonly statusCode?: readonly number[];
  readonly codes?: readonly string[];
  readonly message?: readonly RegExp[];
}

export interface ErrorRule {
  readonly when: ErrorRuleWhen;
  readonly to: {
    readonly kind: LlmStatusErrorKind;
    readonly retryable: boolean;
  };
}

interface ErrorFacts {
  readonly kind: LlmStatusErrorKind;
  readonly statusCode: number | undefined;
  readonly codes: readonly string[];
  readonly lowerMessage: string;
}

type ErrorDecodingBase = {
  readonly decodeError: Protocol['decodeError'];
  readonly decoder: (module: never, sink: DecodeSink) => Decoder;
};

function matchesErrorRuleWhen(when: ErrorRuleWhen, facts: ErrorFacts): boolean {
  if (when.kinds !== undefined && !when.kinds.includes(facts.kind)) return false;
  if (
    when.statusCode !== undefined &&
    (facts.statusCode === undefined || !when.statusCode.includes(facts.statusCode))
  ) {
    return false;
  }
  if (when.codes !== undefined && !when.codes.some((code) => facts.codes.includes(code))) return false;
  if (when.message !== undefined && !when.message.some((pattern) => pattern.test(facts.lowerMessage))) {
    return false;
  }
  return true;
}

function applyErrorRule(
  status: LlmErrorMessage<LlmStatusErrorKind>,
  to: ErrorRule['to'],
): LlmRemoteErrorMessage {
  return { ...status, kind: to.kind, retryable: to.retryable };
}

export function errorRulesPatch(
  rules: readonly ErrorRule[],
  extractCodes: (rawError: unknown) => readonly string[] = () => [],
) {
  const refine = (decoded: LlmRemoteErrorMessage, rawError?: unknown): LlmRemoteErrorMessage => {
    const status = llmStatusErrorMessage(decoded);
    if (status === null) return decoded;
    const facts: ErrorFacts = {
      kind: status.kind,
      statusCode: status.statusCode ?? errorStatusCode(rawError),
      codes: [...extractCodes(rawError), ...(status.code === undefined ? [] : [status.code])],
      lowerMessage: decoded.message.toLowerCase(),
    };
    const rule = rules.find((item) => matchesErrorRuleWhen(item.when, facts));
    return rule === undefined ? decoded : applyErrorRule(status, rule.to);
  };

  return <TBase extends ErrorDecodingBase>(base: TBase) => ({
    decodeError: (error: unknown, source?: 'stream'): LlmRemoteErrorMessage =>
      refine(base.decodeError(error, source), error),
    decoder: (module: Parameters<TBase['decoder']>[0], sink: DecodeSink) =>
      base.decoder(module, {
        ...sink,
        onError: (error) => sink.onError(refine(error)),
      }),
  });
}
