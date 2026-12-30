export interface KeyedRefetch<Value, Options> {
  run(key: string, options?: Options): Promise<Value>;
  outdate(key: string): void;
  forget(key?: string): void;
}

interface Entry<Value> {
  current: Promise<Value>;
  next?: Promise<Value>;
  outdated: boolean;
  forgotten: boolean;
}

export function createKeyedRefetch<Value, Options = undefined>(
  fetch: (key: string, options: Options | undefined) => Promise<Value>,
  apply: (key: string, value: Value) => void,
): KeyedRefetch<Value, Options> {
  const entries = new Map<string, Entry<Value>>();

  async function load(key: string, options: Options | undefined, entry: Entry<Value>): Promise<Value> {
    for (;;) {
      entry.outdated = false;
      const value = await fetch(key, options);
      if (entry.forgotten) return value;
      if (entry.outdated) continue;
      apply(key, value);
      return value;
    }
  }

  function start(key: string, options: Options | undefined): Promise<Value> {
    const entry = { outdated: false, forgotten: false } as Entry<Value>;
    entries.set(key, entry);
    entry.current = load(key, options, entry).finally(() => {
      if (entry.next === undefined && entries.get(key) === entry) entries.delete(key);
    });
    return entry.current;
  }

  return {
    run(key, options) {
      const entry = entries.get(key);
      if (entry === undefined) return start(key, options);
      const follow = (): Promise<Value> => (entry.forgotten ? fetch(key, options) : start(key, options));
      entry.next ??= entry.current.then(follow, follow);
      return entry.next;
    },
    outdate(key) {
      const entry = entries.get(key);
      if (entry !== undefined) entry.outdated = true;
    },
    forget(key) {
      for (const [id, entry] of entries) {
        if (key !== undefined && id !== key) continue;
        entry.forgotten = true;
        entries.delete(id);
      }
    },
  };
}
