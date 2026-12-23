export type AnchoredMenuAlign = 'start' | 'end';

export interface AnchoredMenuPlacement {
  style: { top: string; left: string };
  flipped: boolean;
  alignedRight: boolean;
}

const GAP = 4;
const MARGIN = 8;

export function placeAnchoredMenu(
  trigger: { getBoundingClientRect(): Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'> },
  menu: Pick<HTMLElement, 'offsetWidth' | 'offsetHeight'>,
  align: AnchoredMenuAlign,
  viewport: Pick<Window, 'innerWidth' | 'innerHeight'> = window,
): AnchoredMenuPlacement {
  const anchor = trigger.getBoundingClientRect();
  const below = anchor.bottom + GAP;
  const flipped = below + menu.offsetHeight > viewport.innerHeight - MARGIN;
  const top = flipped ? Math.max(MARGIN, anchor.top - menu.offsetHeight - GAP) : below;
  const alignedRight = align === 'end' || anchor.left + menu.offsetWidth > viewport.innerWidth - MARGIN;
  const left = alignedRight ? Math.max(MARGIN, anchor.right - menu.offsetWidth) : anchor.left;
  return { style: { top: `${Math.round(top)}px`, left: `${Math.round(left)}px` }, flipped, alignedRight };
}
