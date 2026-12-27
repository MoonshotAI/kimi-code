import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Text, TuiAltScreen, TuiDomScreen, TuiMainScreen } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { TuiRendererSession } from '#/tui/tui-renderer';
import { installInputLatencyProbe, LatencyStats } from '#/tui/utils/input-latency';

describe('LatencyStats (input→render probe)', () => {
  test('empty stats render the hint line', () => {
    expect(new LatencyStats().formatLines()).toEqual([' input→render: (type something) ']);
  });

  test('records counters, percentiles, max and the worst-five window', () => {
    const s = new LatencyStats();
    for (const v of [5, 12, 8, 150, 400, 30, 1200, 60, 22, 95]) s.record(v, 't');
    expect(s.events).toBe(10);
    expect(s.last).toBe(95);
    expect(s.over100).toBe(3);
    expect(s.over300).toBe(2);
    expect(s.over1000).toBe(1);
    expect(s.max()).toBe(1200);
    expect(s.percentile(50)).toBe(30);
    expect(s.worst.map((w) => w.latency)).toEqual([1200, 400, 150, 95, 60]);
  });

  test('rolling window drops old samples', () => {
    const s = new LatencyStats();
    for (let i = 0; i < 600; i++) s.record(1, 't');
    s.record(999, 't');
    expect(s.events).toBe(601);
    expect(s.max()).toBe(999);
    expect(s.percentile(99)).toBe(1);
  });
});

const WIDTH = 100;
const HEIGHT = 6;
const HINT = ' input→render: (type something)';
const ONE_INPUT = /^ io 0ms \| p50 0 p95 0 p99 0 max 0ms \| n=1 >100:0 >300:0 >1s:0$/;
const LOG_LINE = /^\{"t":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z","latencyMs":0\}$/;

class LoggingTerminal extends VirtualTerminal {
  readonly loggedAtWrite: number[] = [];
  private readonly logPath: string;

  constructor(logPath: string) {
    super(WIDTH, HEIGHT);
    this.logPath = logPath;
  }

  override write(data: string): void {
    this.loggedAtWrite.push(logLines(this.logPath).length);
    super.write(data);
  }
}

function logLines(logPath: string): string[] {
  return existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter((line) => line !== '') : [];
}

function cells(vt: VirtualTerminal) {
  return Array.from({ length: HEIGHT }, (_, y) => Array.from({ length: WIDTH }, (_, x) => vt.getCell(x, y)));
}

function panelRows(vt: VirtualTerminal): string[] {
  return vt
    .getViewport()
    .slice(0, 2)
    .map((row) => row.slice(WIDTH - 80).trimEnd());
}

describe('input latency probe', () => {
  let logDir: string;
  let logPath: string;

  beforeEach(() => {
    logDir = mkdtempSync(join(tmpdir(), 'kimi-input-latency-'));
    logPath = join(logDir, 'nested', 'latency.log');
    vi.stubEnv('KIMI_TUI_INPUT_LATENCY_LOG', logPath);
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 2, 3, 4, 5) });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(logDir, { recursive: true, force: true });
  });

  test('logs an input before the frame that answers it is written, and shows it at the top right in the same cells on TuiAltScreen and TuiDomScreen', async () => {
    const sides = [TuiAltScreen, TuiDomScreen].map((Host) => {
      const vt = new LoggingTerminal(logPath);
      const host = Host === TuiAltScreen ? new TuiAltScreen(vt) : new TuiDomScreen(vt);
      host.setLayoutRoot(new Text('body', 0, 0));
      host.start();
      return { vt, host };
    });
    const flush = async () => {
      const flushed = Promise.all(sides.map(({ vt }) => vt.flush()));
      await vi.advanceTimersByTimeAsync(1);
      await flushed;
    };
    const frame = async () => {
      for (const { host } of sides) host.renderNow();
      await flush();
    };

    for (const { host } of sides) installInputLatencyProbe(host);
    expect(existsSync(join(logDir, 'nested'))).toBe(true);
    await frame();
    for (const { vt } of sides) expect(panelRows(vt)).toEqual([HINT, '']);

    const typed = sides.map(({ vt, host }) => {
      const logged = logLines(logPath).length + 1;
      vt.sendInput('a');
      const writes = vt.loggedAtWrite.length;
      host.renderNow();
      return { vt, logged, writes };
    });
    await flush();
    await frame();
    for (const { vt, logged, writes } of typed) {
      expect(vt.loggedAtWrite.slice(writes).filter((count) => count < logged)).toEqual([]);
      expect(panelRows(vt)[0]).toMatch(ONE_INPUT);
      expect(panelRows(vt)[1]).toMatch(/^ worst: 0ms@03:04:05\.\d{3}$/);
    }
    const [alt, dom] = sides;
    expect(cells(dom!.vt)).toEqual(cells(alt!.vt));
    expect(logLines(logPath)).toHaveLength(2);
    for (const line of logLines(logPath)) expect(line).toMatch(LOG_LINE);
    for (const { host } of sides) host.stop();
  });

  test('moves to the screen the user switches to, and keeps counting there', async () => {
    const vt = new VirtualTerminal(WIDTH, HEIGHT);
    const session = new TuiRendererSession({ terminal: vt, initialMode: 'regular', copyOnSelect: true, tuiDom: true });
    const frame = async () => {
      session.ui.renderNow();
      const flushed = vt.flush();
      await vi.advanceTimersByTimeAsync(1);
      await flushed;
    };
    const type = async (key: string) => {
      vt.sendInput(key);
      await frame();
      await frame();
    };
    const switchTo = (mode: 'regular' | 'fullscreen') =>
      session.switchMode(mode, {
        copyOnSelect: true,
        onBeforeStart: () => {
          session.ui.addChild(new Text('body', 0, 0));
          probe.mount(session.ui);
        },
      });
    const probe = installInputLatencyProbe(session.ui);
    session.ui.addChild(new Text('body', 0, 0));
    session.ui.start();
    await type('a');
    expect(session.ui).toBeInstanceOf(TuiMainScreen);
    expect(panelRows(vt)[0]).toMatch(/ n=1 /);

    expect(switchTo('fullscreen')).toEqual({ status: 'switched', from: 'regular', to: 'fullscreen' });
    expect(session.ui).toBeInstanceOf(TuiDomScreen);
    expect(session.ui.hasOverlay()).toBe(false);
    await type('b');
    expect(panelRows(vt)[0]).toMatch(/ n=2 /);

    expect(switchTo('regular')).toEqual({ status: 'switched', from: 'fullscreen', to: 'regular' });
    expect(session.ui.hasOverlay()).toBe(true);
    await type('c');
    expect(panelRows(vt)[0]).toMatch(/ n=3 /);
    expect(vt.getViewport().filter((row) => row.includes(' io '))).toHaveLength(1);
    session.ui.stop();
  });
});
