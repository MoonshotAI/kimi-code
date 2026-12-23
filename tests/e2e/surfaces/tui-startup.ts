import { readFile } from 'node:fs/promises';

const shellStages = new Set([
  'entered', 'console-loaded', 'forms-loaded', 'waiting-for-clipboard', 'clipboard-acquired',
  'setting-image', 'image-set', 'reading-console', 'starting-cli', 'cli-started',
]);

const cliStages = new Set([
  'main:enter', 'preflight:begin', 'preflight:end', 'runShell:begin', 'harness:created', 'config:loaded',
  'tui.start:begin', 'tui:start', 'trustPrompt:begin', 'trustPrompt:end', 'initMainTui:begin',
  'initMainTui:end', 'eventLoop:started', 'finishStartup:begin', 'finishStartup:end', 'tui.start:end',
]);

const driverStages = ['first PTY output', 'first nonblank screen', 'editor and model ready'] as const;
type DriverStage = (typeof driverStages)[number];

export class WindowsStartup {
  private readonly start = Date.now();
  private readonly observed = new Map<DriverStage, number>();

  constructor(readonly shellLog: string, readonly cliLog: string) {}

  mark(stage: DriverStage): void {
    if (!this.observed.has(stage)) this.observed.set(stage, Date.now());
  }

  async describe(): Promise<string> {
    const [shell = '', cli = ''] = await Promise.all([this.shellLog, this.cliLog].map(file => readFile(file, 'utf8').catch(() => '')));
    const events = [];
    const missing = [];
    for (const line of shell.split(/\r?\n/)) {
      const match = /^(\d{13}) (\S+)$/.exec(line);
      if (match && shellStages.has(match[2]!)) events.push({ at: Number(match[1]), label: `PowerShell ${match[2]}` });
    }
    if (!events.length) missing.push('PowerShell trace');
    const [header = '', ...lines] = cli.split(/\r?\n/);
    const first = Date.parse(/^--- (\S+) pid=\d+ ---$/.exec(header)?.[1] ?? '');
    let origin: number | undefined;
    if (Number.isFinite(first)) {
      for (const line of lines) {
        if (line.startsWith('---')) break;
        const match = /^\s*(\d+)ms (\S+)$/.exec(line);
        if (!match || !cliStages.has(match[2]!)) continue;
        const elapsed = Number(match[1]);
        origin ??= first - elapsed;
        events.push({ at: origin + elapsed, label: `CLI ${match[2]}` });
      }
    }
    if (origin === undefined) missing.push('CLI trace');
    for (const stage of driverStages) {
      const at = this.observed.get(stage);
      if (at === undefined) missing.push(stage);
      else events.push({ at, label: `driver ${stage}` });
    }
    return [
      'Windows TUI startup (ms from PowerShell launch, CLI anchored at its first trace write)',
      ...events.toSorted((a, b) => a.at - b.at).map(({ at, label }) => `${at - this.start}ms ${label}`),
      ...(missing.length ? [`Not observed: ${missing.join(', ')}`] : []),
    ].join('\n');
  }
}
