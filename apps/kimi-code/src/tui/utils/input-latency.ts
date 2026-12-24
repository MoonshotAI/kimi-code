import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { TuiDomScreen, type Component, type OverlayHandle, type TUI } from '@moonshot-ai/pi-tui';
import { Popover, TextBlock } from '@moonshot-ai/pi-tui/dom';

const MAX_SAMPLES = 500;
const PANEL_WIDTH = 80;

export interface LatencySample {
  latency: number;
  at: string;
}

export class LatencyStats {
  last = 0;
  events = 0;
  over100 = 0;
  over300 = 0;
  over1000 = 0;
  readonly worst: LatencySample[] = [];
  private readonly samples: number[] = [];

  record(latency: number, at: string): void {
    this.last = latency;
    this.events++;
    if (latency > 100) this.over100++;
    if (latency > 300) this.over300++;
    if (latency > 1000) this.over1000++;
    this.samples.push(latency);
    if (this.samples.length > MAX_SAMPLES) this.samples.shift();
    const smallestKept = this.worst[this.worst.length - 1]?.latency ?? -1;
    if (this.worst.length < 5 || latency >= smallestKept) {
      this.worst.push({ latency, at });
      this.worst.sort((a, b) => b.latency - a.latency);
      if (this.worst.length > 5) this.worst.length = 5;
    }
  }

  percentile(p: number): number {
    if (this.samples.length === 0) return 0;
    const sorted = [...this.samples].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
  }

  max(): number {
    return this.samples.length === 0 ? 0 : Math.max(...this.samples);
  }

  formatLines(): string[] {
    if (this.events === 0) return [' input→render: (type something) '];
    const head =
      ` io ${this.last.toFixed(0)}ms | p50 ${this.percentile(50).toFixed(0)} p95 ${this.percentile(95).toFixed(0)}` +
      ` p99 ${this.percentile(99).toFixed(0)} max ${this.max().toFixed(0)}ms | n=${this.events}` +
      ` >100:${this.over100} >300:${this.over300} >1s:${this.over1000} `;
    const worstLine = ` worst: ${this.worst.map((w) => `${w.latency.toFixed(0)}ms@${w.at}`).join('  ')} `;
    return [head, worstLine];
  }
}

export class InputLatencyProbe {
  private readonly stats = new LatencyStats();
  private readonly pending: number[] = [];
  private readonly logPath = process.env['KIMI_TUI_INPUT_LATENCY_LOG'];
  private readonly overlay: Component = {
    invalidate: () => {},
    render: () => {
      this.record();
      return this.stats.formatLines();
    },
  };
  private overlayHandle: OverlayHandle | undefined;
  private disposePanel: (() => void) | undefined;

  constructor(tui: TUI) {
    if (this.logPath) mkdirSync(path.dirname(this.logPath), { recursive: true });
    tui.addInputListener(() => {
      this.pending.push(performance.now());
      return undefined;
    });
  }

  mount(tui: TUI): void {
    this.disposePanel?.();
    this.disposePanel = undefined;
    if (tui instanceof TuiDomScreen) {
      this.overlayHandle?.hide();
      this.overlayHandle = undefined;
      this.disposePanel = this.showPanel(tui);
    } else {
      this.overlayHandle ??= tui.showOverlay(this.overlay, { nonCapturing: true, anchor: 'top-right', margin: 0 });
    }
  }

  private showPanel(host: TuiDomScreen): () => void {
    const text = new TextBlock(this.stats.formatLines().join('\n'));
    text.style.textWrap = 'nowrap';
    const panel = new Popover();
    Object.assign(panel.style, { top: 0, right: 0, width: PANEL_WIDTH });
    panel.append(text);
    host.document.root.append(panel);
    panel.show();
    const disposeEffect = host.addLayoutEffect(() => {
      if (!this.record()) return;
      queueMicrotask(() => {
        text.textContent = this.stats.formatLines().join('\n');
      });
    });
    return () => {
      disposeEffect();
      panel.remove();
    };
  }

  private record(): boolean {
    if (this.pending.length === 0) return false;
    const now = performance.now();
    const at = new Date().toISOString().slice(11, 23);
    for (const t of this.pending.splice(0)) {
      const latency = now - t;
      this.stats.record(latency, at);
      if (this.logPath) appendFileSync(this.logPath, `${JSON.stringify({ t: new Date().toISOString(), latencyMs: Math.round(latency) })}\n`);
    }
    return true;
  }
}

export function installInputLatencyProbe(tui: TUI): InputLatencyProbe {
  const probe = new InputLatencyProbe(tui);
  probe.mount(tui);
  return probe;
}
