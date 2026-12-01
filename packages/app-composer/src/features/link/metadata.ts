import { formatResolvedLinkLabel } from './url';

const CACHE_MAX = 200;
const CACHE_TTL_MS = 10 * 60_000;

export type LinkTitleResolver = (href: string) => Promise<string | null>;

export function createLinkTitleResolver(
  fetchTitle: (href: string) => Promise<string | null>,
): LinkTitleResolver {
  const cache = new Map<string, { at: number; label: string | null }>();
  const inflight = new Map<string, Promise<string | null>>();

  return (href: string): Promise<string | null> => {
    const cached = cache.get(href);
    if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) {
      return Promise.resolve(cached.label);
    }
    const pending = inflight.get(href);
    if (pending !== undefined) return pending;

    const flight = (async (): Promise<string | null> => {
      try {
        const raw = await fetchTitle(href);
        const label = formatResolvedLinkLabel(href, raw);
        if (label !== null) {
          cache.delete(href);
          cache.set(href, { at: Date.now(), label });
          while (cache.size > CACHE_MAX) {
            const oldest = cache.keys().next().value;
            if (oldest === undefined) break;
            cache.delete(oldest);
          }
        }
        return label;
      } catch {
        return null;
      } finally {
        inflight.delete(href);
      }
    })();
    inflight.set(href, flight);
    return flight;
  };
}
