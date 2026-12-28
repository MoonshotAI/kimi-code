import { describe, expect, it } from 'vitest';

import { median, ratio, reopenGrowthStats } from './support/perf-stats';

describe('perf-stats', () => {
  it('computes medians without mutating input and rejects invalid arrays', () => {
    const samples = [30, 10, 20];
    expect(median([42])).toBe(42);
    expect(median(samples)).toBe(20);
    expect(samples).toEqual([30, 10, 20]);
    expect(median([10, 40, 20, 30])).toBe(25);
    expect(() => median([])).toThrow('at least one value');
    expect(() => median([1, Number.NaN])).toThrow('finite values');
    expect(() => median([1, Number.POSITIVE_INFINITY])).toThrow('finite values');
    expect(() => median([1, Number.NEGATIVE_INFINITY])).toThrow('finite values');
  });

  it('computes ratios and rejects non-finite values or non-positive baselines', () => {
    expect(ratio(0, 4)).toBe(0);
    expect(ratio(6, 4)).toBe(1.5);
    expect(() => ratio(1, 0)).toThrow('positive baseline');
    expect(() => ratio(1, -2)).toThrow('positive baseline');
    expect(() => ratio(Number.NaN, 1)).toThrow('finite values');
    expect(() => ratio(1, Number.POSITIVE_INFINITY)).toThrow('finite values');
  });

  it('prevents asynchronous multi-round jitter from deflating the half-session denominator and is permutation-invariant', () => {
    const tiny = [37, 37, 37, 37, 37, 37, 37, 37, 90, 90, 90, 90];
    const half = [120, 120, 120, 120, 155, 155, 155, 155, 155, 155, 155, 155];
    const full = [270, 270, 270, 270, 270, 270, 270, 270, 270, 270, 270, 270];

    const pairedHalfCost = median(half.map((value, round) => value - tiny[round]!));
    const pairedFullCost = median(full.map((value, round) => value - tiny[round]!));
    const pairedGrowth = ratio(pairedFullCost / 399, pairedHalfCost / 199);
    expect(pairedGrowth).toBeGreaterThan(1.24);

    const stats = reopenGrowthStats({ tiny, half, full, turns: 400, noiseFloor: 0.25 });
    expect(stats.tiny).toBe(37);
    expect(stats.half).toBe(155);
    expect(stats.full).toBe(270);
    expect(stats.halfCost).toBe(118);
    expect(stats.effectiveHalfCost).toBe(118);
    expect(stats.fullCost).toBe(233);
    expect(stats.growth).toBeCloseTo((233 / 399) / (118 / 199), 10);
    expect(stats.growth).toBeLessThan(1);

    const shuffled = reopenGrowthStats({
      tiny: tiny.toReversed(),
      half,
      full,
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(shuffled).toEqual(stats);
  });

  it('stays near 1 for linear reopen cost and exceeds 1.24 for quadratic reopen cost', () => {
    const linear = reopenGrowthStats({
      tiny: Array.from({ length: 12 }, () => 30 + 0.5),
      half: Array.from({ length: 12 }, () => 30 + 200 * 0.5),
      full: Array.from({ length: 12 }, () => 30 + 400 * 0.5),
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(linear.growth).toBeCloseTo(1, 10);

    const quadratic = reopenGrowthStats({
      tiny: Array.from({ length: 12 }, () => 30 + 0.005 * 1),
      half: Array.from({ length: 12 }, () => 30 + 0.005 * 200 * 200),
      full: Array.from({ length: 12 }, () => 30 + 0.005 * 400 * 400),
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(quadratic.growth).toBeGreaterThan(1.9);
    expect(quadratic.growth).toBeGreaterThan(1.24);
  });

  it('clamps non-positive half cost to the noise floor and negative full cost to zero growth', () => {
    const flatHalf = reopenGrowthStats({
      tiny: [40, 40, 40],
      half: [39, 40, 41],
      full: [42, 42, 42],
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(flatHalf.halfCost).toBe(0);
    expect(flatHalf.effectiveHalfCost).toBe(10);
    expect(flatHalf.fullCost).toBe(2);
    expect(flatHalf.growth).toBeCloseTo((2 / 399) / (10 / 199), 10);

    const negativeHalf = reopenGrowthStats({
      tiny: [40, 40, 40],
      half: [32, 32, 32],
      full: [50, 50, 50],
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(negativeHalf.halfCost).toBe(-8);
    expect(negativeHalf.effectiveHalfCost).toBe(10);
    expect(negativeHalf.growth).toBeCloseTo((10 / 399) / (10 / 199), 10);

    const negativeFull = reopenGrowthStats({
      tiny: [40, 40, 40],
      half: [35, 35, 35],
      full: [30, 30, 30],
      turns: 400,
      noiseFloor: 0.25,
    });
    expect(negativeFull.fullCost).toBe(-10);
    expect(negativeFull.effectiveHalfCost).toBe(10);
    expect(negativeFull.growth).toBe(0);

    const minTurns = reopenGrowthStats({
      tiny: [10],
      half: [20],
      full: [40],
      turns: 4,
      noiseFloor: 0.25,
    });
    expect(minTurns.growth).toBeCloseTo(1, 10);
  });

  it.each([
    { label: 'turns = 2', input: { tiny: [10], half: [20], full: [40], turns: 2, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = 3', input: { tiny: [10], half: [20], full: [40], turns: 3, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = 5', input: { tiny: [10], half: [20], full: [40], turns: 5, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = 4.5', input: { tiny: [10], half: [20], full: [40], turns: 4.5, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = MAX_SAFE_INTEGER + 1', input: { tiny: [10], half: [20], full: [40], turns: Number.MAX_SAFE_INTEGER + 1, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = NaN', input: { tiny: [10], half: [20], full: [40], turns: Number.NaN, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'turns = Infinity', input: { tiny: [10], half: [20], full: [40], turns: Number.POSITIVE_INFINITY, noiseFloor: 0.25 }, match: 'even safe integer' },
    { label: 'noiseFloor = 0', input: { tiny: [10], half: [20], full: [40], turns: 400, noiseFloor: 0 }, match: 'positive finite noiseFloor' },
    { label: 'noiseFloor = -0.25', input: { tiny: [10], half: [20], full: [40], turns: 400, noiseFloor: -0.25 }, match: 'positive finite noiseFloor' },
    { label: 'noiseFloor = NaN', input: { tiny: [10], half: [20], full: [40], turns: 400, noiseFloor: Number.NaN }, match: 'positive finite noiseFloor' },
    { label: 'noiseFloor = Infinity', input: { tiny: [10], half: [20], full: [40], turns: 400, noiseFloor: Number.POSITIVE_INFINITY }, match: 'positive finite noiseFloor' },
    { label: 'empty tiny', input: { tiny: [], half: [20], full: [40], turns: 400, noiseFloor: 0.25 }, match: 'at least one tiny' },
    { label: 'zero tiny', input: { tiny: [0], half: [20], full: [40], turns: 400, noiseFloor: 0.25 }, match: 'positive finite tiny' },
    { label: 'negative tiny', input: { tiny: [-10], half: [20], full: [40], turns: 400, noiseFloor: 0.25 }, match: 'positive finite tiny' },
    { label: 'NaN half', input: { tiny: [10], half: [Number.NaN], full: [40], turns: 400, noiseFloor: 0.25 }, match: 'positive finite half' },
    { label: 'Infinity full', input: { tiny: [10], half: [20], full: [Number.POSITIVE_INFINITY], turns: 400, noiseFloor: 0.25 }, match: 'positive finite full' },
    { label: 'mismatched lengths', input: { tiny: [10], half: [20, 21], full: [40, 41], turns: 400, noiseFloor: 0.25 }, match: 'equal sample counts' },
  ])('rejects invalid reopenGrowthStats input ($label)', ({ input, match }) => {
    expect(() => reopenGrowthStats(input)).toThrow(match);
  });
});
