export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median needs at least one value');
  if (!values.every(Number.isFinite)) throw new Error('median needs finite values');
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

export function ratio(value: number, baseline: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline <= 0) {
    throw new Error(`ratio needs finite values and a positive baseline, got ${value} / ${baseline}`);
  }
  return value / baseline;
}

export interface ReopenGrowthInput {
  readonly tiny: readonly number[];
  readonly half: readonly number[];
  readonly full: readonly number[];
  readonly turns: number;
  readonly noiseFloor: number;
}

export interface ReopenGrowthSummary {
  readonly tiny: number;
  readonly half: number;
  readonly full: number;
  readonly halfCost: number;
  readonly effectiveHalfCost: number;
  readonly fullCost: number;
  readonly growth: number;
}

function assertPositiveDurations(name: string, values: readonly number[]): void {
  if (values.length === 0) throw new Error(`reopenGrowthStats needs at least one ${name} sample`);
  if (!values.every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error(`reopenGrowthStats needs positive finite ${name} samples`);
  }
}

export function reopenGrowthStats(input: ReopenGrowthInput): ReopenGrowthSummary {
  const { tiny: tinySamples, half: halfSamples, full: fullSamples, turns, noiseFloor } = input;
  if (!Number.isSafeInteger(turns) || turns < 4 || turns % 2 !== 0) {
    throw new Error(`reopenGrowthStats needs an even safe integer turns >= 4, got ${turns}`);
  }
  if (!Number.isFinite(noiseFloor) || noiseFloor <= 0) {
    throw new Error(`reopenGrowthStats needs a positive finite noiseFloor, got ${noiseFloor}`);
  }
  assertPositiveDurations('tiny', tinySamples);
  assertPositiveDurations('half', halfSamples);
  assertPositiveDurations('full', fullSamples);
  if (tinySamples.length !== halfSamples.length || halfSamples.length !== fullSamples.length) {
    throw new Error(
      `reopenGrowthStats needs equal sample counts, got tiny=${tinySamples.length}, half=${halfSamples.length}, full=${fullSamples.length}`,
    );
  }
  const tiny = median(tinySamples);
  const half = median(halfSamples);
  const full = median(fullSamples);
  const halfCost = half - tiny;
  const effectiveHalfCost = Math.max(halfCost, noiseFloor * tiny);
  const fullCost = full - tiny;
  const growth = ratio(Math.max(0, fullCost) / (turns - 1), effectiveHalfCost / (turns / 2 - 1));
  return { tiny, half, full, halfCost, effectiveHalfCost, fullCost, growth };
}
