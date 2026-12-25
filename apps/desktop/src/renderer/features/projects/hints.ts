const HINT = '[data-hint]';
const CLIPPER_LEVELS = 4;

function squash(text: string): string {
  return text.replaceAll(/\s+/g, ' ').trim();
}

function clips(style: CSSStyleDeclaration): boolean {
  return style.overflowX === 'hidden' || style.overflowX === 'clip';
}

function isCut(part: HTMLElement): boolean {
  const isShown = part.checkVisibility?.() ?? true;
  if (!isShown) return true;
  const style = getComputedStyle(part);
  if (clips(style) && part.scrollWidth > part.clientWidth + 1) return true;
  const clamp = style.webkitLineClamp;
  return clamp !== '' && clamp !== 'none' && clamp !== undefined && part.scrollHeight > part.clientHeight + 1;
}

function isCutFromOutside(el: HTMLElement): boolean {
  const { right } = el.getBoundingClientRect();
  let parent = el.parentElement;
  for (let level = 0; parent !== null && level < CLIPPER_LEVELS; level += 1, parent = parent.parentElement) {
    if (clips(getComputedStyle(parent)) && right > parent.getBoundingClientRect().right + 1) return true;
  }
  return false;
}

function canBeRead(el: HTMLElement, line: string): boolean {
  const wanted = squash(line);
  const showing = [el, ...el.querySelectorAll<HTMLElement>('*')].filter((part) => squash(part.textContent ?? '').includes(wanted));
  return showing.length > 0 && !showing.some(isCut) && !isCutFromOutside(el);
}

export function hintText(el: HTMLElement): string {
  if (el.dataset.hintWhole !== undefined) return el.dataset.hint ?? '';
  return (el.dataset.hint ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '' && !canBeRead(el, line))
    .join('\n');
}

export function hintAround(from: Element): HTMLElement | null {
  let el = from.closest<HTMLElement>(HINT);
  while (el !== null && hintText(el) === '') el = el.parentElement?.closest<HTMLElement>(HINT) ?? null;
  return el;
}

export function hintForFocus(focused: Element): HTMLElement | null {
  const around = hintAround(focused);
  if (around !== null || !focused.matches('button, a, [role="button"]')) return around;
  return [...focused.querySelectorAll<HTMLElement>(HINT)].find((el) => hintText(el) !== '') ?? null;
}
