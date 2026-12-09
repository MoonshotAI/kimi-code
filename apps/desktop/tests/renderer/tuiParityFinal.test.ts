import { describe, expect, it } from 'vitest';

import { buildLedger } from './tuiParityLedger';

describe('TUI parity final gate', () => {
  it('has no todo entries', () => {
    expect(buildLedger().filter((entry) => entry.status === 'todo')).toEqual([]);
  });
});
