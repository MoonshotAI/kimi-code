import type { Ref } from 'vue';

export interface MenuDismissOptions {
  open: Ref<boolean>;
  rootRef: Ref<HTMLElement | null>;
  menuRef: Ref<HTMLElement | null>;
  inMenuGesture: () => boolean;
  close: () => void;
  reposition: () => void;
}

export function useMenuDismiss(options: MenuDismissOptions): {
  onFocusOut: (event: FocusEvent) => void;
  onDocumentScroll: (event: Event) => void;
  onWindowResize: () => void;
} {
  function owns(node: unknown): boolean {
    return (
      node instanceof Node
      && (options.rootRef.value?.contains(node) === true || options.menuRef.value?.contains(node) === true)
    );
  }

  function onFocusOut(event: FocusEvent): void {
    if (options.inMenuGesture() || owns(event.relatedTarget)) return;
    requestAnimationFrame(() => {
      if (!options.open.value || options.inMenuGesture() || owns(document.activeElement)) return;
      options.close();
    });
  }

  function onDocumentScroll(event: Event): void {
    if (!options.open.value || owns(event.target)) return;
    options.reposition();
  }

  function onWindowResize(): void {
    if (options.open.value) options.reposition();
  }

  return { onFocusOut, onDocumentScroll, onWindowResize };
}
