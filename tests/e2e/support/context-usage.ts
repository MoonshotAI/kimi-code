import type { ModelRequest } from '@moonshot-ai/testkit/model';

export interface ShownUsage {
  readonly used: string;
  readonly max: string;
  readonly percent: number;
}

const FIGURE = /^(\d+(?:\.(\d+))?)([kKM]?)$/;
const UNITS: Readonly<Record<string, readonly number[]>> = { '': [1], k: [1000, 1024], K: [1000, 1024], M: [1_000_000, 1024 * 1024] };

export function reportedContext(request: ModelRequest | undefined): number {
  const usage = request?.usage;
  if (!usage) throw new Error(`reportedContext() needs a request the fake model answered with usage, but ${request === undefined ? 'there is no such request' : `request #${request.index} reported none`}.`);
  return usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
}

export function figureMatches(shown: string, tokens: number): boolean {
  const match = FIGURE.exec(shown.trim());
  if (!match) return false;
  const value = Number(match[1]);
  const step = 10 ** -(match[2]?.length ?? 0);
  return (UNITS[match[3] ?? ''] ?? []).some((unit) => {
    const half = match[3] === '' ? 0 : (step / 2) * unit;
    return Math.abs(value * unit - tokens) <= half + 1e-9;
  });
}

export function figureValue(shown: string): number | undefined {
  const match = FIGURE.exec(shown.trim());
  if (!match) return undefined;
  return Number(match[1]) * (UNITS[match[3] ?? '']?.[0] ?? Number.NaN);
}

export function usageMismatch(shown: ShownUsage, tokens: number, window: number): string | undefined {
  if (!figureMatches(shown.used, tokens)) return `it shows ${shown.used} used instead of ${tokens} tokens`;
  if (!figureMatches(shown.max, window)) return `it shows the window as ${JSON.stringify(shown.max)} instead of the ${window} tokens the model is configured with`;
  const exact = (tokens / window) * 100;
  const low = Math.floor(exact * (1000 / 1024));
  const high = Math.ceil(exact * (1024 / 1000));
  if (shown.percent < low || shown.percent > high) return `it shows ${shown.percent}% although ${shown.used} of ${shown.max} is about ${exact.toFixed(1)}%`;
  return undefined;
}

export function describeUsage(shown: ShownUsage | undefined): string {
  return shown === undefined ? 'no context usage' : `${shown.used} of ${shown.max} (${shown.percent}%)`;
}
