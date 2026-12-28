import {
  colorMix,
  themeColor,
  withAlpha,
  type Box,
  type Element,
  type TextBlock,
} from '@moonshot-ai/pi-tui/dom';

import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';

export const CONTROL_HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
export const CONTROL_ACTIVE_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);
export const PRIMARY_BG = themeColor('primary');
export const PRIMARY_HOVER_BG = colorMix(PRIMARY_BG, themeColor('textStrong'), 0.14);
export const PRIMARY_ACTIVE_BG = colorMix(PRIMARY_BG, themeColor('textDim'), 0.2);
export const CONTROL_DISABLED_OPACITY = 0.5;

export function styleInlinePillBox(box: Box): void {
  box.style.flexDirection = 'row';
  box.style.alignItems = 'center';
  box.style.paddingLeft = 1;
  box.style.paddingRight = 1;
  box.style.userSelect = 'none';
}

export function styleControlLabel(label: TextBlock): void {
  label.style.textWrap = 'nowrap';
  label.style.userSelect = 'none';
}

export function interceptDisabledPointer(element: Element, isDisabled: () => boolean): void {
  element.addEventListener('pointerdown', (event) => {
    if (isDisabled()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
  element.addEventListener('click', (event) => {
    if (isDisabled()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  });
}

export function hasCommandModifier(event: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): boolean {
  return event.altKey || event.ctrlKey || event.metaKey;
}
