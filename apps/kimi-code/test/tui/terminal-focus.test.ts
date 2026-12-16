import { describe, expect, it, vi } from 'vitest';

import type { TUIState } from '#/tui/kimi-tui';
import {
  DISABLE_TERMINAL_FOCUS_REPORTING,
  ENABLE_TERMINAL_FOCUS_REPORTING,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
  handleTerminalFocusInput,
  installTerminalFocusTracking,
} from '#/tui/utils/terminal-focus';

function makeFocusHarness() {
  const observers = new Set<(data: string) => void>();
  const listeners = new Set<(data: string) => { consume?: boolean } | undefined>();
  const write = vi.fn();
  const requestRender = vi.fn();
  const state = {
    terminalState: { focused: false },
    editor: { focused: true, terminalFocused: false },
    ui: {
      terminal: { write },
      requestRender,
      addInputObserver: vi.fn((observer: (data: string) => void) => {
        observers.add(observer);
        return () => observers.delete(observer);
      }),
      addInputListener: vi.fn((listener: (data: string) => { consume?: boolean } | undefined) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
    },
  } as unknown as TUIState;
  const emit = (data: string): { consume?: boolean } | undefined => {
    for (const observer of observers) observer(data);
    for (const listener of listeners) {
      const result = listener(data);
      if (result?.consume) return result;
    }
    return undefined;
  };
  return { state, emit, write, requestRender, observers, listeners };
}

describe('terminal focus tracking', () => {
  it('updates focus state from terminal focus reporting sequences', () => {
    const state = { focused: true };

    expect(handleTerminalFocusInput(state, TERMINAL_FOCUS_OUT)).toEqual({ consume: true });
    expect(state.focused).toBe(false);
    expect(handleTerminalFocusInput(state, TERMINAL_FOCUS_IN)).toEqual({ consume: true });
    expect(state).toEqual({ focused: true });
    expect(handleTerminalFocusInput(state, 'x')).toBeUndefined();
  });

  it('notifies only on an actual unfocused-to-focused transition', () => {
    const state = { focused: true };
    const onFocusIn = vi.fn();

    handleTerminalFocusInput(state, TERMINAL_FOCUS_IN, onFocusIn);
    handleTerminalFocusInput(state, TERMINAL_FOCUS_OUT, onFocusIn);
    handleTerminalFocusInput(state, TERMINAL_FOCUS_IN, onFocusIn);
    handleTerminalFocusInput(state, TERMINAL_FOCUS_IN, onFocusIn);
    expect(onFocusIn).toHaveBeenCalledTimes(1);
  });

  it('self-heals on keyboard input, ignores control reports, and disposes idempotently', () => {
    const { state, emit, write, requestRender, observers, listeners } = makeFocusHarness();
    const onFocusIn = vi.fn();
    const tracking = installTerminalFocusTracking(state, onFocusIn);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenLastCalledWith(ENABLE_TERMINAL_FOCUS_REPORTING);
    expect(observers).toHaveLength(1);
    expect(listeners).toHaveLength(1);

    expect(emit(TERMINAL_FOCUS_OUT)).toEqual({ consume: true });
    expect(state.terminalState.focused).toBe(false);
    expect(state.editor.terminalFocused).toBe(false);
    expect(state.editor.focused).toBe(true);
    expect(requestRender).toHaveBeenCalledOnce();

    for (const data of ['\u001B[<0;5;3M', '\u001B]11;rgb:0/0/0\u0007', '\u001B[', '\u001B[97;1:3u']) {
      expect(emit(data)).toBeUndefined();
    }
    expect(state.terminalState.focused).toBe(false);
    expect(onFocusIn).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);

    expect(emit('x')).toBeUndefined();
    expect(state.terminalState.focused).toBe(true);
    expect(state.editor.terminalFocused).toBe(true);
    expect(onFocusIn).toHaveBeenCalledOnce();
    expect(requestRender).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(ENABLE_TERMINAL_FOCUS_REPORTING);
    expect(write).toHaveBeenCalledTimes(2);

    emit('y');
    expect(emit(TERMINAL_FOCUS_IN)).toEqual({ consume: true });
    expect(onFocusIn).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledTimes(2);

    tracking.dispose();
    expect(observers).toHaveLength(0);
    expect(listeners).toHaveLength(0);
    expect(write).toHaveBeenLastCalledWith(DISABLE_TERMINAL_FOCUS_REPORTING);
    expect(write).toHaveBeenCalledTimes(3);
    expect(state.terminalState.focused).toBe(true);
    expect(state.editor.terminalFocused).toBe(true);

    tracking.dispose();
    tracking.reassert();
    emit(TERMINAL_FOCUS_OUT);
    expect(write).toHaveBeenCalledTimes(3);
    expect(state.terminalState.focused).toBe(true);
  });

  it('replaces a previous installation without duplicate observers, listeners, or output', () => {
    const { state, emit, write, observers, listeners } = makeFocusHarness();
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();
    const first = installTerminalFocusTracking(state, firstCallback);
    const second = installTerminalFocusTracking(state, secondCallback);

    expect(observers).toHaveLength(1);
    expect(listeners).toHaveLength(1);
    expect(write.mock.calls.map(([data]) => data)).toEqual([
      ENABLE_TERMINAL_FOCUS_REPORTING,
      DISABLE_TERMINAL_FOCUS_REPORTING,
      ENABLE_TERMINAL_FOCUS_REPORTING,
    ]);
    emit(TERMINAL_FOCUS_OUT);
    emit('x');
    expect(firstCallback).not.toHaveBeenCalled();
    expect(secondCallback).toHaveBeenCalledOnce();
    first.dispose();
    expect(observers).toHaveLength(1);
    second.dispose();
  });

  it('keeps focus listener order with existing input listeners on real FocusIn', () => {
    const { state, emit } = makeFocusHarness();
    const order: string[] = [];
    state.ui.addInputListener((data) => {
      if (data === TERMINAL_FOCUS_IN) order.push('clipboard-hint');
      return undefined;
    });
    const tracking = installTerminalFocusTracking(state, () => {
      order.push('terminal-focus');
    });

    emit(TERMINAL_FOCUS_OUT);
    emit(TERMINAL_FOCUS_IN);
    expect(order).toEqual(['clipboard-hint', 'terminal-focus']);
    tracking.dispose();
  });
});
