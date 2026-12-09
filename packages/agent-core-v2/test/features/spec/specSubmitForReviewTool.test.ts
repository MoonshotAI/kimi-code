import { describe, expect, it } from 'bun:test';

import { SpecSubmitForReviewTool } from '#/features/spec/tools/spec-submit-for-review/specSubmitForReviewTool';

describe('SpecSubmitForReviewTool metadata', () => {
  it('declares a writing side effect and exposes the acceptance report parameters', () => {
    const tool = new SpecSubmitForReviewTool({ submitForReview: () => Promise.resolve({ ok: true, output: '' }) } as never);
    expect(tool.sideEffect).toBe('write');
    expect(tool.name).toBe('SpecSubmitForReview');
    expect(JSON.stringify(tool.parameters)).toContain('acceptanceReport');
  });
});
