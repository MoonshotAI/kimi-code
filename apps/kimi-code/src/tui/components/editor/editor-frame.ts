import type { Component, TuiDomScreen } from '@moonshot-ai/pi-tui';
import type { Rect } from '@moonshot-ai/pi-tui/dom';

import { CHROME_GUTTER } from '#/tui/constant/rendering';

export function editorFrame(host: TuiDomScreen, anchor: Component): Rect | null {
  const element = host.elementOf(anchor);
  if (element === undefined || !element.isConnected) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 2 * CHROME_GUTTER || rect.height === 0) return null;
  return {
    x: rect.x + CHROME_GUTTER,
    y: rect.y,
    width: rect.width - 2 * CHROME_GUTTER,
    height: rect.height,
  };
}
