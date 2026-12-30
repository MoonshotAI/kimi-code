import { KIMI_MODELS, type KimiModelId } from '#/model/kimi-models';
import type { ReplyPart, ReplyStep } from '#/model/types';

/**
 * How the Kimi service streams the answers of a model, as recorded on 2026-12-30 with the request of the product.
 * `latin` and `ideographs` are the usual number of letters or Chinese characters in one piece of the stream.
 * `packed` models put several pieces of a tool call into one chunk and mark the end of the thinking with an empty piece.
 */
export interface KimiAnswerStyle {
  readonly latin: number;
  readonly ideographs: number;
  readonly packed: boolean;
}

const FINE: KimiAnswerStyle = { latin: 20, ideographs: 2, packed: true };
const COARSE: KimiAnswerStyle = { latin: 100, ideographs: 18, packed: false };

const RECORDED: Partial<Record<KimiModelId, KimiAnswerStyle>> = { 'k3.1-pro': FINE, 'k3.2-flash': COARSE };

export function kimiAnswerStyle(model: string | undefined): KimiAnswerStyle | undefined {
  const known = KIMI_MODELS.find(({ id }) => id === model);
  return known === undefined ? undefined : (RECORDED[known.id] ?? FINE);
}

/** Kimi models think before every answer and nothing turns that off, so a scripted reply without thinking gets some. */
export function thinkingFirst(step: ReplyStep, request: number): ReplyStep {
  if (step.parts.length === 0 || step.parts.some((part) => part.type === 'think')) return step;
  const thinking: ReplyPart = {
    type: 'think',
    text: `The user is waiting for step ${request + 1}. Let me look at what I already know, check what is still missing, and then take the shortest way there.`,
    unscripted: true,
  };
  return { ...step, parts: [thinking, ...step.parts] };
}

const IDEOGRAPH = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

export function kimiPieces(text: string, style: KimiAnswerStyle): string[] {
  const pieces: string[] = [];
  let piece = '';
  let filled = 0;
  for (const character of text) {
    piece += character;
    filled += 1 / (IDEOGRAPH.test(character) ? style.ideographs : style.latin);
    if (filled < 0.999) continue;
    pieces.push(piece);
    piece = '';
    filled = 0;
  }
  if (piece !== '') pieces.push(piece);
  return pieces;
}

/** Arguments arrive in pieces that end inside a value, and the last piece only closes the object. */
export function kimiArgumentPieces(text: string, style: KimiAnswerStyle): string[] {
  const closing = /["\]}\s]*$/.exec(text)?.[0] ?? '';
  const body = text.slice(0, text.length - closing.length);
  const pieces = kimiPieces(body, style);
  return closing === '' ? pieces : [...pieces, closing];
}

/** What the service answers with an error status. The bodies of 401 and 404 were recorded; the others are the ones https://platform.kimi.ai/docs/api/errors lists. */
export const KIMI_ERRORS: Readonly<Record<number, { readonly type: string; readonly message?: string }>> = {
  400: { type: 'invalid_request_error' },
  401: { type: 'invalid_authentication_error', message: 'The API Key appears to be invalid or may have expired. Please verify your credentials and try again.' },
  403: { type: 'permission_denied_error', message: 'The API you are accessing is not open' },
  404: { type: 'resource_not_found_error', message: 'The requested resource was not found' },
  429: { type: 'rate_limit_reached_error', message: 'Organization-level RPM limit reached' },
  500: { type: 'server_error' },
  503: { type: 'server_unavailable' },
};
