import { describe, expect, it } from 'vitest';

import {
  dialogStackIndex,
  openDialogCount,
  pushDialog,
  removeDialog,
  topDialogId,
} from '../../../src/renderer/ui/composables/dialogStack';

describe('dialogStack', () => {
  it('tracks the topmost dialog in push order', () => {
    const a = Symbol('a');
    const b = Symbol('b');
    expect(topDialogId.value).toBeUndefined();
    pushDialog(a);
    expect(topDialogId.value).toBe(a);
    pushDialog(b);
    expect(topDialogId.value).toBe(b);
    expect(dialogStackIndex(a)).toBe(0);
    expect(dialogStackIndex(b)).toBe(1);
    expect(dialogStackIndex(Symbol('closed'))).toBe(-1);
    expect(openDialogCount.value).toBe(2);
    removeDialog(b);
    expect(topDialogId.value).toBe(a);
    removeDialog(a);
    expect(topDialogId.value).toBeUndefined();
    expect(openDialogCount.value).toBe(0);
  });

  it('promotes the remaining dialog when a middle entry is removed', () => {
    const a = Symbol('a');
    const b = Symbol('b');
    const c = Symbol('c');
    pushDialog(a);
    pushDialog(b);
    pushDialog(c);
    removeDialog(c);
    removeDialog(b);
    expect(topDialogId.value).toBe(a);
    removeDialog(a);
    expect(openDialogCount.value).toBe(0);
  });

  it('ignores removing an id that was never pushed', () => {
    const a = Symbol('a');
    const before = openDialogCount.value;
    pushDialog(a);
    removeDialog(Symbol('stray'));
    expect(topDialogId.value).toBe(a);
    expect(openDialogCount.value).toBe(before + 1);
    removeDialog(a);
  });

  it('keeps a topmost dialog on top when another dialog opens after it', () => {
    const announcement = Symbol('announcement');
    const settings = Symbol('settings');
    pushDialog(announcement, true);
    pushDialog(settings);
    expect(topDialogId.value).toBe(announcement);
    removeDialog(announcement);
    expect(topDialogId.value).toBe(settings);
    removeDialog(settings);
    expect(topDialogId.value).toBeUndefined();
  });
});
