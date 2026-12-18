import { expect, onTestFinished } from 'vitest';

interface Report {
  readonly operation: string;
  readonly error: unknown;
}

export function checkReportedFailures() {
  const actual: Report[] = [];
  const expected: Report[] = [];
  onTestFinished(() => {
    expect(actual, 'Unexpected or missing operation failures').toEqual(expected);
    expected.forEach(({ operation, error }, index) => {
      expect(actual[index]?.error, `${operation} reported a different error at position ${index + 1}`).toBe(error);
    });
  });
  return {
    report: (operation: string, error: unknown) => {
      actual.push({ operation, error });
    },
    expectFailure: (operation: string, error: unknown) => {
      expected.push({ operation, error });
    },
  };
}
