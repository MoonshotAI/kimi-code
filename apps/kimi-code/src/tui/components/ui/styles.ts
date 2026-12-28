import { themeColor, withAlpha, type Box, type TextBlock } from '@moonshot-ai/pi-tui/dom';

import { POINTER_TEXT_ALPHA } from '#/tui/theme/theme';

export const CONTROL_HOVER_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.hovered);
export const CONTROL_ACTIVE_BG = withAlpha(themeColor('text'), POINTER_TEXT_ALPHA.pressed);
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
