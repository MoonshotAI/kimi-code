class InertObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

class MemoryStorage {
  private readonly entries = new Map<string, string>();

  get length(): number {
    return this.entries.size;
  }

  key(index: number): string | null {
    return [...this.entries.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value);
  }

  removeItem(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

function storageWorks(): boolean {
  try {
    window.localStorage.setItem('app-test-probe', '1');
    window.localStorage.removeItem('app-test-probe');
    return true;
  } catch {
    return false;
  }
}

function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
}

export function installBrowserGaps(): void {
  const scope = globalThis as Record<string, unknown>;
  if (!storageWorks()) {
    const storage = new MemoryStorage();
    define(window, 'localStorage', storage);
    define(globalThis, 'localStorage', storage);
  }
  scope['ResizeObserver'] ??= InertObserver;
  scope['IntersectionObserver'] ??= InertObserver;
  define(window, 'matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  define(HTMLCanvasElement.prototype, 'getContext', () => ({
    font: '',
    measureText: (text: string) => ({ width: text.length * 8 }),
  }));
  define(HTMLElement.prototype, 'scrollIntoView', () => {});
  define(HTMLElement.prototype, 'scrollTo', () => {});
  define(window, 'scrollTo', () => {});
  define(window, 'open', () => null);
  define(Range.prototype, 'getBoundingClientRect', () => new DOMRect());
  define(Range.prototype, 'getClientRects', () => [new DOMRect()]);
  define(document, 'elementFromPoint', () => null);
  define(document, 'elementsFromPoint', () => []);
  define(HTMLMediaElement.prototype, 'load', () => {});
  define(HTMLMediaElement.prototype, 'pause', () => {});
  let blobs = 0;
  define(URL, 'createObjectURL', () => `blob:app-test-${++blobs}`);
  define(URL, 'revokeObjectURL', () => {});
}
