import { stripVTControlCharacters } from 'node:util';

import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, renderElementToAnsiLines, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';

import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';

export const SURFACES = ['regular', 'fullscreen'] as const;
export type Surface = (typeof SURFACES)[number];

export function paintMessage(message: DomComponent, surface: Surface, width = 100): () => string[] {
  if (surface === 'regular') return () => [...message.render(width)];
  const screen = new TuiDomScreen(new VirtualTerminal(width, 10));
  const paint = (): string[] => {
    screen.document.theme = documentTheme(currentTheme.palette);
    const element = message[DOM_ELEMENT]();
    if (element.parentElement !== screen.document.root) screen.document.root.replaceChildren(element);
    return renderElementToAnsiLines(element, width);
  };
  paint();
  return paint;
}

export function openMessage(message: DomComponent, surface: Surface, width = 100): () => string[] {
  const paint = paintMessage(message, surface, width);
  return () =>
    paint()
      .map((line) => stripVTControlCharacters(line).trimEnd())
      .filter((line) => line.length > 0);
}
