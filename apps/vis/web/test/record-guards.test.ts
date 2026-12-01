import { describe, expect, it } from 'bun:test';

import {
  MISSING_APPROVAL_RESULT,
  MISSING_TOOL_RESULT,
  idSuffix,
  readApprovalResult,
  readToolResult,
} from '../src/lib/recordGuards';

// Audit a37/F2 — `permission.record_approval_result.result` is only a
// compile-time assertion upstream (`z.custom<…>()`), so an imported or
// hand-edited wire can carry the record without it. Every reader must go
// through this guard instead of dereferencing `r.result`.

describe('readApprovalResult', () => {
  it('reads the four known fields off a well-formed result', () => {
    expect(
      readApprovalResult({
        result: {
          decision: 'approved',
          feedback: 'looks fine',
          scope: 'session',
          selectedLabel: 'allow once',
        },
      }),
    ).toEqual({
      decision: 'approved',
      feedback: 'looks fine',
      scope: 'session',
      selectedLabel: 'allow once',
    });
  });

  it('returns undefined when the record has no usable result', () => {
    expect(readApprovalResult({ result: undefined })).toBeUndefined();
    expect(readApprovalResult({ result: null })).toBeUndefined();
    expect(readApprovalResult({ result: 'broken' })).toBeUndefined();
    expect(readApprovalResult({ result: 42 })).toBeUndefined();
    expect(readApprovalResult({})).toBeUndefined();
    expect(readApprovalResult(null)).toBeUndefined();
    expect(readApprovalResult(undefined)).toBeUndefined();
    expect(readApprovalResult('broken')).toBeUndefined();
  });

  it('drops individual non-string fields instead of passing them through', () => {
    expect(readApprovalResult({ result: { decision: { unexpected: true }, feedback: 7 } })).toEqual(
      {
        decision: undefined,
        feedback: undefined,
        scope: undefined,
        selectedLabel: undefined,
      },
    );
  });

  it('exposes the placeholder used where the result is missing', () => {
    expect(MISSING_APPROVAL_RESULT).toBe('<missing result>');
    expect(MISSING_TOOL_RESULT).toBe('<missing result>');
  });
});

// `tool.result.result` is asserted by the type only as well, and the server's
// blob-resolver explicitly tolerates a null / non-object payload (it only
// records a warning), so an imported debug bundle really does deliver one.
describe('readToolResult', () => {
  it('reads the known fields off a well-formed result', () => {
    expect(
      readToolResult({
        result: { output: 'x', isError: true, truncated: true, message: 'm', note: 'n' },
      }),
    ).toEqual({
      isError: true,
      truncated: true,
      message: 'm',
      note: 'n',
      output: 'x',
    });
  });

  it('returns undefined when the event has no usable result', () => {
    expect(readToolResult({ result: undefined })).toBeUndefined();
    expect(readToolResult({ result: null })).toBeUndefined();
    expect(readToolResult({ result: 'broken' })).toBeUndefined();
    expect(readToolResult({ result: 42 })).toBeUndefined();
    expect(readToolResult({})).toBeUndefined();
    expect(readToolResult(null)).toBeUndefined();
    expect(readToolResult(undefined)).toBeUndefined();
  });

  it('normalizes flags and drops non-string message / note', () => {
    expect(
      readToolResult({
        result: { isError: 'yes', truncated: 1, message: { a: 1 }, note: 7 },
      }),
    ).toEqual({
      isError: false,
      truncated: false,
      message: undefined,
      note: undefined,
      output: undefined,
    });
  });
});

describe('idSuffix', () => {
  it('slices a string id and tolerates a missing one', () => {
    expect(idSuffix('call-12345678')).toBe('12345678');
    expect(idSuffix('short')).toBe('short');
    expect(idSuffix(undefined)).toBe('unknown');
    expect(idSuffix(null)).toBe('unknown');
    expect(idSuffix(42)).toBe('unknown');
  });
});
