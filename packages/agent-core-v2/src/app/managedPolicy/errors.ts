import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';

export const ManagedPolicyErrors = {
  codes: {
    MANAGED_POLICY_INVALID: 'managed_policy.invalid',
    MANAGED_POLICY_BLOCKED: 'managed_policy.blocked',
  },
} as const satisfies ErrorDomain;

registerErrorDomain(ManagedPolicyErrors);
