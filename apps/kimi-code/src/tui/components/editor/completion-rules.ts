import { extractAtPrefix } from './file-mention-provider';
import type { InputMode, TextPoint } from './prompt-input';

const DEFAULT_DEBOUNCE_MS = 20;

const CJK = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
const SEPARATOR = `(?:\\s|(?=\\p{Punctuation})${CJK.source}|[，．：；！？（）［］｛｝“”‘’…—])`;
const REFERENCE = new RegExp(
  `(?:^|${SEPARATOR})[([{<\`]*(?:@"[^"]*|[@#](?:(?!${SEPARATOR}).)*)$`,
  'u',
);
const COMMAND_CHARACTER = /[a-zA-Z0-9.:\-_]/;
const INLINE_COMMAND = /[ \t]\/[a-zA-Z0-9.:\-_]*$/;
const COMMAND_ON_LATER_LINE = /^\/[a-zA-Z0-9.:\-_]*$/;

export interface CaretText extends TextPoint {
  readonly lines: string[];
}

export interface CompletionRequest {
  readonly force: boolean;
}

export function textBeforeCaret({ lines, line, col }: CaretText): string {
  return (lines[line] ?? '').slice(0, col);
}

export function sameCaretText(left: CaretText, right: CaretText): boolean {
  return (
    left.line === right.line &&
    left.col === right.col &&
    left.lines.join('\n') === right.lines.join('\n')
  );
}

export function isTypingCommandName(at: CaretText): boolean {
  return isInCommand(at) && !textBeforeCaret(at).trimStart().includes(' ');
}

export function completionDelayMs(at: CaretText, configured: number | undefined): number {
  const before = textBeforeCaret(at);
  if (!REFERENCE.test(before)) return 0;
  if (configured !== undefined && /@"?$/.test(before)) return 0;
  return configured ?? DEFAULT_DEBOUNCE_MS;
}

export function completionAfterTyping(
  typed: string,
  at: CaretText,
  mode: InputMode,
): CompletionRequest | undefined {
  return completionOfNextPart(at, mode) ?? (typingOpens(typed, at) ? inMode(mode) : undefined);
}

export function completionAfterDeleting(
  at: CaretText,
  mode: InputMode,
): CompletionRequest | undefined {
  return isInCommand(at) || REFERENCE.test(textBeforeCaret(at)) ? inMode(mode) : undefined;
}

export function completionOfNextPart(
  at: CaretText,
  mode: InputMode,
): CompletionRequest | undefined {
  const before = textBeforeCaret(at);
  const inArguments = before.startsWith('/') && before.includes(' ');
  if (before.endsWith('/')) {
    if (extractAtPrefix(before) !== null) return { force: false };
    if (mode === 'bash') return before.trimStart() === '/' ? undefined : { force: true };
    return inArguments ? { force: false } : undefined;
  }
  return mode !== 'bash' && inArguments && before.endsWith(' ') ? { force: false } : undefined;
}

function isInCommand(at: CaretText): boolean {
  return at.line === 0 && textBeforeCaret(at).trimStart().startsWith('/');
}

function typingOpens(typed: string, at: CaretText): boolean {
  const before = textBeforeCaret(at);
  if (typed === '/') return before.trim() === '/' || /[ \t]\/$/.test(before);
  if (typed === '@' || typed === '#') return REFERENCE.test(before);
  if (!COMMAND_CHARACTER.test(typed) && !CJK.test(typed)) return false;
  return (
    isInCommand(at) ||
    REFERENCE.test(before) ||
    INLINE_COMMAND.test(before) ||
    (at.line > 0 && COMMAND_ON_LATER_LINE.test(before))
  );
}

function inMode(mode: InputMode): CompletionRequest {
  return { force: mode === 'bash' };
}
