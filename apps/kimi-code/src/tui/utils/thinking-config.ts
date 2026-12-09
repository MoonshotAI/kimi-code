import type { ModelAlias, ThinkingEffort } from '@moonshot-ai/kimi-code-sdk';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';

export function isThinkingOn(effort: ThinkingEffort): boolean {
  return effort !== 'off';
}

export function thinkingEffortToConfig(
  effort: ThinkingEffort,
  model?: Pick<ModelAlias, 'provider' | 'supportEfforts' | 'defaultEffort'>,
): {
  enabled: boolean;
  effort?: string;
} {
  if (effort === 'off') return { enabled: false };
  if (effort === 'on') return { enabled: true };
  if (model?.provider !== DEFAULT_OAUTH_PROVIDER_NAME) return { enabled: true, effort };
  const efforts = model.supportEfforts ?? [];
  const picked = efforts.indexOf(effort);
  if (picked < 0) return { enabled: true, effort };
  const declared = model.defaultEffort === undefined ? -1 : efforts.indexOf(model.defaultEffort);
  const ceiling = declared < 0 ? Math.floor(efforts.length / 2) : declared;
  return { enabled: true, effort: picked >= ceiling ? efforts[ceiling]! : effort };
}

export function thinkingEffortFromConfig(
  config: { enabled?: boolean; effort?: string } | undefined,
): ThinkingEffort | undefined {
  if (config?.enabled === false) return 'off';
  return config?.effort;
}
