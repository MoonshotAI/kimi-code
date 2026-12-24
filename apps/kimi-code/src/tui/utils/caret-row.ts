import type { TextArea } from '@moonshot-ai/pi-tui/dom';

function rowOf(textArea: TextArea, offset: number): number {
  return textArea.createValueRange(offset, offset).getBoundingClientRect().y;
}

export function isCaretInFirstRow(textArea: TextArea): boolean {
  return rowOf(textArea, textArea.selectionEnd) === rowOf(textArea, 0);
}

export function isCaretInLastRow(textArea: TextArea): boolean {
  return rowOf(textArea, textArea.selectionEnd) === rowOf(textArea, textArea.value.length);
}
