const CLOCK_TIME = /^\d\d:\d\d$/;

export function clockTime(at: number): string {
  const time = new Date(at);
  return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
}

export function showsClockTime(shown: string): boolean {
  return CLOCK_TIME.test(shown);
}

export function sentAtMatches(shown: string, from: number, to: number): boolean {
  for (let at = from - 60_000; at <= to + 60_000; at += 30_000) if (clockTime(at) === shown) return true;
  return clockTime(to + 60_000) === shown;
}
