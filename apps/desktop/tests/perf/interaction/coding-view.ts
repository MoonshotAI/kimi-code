export type View =
  | { session: string; message: string; draft: string; focused?: boolean }
  | { path: string; line?: string };

type Target =
  | { thumbnail: string }
  | View
  | { prompt: string }
  | { command: string }
  | { reply: string; file: string }
  | { previous: string; changed: string };

export function codingVisible(target: Target) {
  if (document.hidden) return false;
  function exposed(el: Element, rect: DOMRect) {
    if (!rect.width || !rect.height || rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight) return false;
    if (el.closest('[inert]') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    let opacity = 1;
    for (let parent: Element | null = el; parent; parent = parent.parentElement) opacity *= Number(getComputedStyle(parent).opacity);
    if (opacity < 0.9) return false;
    const y = rect.top + rect.height / 2;
    const inset = Math.min(3, rect.width / 2);
    return [rect.left + inset, rect.left + rect.width / 2, rect.right - inset].every(x => el.contains(document.elementFromPoint(x, y)));
  }

  function readable(el: Element | null, expected: string, exact = true) {
    const value = el?.textContent;
    if (!el || !value || (exact && value.trim() !== expected)) return false;
    const start = value.indexOf(expected);
    if (start < 0) return false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = 0;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const part = text.textContent!;
      const from = Math.max(0, start - offset);
      const to = Math.min(part.length, start + expected.length - offset);
      offset += part.length;
      if (from >= to || !part.slice(from, to).trim()) continue;
      range.setStart(text, from);
      range.setEnd(text, to);
      const rects = Array.from(range.getClientRects());
      if (!rects.length || !rects.every(rect => exposed(text.parentElement!, rect))) return false;
    }
    return true;
  }

  function enabled(button: Element | null) {
    if (!button || button.matches(':disabled, [aria-disabled="true"]')) return false;
    const rect = button.getBoundingClientRect();
    return exposed(button, rect);
  }

  if ('thumbnail' in target) {
    const rail = document.querySelector('[role="list"][aria-label="Media rail"]');
    const button = rail?.querySelector(`button[aria-label="${CSS.escape(target.thumbnail)}"]:not([aria-busy="true"])`);
    const img = button?.querySelector('img');
    return !!img?.complete && img.naturalWidth > 0 && exposed(img, img.getBoundingClientRect()) && performance.now();
  }
  if ('session' in target) {
    const field = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
    if (!location.href.split(/[/?#]/).includes(target.session) || !field?.isContentEditable ||
        !enabled(field) || field.innerText.trim() !== target.draft || (target.focused && !field.contains(document.activeElement))) return false;
    if (target.draft && !readable(field, target.draft)) return false;
    return Array.from(document.querySelectorAll('.chat-scroll [role="listitem"]')).some(row =>
      readable(row, target.message, false)) && performance.now();
  }
  if ('path' in target) {
    const { path, line } = target;
    return Array.from(document.querySelectorAll('.files-panel')).some(panel => {
      const file = panel.querySelector(`[data-file-path="${CSS.escape(path)}"]`);
      if (!file || !enabled(file)) return false;
      if (line === undefined) return true;
      return file.classList.contains('is-selected') &&
        Array.from(panel.querySelectorAll('[data-panel-content] [data-line] .hl-text')).some(row => readable(row, line));
    }) && performance.now();
  }
  if ('prompt' in target) {
    return Array.from(document.querySelectorAll('.chat-scroll .u-text')).some(row => readable(row, target.prompt, false));
  }
  if ('command' in target) {
    return Array.from(document.querySelectorAll('.appr')).some(card =>
      readable(card.querySelector('.shell-cmd'), '$ ' + target.command) && enabled(card.querySelector('button.amain')));
  }
  if ('reply' in target) {
    return Array.from(document.querySelectorAll('.chat-scroll [role="listitem"]')).some(row => readable(row, target.reply, false)) &&
      Array.from(document.querySelectorAll('.turn-files button')).some(button => button.getAttribute('aria-label') === target.file && enabled(button));
  }
  return Array.from(document.querySelectorAll('[data-panel-content]:not(.dim)')).some(panel => {
    // The reference build still draws the changes with the older rows.
    const rows = Array.from(panel.querySelectorAll('.cdl-row, .hl-row'));
    const line = (signs: readonly string[], value: string) => rows.some(row =>
      signs.some(sign => readable(row.querySelector('.cdl-marker, .hl-sign'), sign)) && readable(row.querySelector('.cdl-code, .hl-text'), value));
    return line(['−', '-'], target.previous) && line(['+'], target.changed);
  });
}
