import { describe, expect, it } from 'vitest';
import {
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE as APP_CORE_WORKSPACE_DISABLED_CODE,
  isBusinessMembershipRevokedCode as isAppCoreBusinessMembershipRevokedCode,
} from '../../src/renderer/core/api';
import {
  BUSINESS_MEMBERSHIP_REVOKED_CODES,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE as OAUTH_WORKSPACE_DISABLED_CODE,
  isBusinessMembershipRevokedCode as isOAuthBusinessMembershipRevokedCode,
} from '@moonshot-ai/kimi-code-account';

describe('workspace error code contract across app-core and kimi-code-account', () => {
  it('keeps BUSINESS_WORKSPACE_DISABLED_ERROR_CODE aligned with kimi-code-account', () => {
    expect(APP_CORE_WORKSPACE_DISABLED_CODE).toBe(OAUTH_WORKSPACE_DISABLED_CODE);
  });

  it('matches every BUSINESS_MEMBERSHIP_REVOKED_CODES entry and rejects non-revocation codes', () => {
    for (const code of BUSINESS_MEMBERSHIP_REVOKED_CODES) {
      expect(isAppCoreBusinessMembershipRevokedCode(code)).toBe(true);
      expect(isOAuthBusinessMembershipRevokedCode(code)).toBe(true);
    }

    for (const nonRevoked of [OAUTH_WORKSPACE_DISABLED_CODE, 'invalid_grant', '', undefined]) {
      expect(isAppCoreBusinessMembershipRevokedCode(nonRevoked)).toBe(false);
      expect(isOAuthBusinessMembershipRevokedCode(nonRevoked)).toBe(false);
    }
  });
});
