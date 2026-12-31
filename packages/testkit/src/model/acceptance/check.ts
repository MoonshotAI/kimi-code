import { SentReplies } from '#/model/acceptance/sent';
import type { ChatDialect } from '#/model/acceptance/shared';
import { codecNamed } from '#/model/protocols/registry';
import type { ProtocolName } from '#/model/types';

export interface AcceptanceOptions {
  readonly dialect?: ChatDialect;
  readonly model?: string;
  readonly checkFileReferences?: boolean;
}

export function acceptanceProblems(protocol: ProtocolName, body: unknown, options: AcceptanceOptions = {}): string[] {
  return codecNamed(protocol)
    .rejections({ body, dialect: options.dialect ?? 'openai', model: options.model, sent: new SentReplies(), checkFileReferences: options.checkFileReferences })
    .map(({ problem }) => problem);
}
