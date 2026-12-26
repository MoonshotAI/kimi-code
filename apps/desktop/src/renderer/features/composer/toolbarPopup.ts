export function cssPx(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

export function clampToolbarPopupToViewport(options: {
  toolbar: HTMLElement | null;
  menu: HTMLElement | null;
  anchor: HTMLElement | null;
  align: 'left' | 'right' | 'center';
  setOffset: (value: string) => void;
  setMaxWidth: (value: string) => void;
  setMaxHeight: (value: string) => void;
  setDropDown: (value: boolean) => void;
}): void {
  const { toolbar, menu, anchor, align, setOffset, setMaxWidth, setMaxHeight, setDropDown } = options;
  if (!menu || !toolbar) return;
  const style = getComputedStyle(menu);
  const gap = cssPx(style.getPropertyValue('--space-1')) || 4;
  const margin = cssPx(style.getPropertyValue('--space-2')) || 8;
  const vv = window.visualViewport;
  const viewportTop = vv?.offsetTop ?? 0;
  const viewportBottom = viewportTop + (vv?.height ?? window.innerHeight);
  const rect = toolbar.getBoundingClientRect();
  if (rect.width > 0) {
    const viewportLeft = vv?.offsetLeft ?? 0;
    const viewportRight = viewportLeft + (vv?.width ?? window.innerWidth);
    const minLeft = Math.min(rect.right, Math.max(rect.left, viewportLeft + margin));
    const maxRight = Math.max(minLeft, Math.min(rect.right, viewportRight - margin));
    const availableWidth = Math.max(0, Math.floor(maxRight - minLeft));
    if (availableWidth > 0) {
      const maxWidthPx = `${availableWidth}px`;
      menu.style.maxWidth = maxWidthPx;
      setMaxWidth(maxWidthPx);
      if (anchor) {
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.width > 0) {
          if (align === 'right') {
            menu.style.right = '0px';
          } else {
            menu.style.left = '0px';
            menu.style.right = 'auto';
          }
          const menuW = Math.min(menu.offsetWidth, availableWidth);
          if (align === 'right') {
            const rightEdge = Math.min(Math.max(anchorRect.right, minLeft + menuW), maxRight);
            const offsetPx = `${Math.round(rect.right - rightEdge)}px`;
            menu.style.right = offsetPx;
            setOffset(offsetPx);
          } else if (align === 'center') {
            const centeredLeft = anchorRect.left + anchorRect.width / 2 - menuW / 2;
            const leftEdge = Math.max(Math.min(centeredLeft, maxRight - menuW), minLeft);
            const offsetPx = `${Math.round(leftEdge - rect.left)}px`;
            menu.style.left = offsetPx;
            setOffset(offsetPx);
          } else {
            const leftEdge = Math.max(Math.min(anchorRect.left, maxRight - menuW), minLeft);
            const offsetPx = `${Math.round(leftEdge - rect.left)}px`;
            menu.style.left = offsetPx;
            setOffset(offsetPx);
          }
        }
      }
    }
  }
  const above = rect.top - viewportTop - gap - margin;
  const below = viewportBottom - rect.bottom - gap - margin;
  if (menu.offsetHeight > above && below > above) {
    setDropDown(true);
    setMaxHeight(`${Math.max(Math.floor(below), 0)}px`);
  } else {
    setDropDown(false);
    setMaxHeight(`${Math.max(Math.floor(above), 0)}px`);
  }
}
