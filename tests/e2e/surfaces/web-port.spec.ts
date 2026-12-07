import { expect, test } from '@playwright/test';

import { chooseWebPortBase, webPortBases, workerWebPorts, type PortRange } from './web-port';

const CHROMIUM_RESTRICTED_PORT = 10_080;
const BASE_VARIABLE = 'E2E_WEB_PORT_BASE';

function workerRangesFrom(base: number, workers: number): PortRange[] {
  const saved = process.env[BASE_VARIABLE];
  process.env[BASE_VARIABLE] = String(base);
  try {
    return Array.from({ length: workers }, (_, index) => workerWebPorts(index));
  } finally {
    if (saved === undefined) delete process.env[BASE_VARIABLE];
    else process.env[BASE_VARIABLE] = saved;
  }
}

test('no worker of any run gets the port Chromium refuses to open', () => {
  const covering: string[] = [];
  for (const workers of [1, 2, 3, 8, 9, 16]) {
    const bases = webPortBases(workers);
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) {
      for (const { low, high } of workerRangesFrom(base, workers)) {
        if (CHROMIUM_RESTRICTED_PORT >= low && CHROMIUM_RESTRICTED_PORT <= high) covering.push(`workers ${workers}, base ${base}: ${low}–${high}`);
      }
    }
  }
  expect(covering).toEqual([]);
});

test('skips only the starts whose ports would cover the refused port', () => {
  const single = webPortBases(1);
  expect(single).not.toContain(10_080);
  expect(single).toContain(10_070);
  expect(single).toContain(10_090);
  expect(single).toContain(10_000);
  expect(single).toContain(31_990);

  const three = webPortBases(3);
  expect(three).not.toContain(10_060);
  expect(three).not.toContain(10_080);
  expect(three).toContain(10_050);
  expect(three).toContain(10_090);
});

test('the chosen start is one of the safe starts', () => {
  const saved = process.env[BASE_VARIABLE];
  try {
    chooseWebPortBase(3);
    expect(webPortBases(3)).toContain(Number(process.env[BASE_VARIABLE]));
  } finally {
    if (saved === undefined) delete process.env[BASE_VARIABLE];
    else process.env[BASE_VARIABLE] = saved;
  }
});

test('refuses more workers than the web ports hold', () => {
  expect(() => webPortBases(2_201)).toThrow('more than the 22000');
});
