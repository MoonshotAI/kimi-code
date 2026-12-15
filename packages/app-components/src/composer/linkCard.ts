import { shallowRef } from 'vue';
import type { LinkCardMount } from '@moonshot-ai/app-composer/transcript';

export interface LinkCardEntry {
  id: number;
  mount: LinkCardMount;
}

export const linkCardState = shallowRef<LinkCardEntry | null>(null);
let nextLinkCardId = 0;

export function mountLinkCard(mount: LinkCardMount): () => void {
  const entry: LinkCardEntry = { id: ++nextLinkCardId, mount };
  linkCardState.value = entry;
  return () => {
    if (linkCardState.value === entry) linkCardState.value = null;
  };
}
