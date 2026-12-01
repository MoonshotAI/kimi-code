import type { LinkTitleResolver } from './metadata';

let activeResolver: LinkTitleResolver | undefined;

export function setLinkTitleResolver(resolver?: LinkTitleResolver): () => void {
  activeResolver = resolver;
  return () => {
    if (activeResolver === resolver) activeResolver = undefined;
  };
}

export function getLinkTitleResolver(): LinkTitleResolver | undefined {
  return activeResolver;
}
