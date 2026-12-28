import {
  Dialog,
  Popover,
  TextArea,
  type Box,
  type Element,
  type ListenerOptions,
} from '@moonshot-ai/pi-tui/dom';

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

      const modalScope = resolveModalScope(container.ownerDocument?.root ?? null, active);
      const { candidates, seenActive, before, upTo } = collectNavigableCandidates(
        container,
        active,
        modalScope,
      );
      if (candidates.length === 0) {
        return;
      }

      let nextIndex: number;
      if (!seenActive) {
        nextIndex = direction > 0 ? 0 : candidates.length - 1;
      } else if (direction > 0) {
        if (upTo < candidates.length) {
          nextIndex = upTo;
        } else if (wrap) {
          nextIndex = 0;
        } else {
          return;
        }
      } else if (before > 0) {
        nextIndex = before - 1;
      } else if (wrap) {
        nextIndex = candidates.length - 1;
      } else {
        return;
      }

      const target = candidates[nextIndex];
      if (target !== undefined && target !== active) {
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
  if (textArea.getClientRects().length > 0) {
    const caretY = textArea
      .createValueRange(textArea.selectionStart, textArea.selectionStart)
      .getBoundingClientRect().y;
    if (direction < 0) {
      const firstY = textArea.createValueRange(0, 0).getBoundingClientRect().y;
      return caretY <= firstY;
    }
    const lastY = textArea.createValueRange(value.length, value.length).getBoundingClientRect().y;
    return caretY >= lastY;
  }
  if (direction < 0) {
    return !value.slice(0, textArea.selectionStart).includes('\n');
  }
  return !value.slice(textArea.selectionEnd).includes('\n');
}

function resolveModalScope(docRoot: Element | null, active: Element | null): Dialog | null {
  if (docRoot === null) {
    return null;
  }
  const openDialogs: Dialog[] = [];
  const scan = (node: Element): void => {
    if (node.hidden) {
      return;
    }
    if ((node instanceof Popover || node instanceof Dialog) && !node.open) {
      return;
    }
    if (node instanceof Dialog && node.open) {
      openDialogs.push(node);
    }
    for (const child of node.children) {
      scan(child);
    }
  };
  scan(docRoot);
  if (openDialogs.length === 0) {
    return null;
  }
  if (active !== null) {
    for (let index = openDialogs.length - 1; index >= 0; index--) {
      const dialog = openDialogs[index]!;
      if (dialog.contains(active)) {
        return dialog;
      }
    }
  }
  return openDialogs.at(-1) ?? null;
}

function collectNavigableCandidates(
  root: Element,
  active: Element | null,
  modalScope: Dialog | null,
): {
  readonly candidates: Element[];
  readonly seenActive: boolean;
  readonly before: number;
  readonly upTo: number;
} {
  const candidates: Element[] = [];
  let seenActive = false;
  let before = 0;
  let upTo = 0;
  const visit = (node: Element): void => {
    if (node.hidden) {
      return;
    }
    if ((node instanceof Popover || node instanceof Dialog) && !node.open) {
      return;
    }
    if (node === active) {
      seenActive = true;
      before = candidates.length;
    }
    if (
      node !== root &&
      node.focusable &&
      node.tabbable &&
      (modalScope === null || modalScope.contains(node))
    ) {
      candidates.push(node);
    }
    if (node === active) {
      upTo = candidates.length;
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return { candidates, seenActive, before, upTo };
}
