import type { AppProjectDailyUsage } from '@moonshot-ai/app-core/api';

export const KINDS = ['input', 'output', 'cacheCreation', 'cacheRead'] as const;
export type Kind = (typeof KINDS)[number];

export interface ChartDay {
  readonly key: string;
  readonly date: Date;
  readonly tokens: Readonly<Record<Kind, number>>;
  readonly total: number;
  readonly inProject: boolean;
  shownTotal(kinds: readonly Kind[]): number;
}

export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function chartDays(days: AppProjectDailyUsage['days'], count: number, now: Date): ChartDay[] {
  const byKey = new Map(days.map((day) => [day.date, day]));
  const first = days[0]?.date;
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (count - 1 - index));
    const key = dayKey(date);
    const found = byKey.get(key);
    const tokens = {
      input: found?.input ?? 0,
      output: found?.output ?? 0,
      cacheCreation: found?.cacheCreation ?? 0,
      cacheRead: found?.cacheRead ?? 0,
    };
    return {
      key,
      date,
      tokens,
      total: tokens.input + tokens.output + tokens.cacheCreation + tokens.cacheRead,
      inProject: first !== undefined && key >= first,
      shownTotal: (kinds) => kinds.reduce((sum, kind) => sum + tokens[kind], 0),
    };
  });
}

export function chartScale(max: number): { top: number; ticks: number[] } {
  if (max <= 0) return { top: 1, ticks: [] };
  const rough = max / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((value) => value >= rough) ?? 10 * power;
  const top = step * Math.ceil(max / step);
  const ticks: number[] = [];
  for (let tick = step; tick <= top + step / 1000; tick += step) ticks.push(Math.round(tick));
  return { top, ticks };
}

export function shortCount(n: number): string {
  const trim = (value: number) => String(Number(value.toFixed(1)));
  if (n >= 1e6) return `${trim(n / 1e6)}M`;
  if (n >= 1e3) return `${trim(n / 1e3)}K`;
  return String(Math.round(n));
}

export function labelStep(count: number, width: number, labelWidth: number): number {
  const steps = count <= 7 ? [1, 2, 7] : [7, 14, count];
  if (width <= 0) return steps[0]!;
  return steps.find((step) => Math.ceil(count / step) * labelWidth <= width) ?? steps.at(-1)!;
}
