export interface SpecInterfaceTestCase {
  readonly kind: 'heterogeneous' | 'invalid';
}

export function hasCoreInterfaceTests(cases: readonly SpecInterfaceTestCase[]): boolean {
  const heterogeneous = cases.filter((testCase) => testCase.kind === 'heterogeneous').length;
  const invalid = cases.filter((testCase) => testCase.kind === 'invalid').length;
  return heterogeneous >= 2 && invalid >= 1;
}

export function tokenRatio(outputTokens: number, edgeCases: number): number {
  if (!Number.isFinite(outputTokens) || !Number.isFinite(edgeCases) || edgeCases <= 0) return 0;
  return outputTokens / (edgeCases * 40);
}

export function tokenWarning(ratio: number): boolean {
  return ratio < 0.5;
}

export function shouldRetryForTokenRatio(ratio: number): boolean {
  return tokenWarning(ratio);
}
