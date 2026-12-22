import type { ChangesScrollMark } from '@moonshot-ai/app-client/stores';

const SCROLLERS = ['.cp-list', '.ctree-list', '.ccm-body', '.cdl', '.ccb textarea'];
const OLD_SIDE = '.cdl-code.cdl-left';
const NEW_SIDE = '.cdl-code:not(.cdl-left)';

function splitDiffs(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.cdl-split:not(.cdl-wrap)')];
}

export function captureScroll(root: Element): ChangesScrollMark[] {
  const marks: ChangesScrollMark[] = [];
  const add = (selector: string, index: number, top: number, left: number): void => {
    if (top !== 0 || left !== 0) marks.push({ selector, index, top, left });
  };
  for (const selector of SCROLLERS) {
    root.querySelectorAll(selector).forEach((el, index) => add(selector, index, el.scrollTop, el.scrollLeft));
  }
  splitDiffs(root).forEach((diff, index) => {
    if (!diff.querySelector('.cdl-hscroll')) return;
    for (const side of [OLD_SIDE, NEW_SIDE]) {
      add(side, index, 0, Math.max(0, ...[...diff.querySelectorAll(side)].map((cell) => cell.scrollLeft)));
    }
  });
  return marks;
}

export function restoreScroll(root: Element, marks: readonly ChangesScrollMark[]): void {
  for (const { selector, index, top, left } of marks) {
    const els = selector === OLD_SIDE || selector === NEW_SIDE
      ? splitDiffs(root)[index]?.querySelectorAll(selector) ?? []
      : [...root.querySelectorAll(selector)].slice(index, index + 1);
    for (const el of els) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  }
}
