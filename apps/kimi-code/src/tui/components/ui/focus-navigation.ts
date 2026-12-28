import { TextArea, type Box, type Element, type ListenerOptions } from '@moonshot-ai/pi-tui/dom';

export interface VerticalFocusOptions {
  readonly wrap?: boolean;
  readonly signal?: AbortSignal;
}

export function bindVerticalFocusNavigation(
  container: Box,
  options: VerticalFocusOptions = {},
): void {
  const wrap = options.wrap ?? true;
  const listenerOptions: ListenerOptions | undefined =
    options.signal === undefined ? undefined : { signal: options.signal };

  container.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
        return;
      }

      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const active = container.ownerDocument?.activeElement ?? null;
      if (active instanceof TextArea && !canLeaveTextAreaVertically(active, direction)) {
        return;
      }

      const candidates = collectNavigableElements(container);
      if (candidates.length === 0) {
        return;
      }

      const currentIndex = active === null ? -1 : candidates.indexOf(active);
      let nextIndex: number;
      if (currentIndex < 0) {
        nextIndex = direction > 0 ? 0 : candidates.length - 1;
      } else if (wrap) {
        nextIndex = (currentIndex + direction + candidates.length) % candidates.length;
      } else {
        nextIndex = Math.max(0, Math.min(candidates.length - 1, currentIndex + direction));
        if (nextIndex === currentIndex) {
          return;
        }
      }

      const target = candidates[nextIndex];
      if (target !== undefined) {
        event.preventDefault();
        target.focus();
      }
    },
    listenerOptions,
  );
}

function canLeaveTextAreaVertically(textArea: TextArea, direction: 1 | -1): boolean {
  if (textArea.selectionStart !== textArea.selectionEnd) {
    return false;
  }
  const value = textArea.value;
  if (direction < 0) {
    return !value.slice(0, textArea.selectionStart).includes('\n');
  }
  return !value.slice(textArea.selectionEnd).includes('\n');
}

function collectNavigableElements(root: Element): Element[] {
  const result: Element[] = [];
  const visit = (node: Element): void => {
    if (node.hidden) {
      return;
    }
    if (node !== root && node.focusable && node.tabbable) {
      result.push(node);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return result;
}
