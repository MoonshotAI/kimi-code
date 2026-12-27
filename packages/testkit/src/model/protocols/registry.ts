import { TestkitError } from '#/errors';
import { anthropicCodec } from '#/model/protocols/anthropic';
import type { ProtocolCodec } from '#/model/protocols/codec';
import { googleCodec } from '#/model/protocols/google';
import { openaiCodec } from '#/model/protocols/openai';
import { openaiResponsesCodec } from '#/model/protocols/openai-responses';
import type { ProtocolName } from '#/model/types';

const CODECS: readonly ProtocolCodec[] = [openaiCodec, openaiResponsesCodec, anthropicCodec, googleCodec];

export function codecForPath(path: string): ProtocolCodec | undefined {
  return CODECS.find((codec) => codec.matches(path));
}

export function codecNamed(name: ProtocolName): ProtocolCodec {
  const codec = CODECS.find((candidate) => candidate.name === name);
  if (codec === undefined) throw new TestkitError(`The fake model speaks no protocol named ${JSON.stringify(name)}`);
  return codec;
}
