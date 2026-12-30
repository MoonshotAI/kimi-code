export interface ThreadBrowserReport {
  browserId: string;
  url?: string;
  control: 'thread' | 'user';
}

export interface ThreadBrowserPage extends ThreadBrowserReport {
  sessionId: string;
  threadId: string;
}

export interface ReportedThreadBrowser {
  sessionId: string;
  threadId: string;
  browserId: string;
}

const REPORT_DELAY_MS = 500;

export function reportedPageUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? `${url.origin}${url.pathname}` : undefined;
  } catch {
    return undefined;
  }
}

export function createThreadBrowserReporter(send: (sessionId: string, threadId: string, report: ThreadBrowserReport | null) => Promise<unknown>) {
  const sent = new Map<string, string>();
  const wanted = new Map<string, { sessionId: string; threadId: string; report: ThreadBrowserReport | null }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function flush(key: string): void {
    timers.delete(key);
    const next = wanted.get(key);
    if (next === undefined) return;
    const value = JSON.stringify(next.report);
    if (sent.get(key) === value) return;
    sent.set(key, value);
    void send(next.sessionId, next.threadId, next.report).catch(() => { if (sent.get(key) === value) sent.delete(key); });
  }

  return {
    update(pages: readonly ThreadBrowserPage[], known: readonly ReportedThreadBrowser[]): void {
      const next = new Map<string, { sessionId: string; threadId: string; report: ThreadBrowserReport | null }>();
      for (const { sessionId, threadId, ...report } of pages) next.set(`${sessionId}\0${threadId}`, { sessionId, threadId, report });
      for (const [key, { sessionId, threadId, report }] of wanted) {
        if (!next.has(key) && report !== null) next.set(key, { sessionId, threadId, report: null });
      }
      for (const { sessionId, threadId } of known) {
        const key = `${sessionId}\0${threadId}`;
        if (!next.has(key) && !wanted.has(key)) next.set(key, { sessionId, threadId, report: null });
      }
      for (const [key, item] of next) {
        const current = wanted.get(key);
        if (current !== undefined && JSON.stringify(current.report) === JSON.stringify(item.report)) continue;
        wanted.set(key, item);
        if (!timers.has(key)) timers.set(key, setTimeout(() => flush(key), REPORT_DELAY_MS));
      }
    },
    dispose(): void {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
