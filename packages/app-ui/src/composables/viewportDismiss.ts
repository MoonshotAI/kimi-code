interface ViewportSubscribers {
  subscribers: Set<() => void>;
  notify: () => void;
}

const windows = new WeakMap<Window, ViewportSubscribers>();

export function subscribeViewportChange(subscriber: () => void, eventWindow: Window = window): () => void {
  let entry = windows.get(eventWindow);
  if (entry === undefined) {
    const subscribers = new Set<() => void>();
    const notify = (): void => { for (const listener of subscribers) listener(); };
    entry = { subscribers, notify };
    windows.set(eventWindow, entry);
    eventWindow.addEventListener('resize', notify);
  }
  entry.subscribers.add(subscriber);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size === 0) {
      eventWindow.removeEventListener('resize', entry.notify);
      windows.delete(eventWindow);
    }
  };
}
