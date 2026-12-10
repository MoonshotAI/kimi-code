import {
  Disposable,
  getScopedServiceDescriptors,
  IFeatureManager,
  LifecycleScope,
  resolveServiceRoute,
  serviceRoutes,
  type Scope,
  type ScopedEntry,
  type ServiceIdentifier,
  type ServiceRoute,
} from '@moonshot-ai/agent-core-v2';

export interface ChannelMethodDescriptor {
  readonly name: string;
  readonly kind: 'method' | 'property';
  readonly arity: number;
  readonly params: string;
}

export interface ChannelDescriptor {
  readonly name: string;
  readonly scope: 'app' | 'session' | 'agent';
  readonly domain: string;
  readonly methods: readonly ChannelMethodDescriptor[];
}

let scopedEntriesById: Map<ServiceIdentifier<unknown>, ScopedEntry> | undefined;

function scopedEntryIndex(): Map<ServiceIdentifier<unknown>, ScopedEntry> {
  scopedEntriesById ??= (() => {
    const map = new Map<ServiceIdentifier<unknown>, ScopedEntry>();
    for (const scope of [
      LifecycleScope.App,
      LifecycleScope.Session,
      LifecycleScope.Agent,
    ]) {
      for (const entry of getScopedServiceDescriptors(scope)) {
        if (!map.has(entry.id)) map.set(entry.id, entry);
      }
    }
    return map;
  })();
  return scopedEntriesById;
}

export function resolveChannelRoute(
  core: Scope,
  name: string,
): ServiceRoute | undefined {
  const route = resolveServiceRoute(name);
  if (route !== undefined) return route;
  return core.accessor
    .get(IFeatureManager)
    .contributedServices()
    .find((entry) => entry.id.toString() === name);
}

function extractParams(fn: (...args: never[]) => unknown): string {
  const src = fn.toString();
  const start = src.indexOf('(');
  if (start === -1) return '';
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(start + 1, i).trim();
    }
  }
  return '';
}

function describeMethods(
  ctor: new (...args: any[]) => unknown,
): readonly ChannelMethodDescriptor[] {
  const methods = new Map<string, ChannelMethodDescriptor>();
  let proto: object | null = ctor.prototype;
  while (proto !== null && proto !== Object.prototype && proto !== Disposable.prototype) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor' || name.startsWith('_') || methods.has(name)) continue;
      const desc = Object.getOwnPropertyDescriptor(proto, name);
      if (desc === undefined) continue;
      if (typeof desc.get === 'function') {
        methods.set(name, { name, kind: 'property', arity: 0, params: '' });
      } else if (typeof desc.value === 'function') {
        const fn = desc.value as (...args: never[]) => unknown;
        methods.set(name, {
          name,
          kind: 'method',
          arity: fn.length,
          params: extractParams(fn),
        });
      }
    }
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  return [...methods.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

export function describeAllChannels(): readonly ChannelDescriptor[] {
  const entries = scopedEntryIndex();
  const seen = new Set<ServiceIdentifier<unknown>>();
  const channels: ChannelDescriptor[] = [];
  for (const route of Object.values(serviceRoutes)) {
    if (seen.has(route.id)) continue;
    seen.add(route.id);
    const entry = entries.get(route.id);
    if (entry === undefined) continue;
    channels.push({
      name: route.id.toString(),
      scope: route.scope,
      domain: entry.domain,
      methods: describeMethods(entry.descriptor.ctor),
    });
  }
  return channels.toSorted((a, b) => a.name.localeCompare(b.name));
}
