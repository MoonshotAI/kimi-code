import { expect, it, onTestFinished } from 'vitest';

import { checkReportedFailures } from '#/vitest/failures';

it('rejects an unexpected failure during cleanup', () => {
  const { report } = checkReportedFailures();
  onTestFinished(() => {
    expect(() => report('close', new Error('late failure'))).not.toThrow();
  });
});

it('rejects a missing failure', () => {
  checkReportedFailures().expectFailure('save', 'denied');
});

it('rejects an extra occurrence', () => {
  const { report, expectFailure } = checkReportedFailures();
  expectFailure('save', 'denied');
  report('save', 'denied');
  report('save', 'denied');
});

it('rejects swapped operations', () => {
  const { report, expectFailure } = checkReportedFailures();
  expectFailure('save', 'denied');
  expectFailure('load', 'denied');
  report('load', 'denied');
  report('save', 'denied');
});

it('rejects a different error with the same message', () => {
  const { report, expectFailure } = checkReportedFailures();
  expectFailure('save', new Error('denied'));
  report('save', new Error('denied'));
});

it('accepts only the declared failures and keeps the next test isolated', () => {
  const { report, expectFailure } = checkReportedFailures();
  const error = new Error('denied');
  expectFailure('save', error);
  expectFailure('load', 'unavailable');
  report('save', error);
  onTestFinished(() => report('load', 'unavailable'));
});

it('keeps a clean observer isolated from failures in another channel', () => {
  checkReportedFailures();
  const other = checkReportedFailures();
  other.expectFailure('save', 'denied');
  other.report('save', 'denied');
});
