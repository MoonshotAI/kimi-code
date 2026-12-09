import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

type MetricKind = 'count' | 'ratio' | 'wallclock';

interface MetricInput {
  readonly name: string;
  readonly value: number;
  readonly unit: string;
  readonly kind: MetricKind;
  readonly baseline?: number | null;
  readonly labels?: Readonly<Record<string, string>>;
}

interface Metric extends Omit<MetricInput, 'baseline' | 'labels'> {
  readonly baseline: number | null;
  readonly labels: Readonly<Record<string, string>>;
}

export class PerfReport {
  private readonly fileStem: string;
  private readonly metrics: Metric[] = [];

  constructor(fileStem: string) {
    this.fileStem = fileStem;
  }

  add({ name, value, unit, kind, baseline = null, labels = {} }: MetricInput): void {
    this.metrics.push({ name, value, unit, kind, baseline, labels: { ...labels } });
  }

  async write(): Promise<void> {
    const rows = [
      ['metric', 'value', 'unit', 'kind', 'baseline', 'labels'],
      ...this.metrics.map((metric) => [metric.name, String(metric.value), metric.unit, metric.kind, String(metric.baseline ?? '—'), JSON.stringify(metric.labels)]),
    ];
    const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
    process.stdout.write(`\n${this.fileStem}\n${rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd()).join('\n')}\n`);
    const dir = process.env['PERF_METRICS_DIR'];
    if (dir === undefined || dir === '') return;
    const commit = process.env['GITHUB_SHA'] || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${this.fileStem}.json`), `${JSON.stringify({ schema: 1, source: 'perf', commit, platform: process.platform, metrics: this.metrics }, null, 2)}\n`);
  }
}
