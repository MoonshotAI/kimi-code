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

export function installTerminalFocusTracking(
  state: TUIState,
  onFocusIn?: () => void,
): () => void {
  state.terminalState.focused = true;
  state.editor.terminalFocused = true;
  function updateFocus(data: string): { consume: true } | undefined {
    const result = handleTerminalFocusInput(state.terminalState, data, onFocusIn);
    if (result === undefined) return;
    state.editor.terminalFocused = state.terminalState.focused;
    state.ui.recoverTerminalFocus = state.terminalState.focused ? undefined : () => {
      updateFocus(TERMINAL_FOCUS_IN);
      state.ui.terminal.write(ENABLE_TERMINAL_FOCUS_REPORTING);
    };
    state.ui.requestRender();
    return result;
  }
  const disposeInputListener = state.ui.addInputListener(updateFocus);
  state.terminal.write(ENABLE_TERMINAL_FOCUS_REPORTING);

  return () => {
    disposeInputListener();
    state.ui.recoverTerminalFocus = undefined;
    state.terminal.write(DISABLE_TERMINAL_FOCUS_REPORTING);
    state.terminalState.focused = true;
    state.editor.terminalFocused = true;
  };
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
