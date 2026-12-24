type CamelKey<K> = K extends `${infer Head}_${infer Tail}` ? `${Head}${Capitalize<CamelKey<Tail>>}` : K;

export type CamelKeys<T> = T extends readonly (infer Item)[]
  ? CamelKeys<Item>[]
  : T extends object
    ? { [K in keyof T as CamelKey<K>]: CamelKeys<T[K]> }
    : T;

function mapKeys(value: unknown, rename: (key: string) => string, parent?: string): unknown {
  if (Array.isArray(value)) return value.map((item) => mapKeys(item, rename));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      item === undefined
        ? []
        : [[rename(key), parent === 'access' && key === 'servers' ? item : mapKeys(item, rename, key)]],
    ),
  );
}

export function camelKeys<T extends object>(wire: T): CamelKeys<T> {
  return mapKeys(wire, (key) =>
    key.replaceAll(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase()),
  ) as CamelKeys<T>;
}

export function snakeKeys(input: object): Record<string, unknown> {
  return mapKeys(input, (key) =>
    key.replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
  ) as Record<string, unknown>;
}
