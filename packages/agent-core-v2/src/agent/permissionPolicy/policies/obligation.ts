import type { PermissionPolicyEvaluation } from '#/agent/permissionPolicy/permissionPolicy';
import type {
  AskAuthority,
  AskPermissionPolicyResult,
  PermissionPolicyAskObligation,
} from '#/agent/permissionPolicy/types';

const ASK_AUTHORITY_RANK: Readonly<Record<AskAuthority, number>> = {
  fallback: 0,
  guard: 1,
  user: 2,
  managed: 3,
};

export function maxAskAuthority(left: AskAuthority, right: AskAuthority): AskAuthority {
  return ASK_AUTHORITY_RANK[left] >= ASK_AUTHORITY_RANK[right] ? left : right;
}

export function makeAskObligation(
  policyName: string,
  authority: AskAuthority,
  result: AskPermissionPolicyResult = { kind: 'ask' },
): PermissionPolicyAskObligation {
  return { policyName, authority, result };
}

export function mergeAskObligation(
  primary: PermissionPolicyAskObligation,
  secondary: PermissionPolicyAskObligation | undefined,
): PermissionPolicyAskObligation {
  if (secondary === undefined) return primary;
  const authority = maxAskAuthority(primary.authority, secondary.authority);
  return authority === primary.authority ? primary : { ...primary, authority };
}

export function evaluationFromObligation(
  obligation: PermissionPolicyAskObligation,
): PermissionPolicyEvaluation {
  return {
    policyName: obligation.policyName,
    askAuthority: obligation.authority,
    result: obligation.result,
    resolveAskObligation: () => Promise.resolve(obligation),
  };
}

export function inferAskAuthority(policyName: string): AskAuthority {
  switch (policyName) {
    case 'managed-rule':
      return 'managed';
    case 'user-configured-ask':
      return 'user';
    case 'dangerous-command-ask':
    case 'sensitive-file-access-ask':
    case 'git-control-path-access-ask':
      return 'guard';
    default:
      return 'fallback';
  }
}
