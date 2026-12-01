import { nextTick } from 'vue';

export interface SideChatFocusArm {
  acted: () => boolean;
  focusWhenReady: () => void;
  disarm: () => void;
}

export interface SideChatFocusOptions {
  onUserAction: () => void;
  canFocus: () => boolean;
  focus: () => void;
}

export function armSideChatFocus(options: SideChatFocusOptions): SideChatFocusArm {
  let userActed = false;
  let armed = true;
  const onUserAction = (event: Event): void => {
    if (event instanceof KeyboardEvent && event.repeat) return;
    userActed = true;
    options.onUserAction();
  };
  const remove = (): void => {
    if (!armed) return;
    armed = false;
    document.removeEventListener('pointerdown', onUserAction, true);
    document.removeEventListener('keydown', onUserAction, true);
    window.removeEventListener('blur', onUserAction);
    document.removeEventListener('visibilitychange', onUserAction);
  };
  document.addEventListener('pointerdown', onUserAction, true);
  document.addEventListener('keydown', onUserAction, true);
  window.addEventListener('blur', onUserAction);
  document.addEventListener('visibilitychange', onUserAction);
  return {
    acted: () => userActed,
    focusWhenReady: () => {
      void nextTick(() => {
        if (!armed) return;
        remove();
        if (userActed) return;
        if (!options.canFocus()) return;
        options.focus();
      });
    },
    disarm: remove,
  };
}
