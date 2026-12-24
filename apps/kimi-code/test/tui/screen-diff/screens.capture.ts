import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { checkCellReads, playScenario, SCENARIOS, WIDTHS, type Cell, type Host } from './scenarios';

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native'),
}));
vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

const out = process.env['SCREEN_DIFF_OUT'];
const hosts = (process.env['SCREEN_DIFF_HOSTS'] ?? 'main,alt').split(',') as Host[];
const only = process.env['SCREEN_DIFF_SCENARIO'];

const rows: string[] = [];
const rowIds = new Map<string, number>();
const frames: Record<string, number[]> = {};

function encodeRow(row: readonly Cell[]): number {
  let end = row.length;
  while (
    end > 0 &&
    row[end - 1]!.chars === ' ' &&
    row[end - 1]!.width === 1 &&
    row[end - 1]!.style === ''
  )
    end--;
  const cells = row.slice(0, end);
  const runs: [string, number][] = [];
  for (const cell of cells) {
    const last = runs.at(-1);
    if (last?.[0] === cell.style) last[1]++;
    else runs.push([cell.style, 1]);
  }
  const text = JSON.stringify([
    cells.map((cell) => cell.chars),
    cells.map((cell) => cell.width).join(''),
    runs,
  ]);
  let id = rowIds.get(text);
  if (id === undefined) {
    id = rows.push(text) - 1;
    rowIds.set(text, id);
  }
  return id;
}

beforeAll(checkCellReads);

for (const scenario of SCENARIOS.filter((item) => only === undefined || item.name === only)) {
  for (const host of hosts) {
    for (const width of WIDTHS) {
      it(`${scenario.name} | ${host} | ${width}`, async () => {
        const seen = new Map<string, number>();
        await playScenario(scenario, {
          host,
          columns: width,
          onCheckpoint: (label, screen) => {
            const count = (seen.get(label) ?? 0) + 1;
            seen.set(label, count);
            const key = `${scenario.name} | ${host} | ${width} | ${count === 1 ? label : `${label} #${count}`}`;
            frames[key] = screen.cells().map(encodeRow);
          },
        });
        expect(seen.size).toBeGreaterThan(0);
      });
    }
  }
}

afterAll(() => {
  if (out !== undefined) writeFileSync(out, gzipSync(JSON.stringify({ rows, frames })));
});
