import type { ApprovalExpectation } from './verbs';

const WINDOWS_ASKS = process.platform === 'win32';

export async function approveRepositoryEdit(
  product: { expectApproval(expectation: ApprovalExpectation): Promise<void>; approve(): Promise<void> },
  expectation: ApprovalExpectation & { readonly name: 'Edit' | 'Write' },
): Promise<void> {
  if (!WINDOWS_ASKS) return;
  await product.expectApproval(expectation);
  await product.approve();
}
