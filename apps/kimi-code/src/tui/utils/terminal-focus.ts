import { isKeyboardInputSequence } from '@moonshot-ai/pi-tui';

import {
  CLICK_GUARD_MS,
  DISABLE_TERMINAL_FOCUS_REPORTING,
  ENABLE_TERMINAL_FOCUS_REPORTING,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/constant/terminal';
import type { TUIState } from '#/tui/tui-state';
import type { TerminalState } from '#/tui/utils/terminal-state';

export {
  DISABLE_TERMINAL_FOCUS_REPORTING,
  ENABLE_TERMINAL_FOCUS_REPORTING,
  TERMINAL_FOCUS_IN,
  TERMINAL_FOCUS_OUT,
} from '#/tui/constant/terminal';

export function isSettlingClick(since: number, now = Date.now()): boolean {
  return now - since < CLICK_GUARD_MS;
}

export interface TerminalFocusTracking {
  reassert(): void;
  dispose(): void;
}

const installedTracking = new WeakMap<TUIState, TerminalFocusTracking>();

export function installTerminalFocusTracking(
  state: TUIState,
  onFocusIn?: () => void,
): TerminalFocusTracking {
  installedTracking.get(state)?.dispose();
  state.terminalState.focused = true;
  state.editor.terminalFocused = true;
  let active = true;

  const write = (data: string): void => {
    state.ui.terminal.write(data);
  };

  const reassert = (): void => {
    if (active) write(ENABLE_TERMINAL_FOCUS_REPORTING);
  };

  const disposeInputObserver = state.ui.addInputObserver((data) => {
    if (!active || state.terminalState.focused || !isKeyboardInputSequence(data)) return;
    state.terminalState.focused = true;
    state.editor.terminalFocused = true;
    onFocusIn?.();
    state.ui.requestRender();
    reassert();
  });

  const disposeInputListener = state.ui.addInputListener((data) => {
    const wasFocused = state.terminalState.focused;
    const result = handleTerminalFocusInput(state.terminalState, data, onFocusIn);
    if (state.terminalState.focused !== wasFocused) {
      state.editor.terminalFocused = state.terminalState.focused;
      state.ui.requestRender();
    }
    return result;
  });

  write(ENABLE_TERMINAL_FOCUS_REPORTING);

  const tracking: TerminalFocusTracking = {
    reassert,
    dispose: () => {
      if (!active) return;
      active = false;
      disposeInputObserver();
      disposeInputListener();
      write(DISABLE_TERMINAL_FOCUS_REPORTING);
      state.terminalState.focused = true;
      state.editor.terminalFocused = true;
      if (installedTracking.get(state) === tracking) installedTracking.delete(state);
    },
  };
  installedTracking.set(state, tracking);
  return tracking;
}

export function handleTerminalFocusInput(
  state: Pick<TerminalState, 'focused'>,
  data: string,
  onFocusIn?: () => void,
): { consume: true } | undefined {
  if (data === TERMINAL_FOCUS_IN) {
    const wasFocused = state.focused;
    state.focused = true;
    if (!wasFocused) onFocusIn?.();
    return { consume: true };
  }
  if (data === TERMINAL_FOCUS_OUT) {
    state.focused = false;
    return { consume: true };
  }
  return undefined;
}
