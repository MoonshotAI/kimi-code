import { getKeybindings, Key, matchesKey } from '@moonshot-ai/pi-tui';
import type { TuiKeyboardEvent } from '@moonshot-ai/pi-tui/dom';

import type { SubmitKey } from '#/tui/config';

import { alternateSubmitKey } from './custom-editor';

export interface KeyPress {
  readonly sequence: string;
  readonly shift: boolean;
  readonly typed: string | undefined;
  readonly submit: SubmitKey | undefined;
}

export type KeyEdit =
  | { readonly kind: 'type'; readonly text: string }
  | { readonly kind: 'delete' }
  | { readonly kind: 'other' };

export const PASTE_KEY = process.platform === 'win32' ? 'alt+v' : Key.ctrl('v');

const CONTROL = /^\p{Cc}/u;
const ONE_CHARACTER = /^.$/u;

export function readKey(event: TuiKeyboardEvent): KeyPress {
  const { sequence } = event;
  return {
    sequence,
    shift: event.shiftKey,
    typed: typedText(event),
    submit: submitKey(sequence),
  };
}

function typedText(event: TuiKeyboardEvent): string | undefined {
  const { sequence, key } = event;
  if (event.ctrlKey || event.altKey || event.metaKey) return undefined;
  if (sequence !== '' && !CONTROL.test(sequence)) return sequence;
  return ONE_CHARACTER.test(key) ? key : undefined;
}

function submitKey(sequence: string): SubmitKey | undefined {
  const alternate = alternateSubmitKey(sequence);
  if (alternate !== undefined) return alternate;
  if (sequence === '\n') return undefined;
  return getKeybindings().matches(sequence, 'tui.input.submit') ? 'enter' : undefined;
}

export function isNewLineKey(sequence: string): boolean {
  if (alternateSubmitKey(sequence) !== undefined) return false;
  return (
    getKeybindings().matches(sequence, 'tui.input.newLine') ||
    sequence.startsWith('\n') ||
    sequence === '\u001B[13;2~' ||
    (sequence.includes('\u001B') && sequence.includes('\r'))
  );
}

export function submitsAfterBackslash(sequence: string): boolean {
  const submitKeys = getKeybindings().getKeys('tui.input.submit');
  return (
    matchesKey(sequence, 'enter') &&
    (submitKeys.includes('shift+enter') || submitKeys.includes('shift+return'))
  );
}

export function isUndoKey(sequence: string): boolean {
  return (
    getKeybindings().matches(sequence, 'tui.editor.undo') ||
    matchesKey(sequence, 'super+z') ||
    matchesKey(sequence, 'alt+z')
  );
}

export function isRedoKey(sequence: string): boolean {
  return (
    getKeybindings().matches(sequence, 'tui.editor.redo') ||
    matchesKey(sequence, 'super+shift+z') ||
    matchesKey(sequence, 'alt+shift+z')
  );
}

const DELETE_ACTIONS = [
  'tui.editor.deleteCharBackward',
  'tui.editor.deleteCharForward',
  'tui.editor.deleteWordBackward',
  'tui.editor.deleteWordForward',
  'tui.editor.deleteToLineStart',
  'tui.editor.deleteToLineEnd',
] as const;
const DELETE_KEYS = ['shift+backspace', 'shift+delete', 'ctrl+x', 'super+x'] as const;

export function editOf({ sequence, typed }: KeyPress): KeyEdit {
  if (
    DELETE_ACTIONS.some((action) => getKeybindings().matches(sequence, action)) ||
    DELETE_KEYS.some((key) => matchesKey(sequence, key))
  ) {
    return { kind: 'delete' };
  }
  return typed === undefined ? { kind: 'other' } : { kind: 'type', text: typed };
}
