import { describe, expect, it } from 'vitest';

import { planTestLegs } from '../../scripts/test-plan.mjs';

const vitestArgs = ['--bun', 'vitest', 'run'];

describe('desktop test runner legs', () => {
  it('drops the Bun leg when no Bun-side suite is left, instead of running the whole package suite', () => {
    const legs = planTestLegs({ bunFiles: [], bunArgs: ['test', '--preload', 'compat.ts'], vitestArgs });
    expect(legs.map((leg) => leg.name)).toEqual(['vitest']);
    expect(legs[0]!.args).toBe(vitestArgs);
  });

  it('runs both legs when Bun-side suites exist', () => {
    const bunArgs = ['test', '--preload', 'compat.ts', 'tests/web/a.test.ts'];
    const legs = planTestLegs({ bunFiles: ['tests/web/a.test.ts'], bunArgs, vitestArgs });
    expect(legs.map((leg) => leg.name)).toEqual(['bun', 'vitest']);
    expect(legs[0]!.args).toBe(bunArgs);
    expect(legs[1]!.args).toBe(vitestArgs);
  });
});
