import { shallowRef } from 'vue';
import type { LinkAttrs } from '@moonshot-ai/app-composer/features/link';

export interface LinkEditDialogState {
  href: string;
  label: string;
  save: (next: LinkAttrs | null) => void;
}

export const linkEditDialogState = shallowRef<LinkEditDialogState | null>(null);

export function openLinkEditDialog(
  attrs: { href: string; label: string },
  save: (next: LinkAttrs | null) => void,
): void {
  linkEditDialogState.value = { href: attrs.href, label: attrs.label, save };
}

export function closeLinkEditDialog(): void {
  linkEditDialogState.value = null;
}
