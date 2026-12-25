import type { CDPSession, Page } from '@playwright/test';

export interface Script {
  readonly invoker: string;
  readonly url: string;
  readonly name: string;
  readonly at: number;
  readonly ms: number;
  readonly forcedLayoutMs: number;
}

export interface Recording {
  readonly elapsed: number;
  readonly gaps: readonly number[];
  readonly echoes: readonly number[];
  readonly keys: number;
  readonly wheels: number;
  readonly travelled: number;
  readonly changes: readonly number[];
  readonly events: readonly { name: string; delay: number; handling: number; total: number }[];
  readonly slowFrames: readonly { ms: number; blockingMs: number; layoutMs: number; scripts: readonly Script[] }[];
  readonly hidden: boolean;
}

export interface Injection {
  readonly on: 'key' | 'frame';
  readonly ms: number;
}

export async function record(page: Page, text: string, injection?: Injection) {
  const handle = await page.evaluateHandle(({ expected, inject }) => {
    const scroller = document.querySelector<HTMLElement>('.panes.chat-scroll');
    const editor = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
    if (!scroller || !editor) throw new Error('No conversation on screen');
    const started = performance.now();
    const gaps: number[] = [];
    const echoes: number[] = [];
    const pressed: number[] = [];
    const changes: number[] = [];
    const events: { name: string; delay: number; handling: number; total: number }[] = [];
    const slowFrames: { ms: number; blockingMs: number; layoutMs: number; scripts: Script[] }[] = [];
    type Script = { invoker: string; url: string; name: string; at: number; ms: number; forcedLayoutMs: number };
    let wheels = 0;
    let travelled = 0;
    let top = scroller.scrollTop;
    let changed = false;
    let hidden = document.hidden;
    let shown = 0;
    let last = started;
    const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };
    const mutations = new MutationObserver(() => { changed = true; });
    mutations.observe(scroller, { childList: true, subtree: true, characterData: true });
    const timings = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.startTime < started) continue;
        if (entry.entryType === 'event') {
          const event = entry as PerformanceEventTiming;
          if (/^(?:keydown|keypress|input|wheel)$/.test(event.name)) {
            events.push({ name: event.name, delay: event.processingStart - event.startTime, handling: event.processingEnd - event.processingStart, total: event.duration });
          }
          continue;
        }
        const frame = entry as PerformanceEntry & {
          blockingDuration: number; styleAndLayoutStart: number;
          scripts: { invoker: string; sourceURL: string; sourceFunctionName: string; sourceCharPosition: number; duration: number; forcedStyleAndLayoutDuration: number }[];
        };
        slowFrames.push({
          ms: frame.duration, blockingMs: frame.blockingDuration,
          layoutMs: frame.styleAndLayoutStart ? frame.startTime + frame.duration - frame.styleAndLayoutStart : 0,
          scripts: frame.scripts.map(s => ({ invoker: s.invoker, url: s.sourceURL.split('/').at(-1) ?? '', name: s.sourceFunctionName, at: s.sourceCharPosition, ms: s.duration, forcedLayoutMs: s.forcedStyleAndLayoutDuration })),
        });
      }
    });
    timings.observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    timings.observe({ type: 'long-animation-frame' });
    const onKey = (event: KeyboardEvent) => {
      if (event.key.length !== 1) return;
      pressed.push(event.timeStamp);
      if (inject?.on === 'key') busy(inject.ms);
    };
    const onWheel = () => { wheels++; };
    const onHide = () => { hidden ||= document.hidden; };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onHide);
    const timer = inject?.on === 'frame' ? setInterval(() => busy(inject.ms), 500) : undefined;
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }: MessageEvent<number>) => {
      const now = performance.now();
      while (echoes.length < data) echoes.push(now - pressed[echoes.length]!);
    };
    const frame = () => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
      if (changed) { changes.push(now - started); changed = false; }
      travelled += Math.abs(scroller.scrollTop - top);
      top = scroller.scrollTop;
      if (shown < pressed.length) {
        const value = editor.textContent ?? '';
        let next = shown;
        while (next < pressed.length && value.startsWith(expected.slice(0, next + 1))) next++;
        if (next > shown) { shown = next; channel.port2.postMessage(shown); }
      }
      token = requestAnimationFrame(frame);
    };
    let token = requestAnimationFrame(now => { last = now; token = requestAnimationFrame(frame); });
    return async () => {
      const elapsed = performance.now() - started;
      await new Promise(resolve => setTimeout(resolve, 200));
      cancelAnimationFrame(token);
      clearInterval(timer);
      mutations.disconnect();
      timings.disconnect();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('wheel', onWheel, true);
      document.removeEventListener('visibilitychange', onHide);
      return { elapsed, gaps: gaps.slice(1), echoes, keys: pressed.length, wheels, travelled, changes, events, slowFrames, hidden };
    };
  }, { expected: text, inject: injection });
  return async (): Promise<Recording> => {
    const result = await handle.evaluate(stop => stop());
    await handle.dispose();
    return result;
  };
}

const counters = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount', 'Nodes', 'JSHeapUsedSize'];

export async function usage(devtools: CDPSession) {
  const { metrics } = await devtools.send('Performance.getMetrics');
  return Object.fromEntries(metrics.filter(row => counters.includes(row.name)).map(row => [row.name, row.value]));
}

const rank = (sorted: readonly number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

export function summarize(sample: Recording, before: Record<string, number>, after: Record<string, number>) {
  const gaps = sample.gaps.toSorted((a, b) => a - b);
  const echoes = sample.echoes.toSorted((a, b) => a - b);
  const quiet = sample.changes.slice(1).map((at, i) => at - sample.changes[i]!).toSorted((a, b) => a - b);
  const spent = (name: string) => (after[name]! - before[name]!) * 1000;
  return {
    frames: gaps.length, frameP50: rank(gaps, 0.5), frameP95: rank(gaps, 0.95), frameMax: gaps.at(-1) ?? 0,
    over33: gaps.filter(gap => gap > 33.4).length, over50: gaps.filter(gap => gap > 50).length,
    echoP50: rank(echoes, 0.5), echoP95: rank(echoes, 0.95), echoMax: echoes.at(-1) ?? 0,
    updates: sample.changes.length, updateGapMax: quiet.at(-1) ?? 0,
    busy: spent('TaskDuration') / sample.elapsed, scriptMs: spent('ScriptDuration'), layoutMs: spent('LayoutDuration'), styleMs: spent('RecalcStyleDuration'),
    layouts: after['LayoutCount']! - before['LayoutCount']!, styles: after['RecalcStyleCount']! - before['RecalcStyleCount']!,
    nodes: after['Nodes']!, heapMb: after['JSHeapUsedSize']! / 1e6,
    elapsed: sample.elapsed, travelled: sample.travelled, keys: sample.keys, wheels: sample.wheels, slowFrames: sample.slowFrames.length,
  };
}
