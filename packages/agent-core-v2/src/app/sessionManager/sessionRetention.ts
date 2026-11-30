import type { ISessionScopeHandle } from '#/_base/di/scope';

export interface SessionRetentionContribution {
  readonly id: string;
  retains(handle: ISessionScopeHandle): boolean;
}

export interface SessionRetentionRegistration {
  dispose(): void;
}

const contributions = new Map<string, SessionRetentionContribution>();

export function registerSessionRetentionContribution(
  contribution: SessionRetentionContribution,
): SessionRetentionRegistration {
  contributions.set(contribution.id, contribution);
  return {
    dispose: () => {
      if (contributions.get(contribution.id) === contribution) {
        contributions.delete(contribution.id);
      }
    },
  };
}

export function sessionRetentionHolds(handle: ISessionScopeHandle): boolean {
  for (const contribution of contributions.values()) {
    if (contribution.retains(handle)) return true;
  }
  return false;
}
