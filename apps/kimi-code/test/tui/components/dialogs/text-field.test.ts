import { Input as DomInput } from '@moonshot-ai/pi-tui/dom';
import { describe, expect, it, vi } from 'vitest';

import { legacyInput, TextField } from '#/tui/components/dialogs/text-field';

function createField(text?: string) {
  return new TextField({ element: () => new DomInput(), legacy: () => legacyInput(vi.fn()) }, text);
}

describe('TextField', () => {
  it('moves what was typed into the old control to the new one, which has the text from then on', () => {
    const field = createField();
    field.legacy().handleInput('a');
    field.legacy().handleInput('b');
    expect(field.value).toBe('ab');

    const control = field.element();
    expect(control.value).toBe('ab');
    expect(field.element()).toBe(control);
    control.value = 'abc';
    expect(field.value).toBe('abc');
  });

  it('gives an old screen a copy of the text of the new control, which stays the only one it reads', () => {
    const field = createField('kept');
    const control = field.element();
    const copy = field.legacy();
    expect(copy.getValue()).toBe('kept');
    copy.handleInput('x');
    expect(field.value).toBe('kept');
    expect(field.element()).toBe(control);
  });

  it('puts the caret after a text assigned to either control, and before one it started with, as the old input does', () => {
    const field = createField('first');
    expect(field.legacy().getCursor()).toBe(0);
    field.value = 'second';
    expect(field.legacy().getCursor()).toBe('second'.length);
    expect(field.element().selectionStart).toBe('second'.length);
  });
});
