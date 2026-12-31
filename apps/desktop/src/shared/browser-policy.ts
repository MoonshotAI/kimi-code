import { Type, type Static } from 'typebox';

import { defineBrowserValidator } from './browser-validator';

export const BrowserPolicyModeSchema = Type.Enum(['enabled', 'agent_only', 'disabled']);
export type BrowserPolicyMode = Static<typeof BrowserPolicyModeSchema>;

export const BrowserPolicySnapshotSchema = Type.Object({
  mode: BrowserPolicyModeSchema,
  agentControl: Type.Boolean(),
  subagentControl: Type.Boolean(),
  managed: Type.Boolean(),
  pinnedMode: Type.Boolean(),
  pinnedAgentControl: Type.Boolean(),
  pinnedSubagentControl: Type.Boolean(),
  reason: Type.Optional(Type.String()),
});
export type BrowserPolicySnapshot = Static<typeof BrowserPolicySnapshotSchema>;

export const DEFAULT_BROWSER_POLICY_SNAPSHOT: BrowserPolicySnapshot = {
  mode: 'enabled',
  agentControl: true,
  subagentControl: false,
  managed: false,
  pinnedMode: false,
  pinnedAgentControl: false,
  pinnedSubagentControl: false,
};

export const browserValidators = {
  BrowserPolicySnapshotSchema: defineBrowserValidator(BrowserPolicySnapshotSchema),
};

export function isBrowserPolicySnapshot(value: unknown): value is BrowserPolicySnapshot {
  return browserValidators.BrowserPolicySnapshotSchema.Check(value);
}

export interface BrowserPolicySectionInput {
  readonly mode?: BrowserPolicyMode;
  readonly agentControl?: boolean;
  readonly subagentControl?: boolean;
}

export interface ResolveBrowserPolicyInput {
  readonly userAgentControl: boolean;
  readonly userSubagentControl: boolean;
  readonly config?: BrowserPolicySectionInput;
  readonly managed?: BrowserPolicySectionInput;
  readonly cloud?: {
    readonly mode?: BrowserPolicyMode;
    readonly reason?: string;
  };
}

export function resolveBrowserPolicySnapshot(input: ResolveBrowserPolicyInput): BrowserPolicySnapshot {
  const localMode = input.managed?.mode ?? input.config?.mode;
  const cloudMode = input.cloud?.mode;
  const mode: BrowserPolicyMode =
    localMode === 'disabled' || cloudMode === 'disabled'
      ? 'disabled'
      : localMode === 'agent_only' || cloudMode === 'agent_only'
        ? 'agent_only'
        : 'enabled';
  const agentControl =
    mode !== 'disabled' &&
    (input.managed?.agentControl ?? input.config?.agentControl ?? input.userAgentControl);
  const subagentControl =
    mode !== 'disabled' &&
    (input.managed?.subagentControl ?? input.config?.subagentControl ?? input.userSubagentControl);
  const pinnedMode =
    input.managed?.mode !== undefined || cloudMode === 'agent_only' || cloudMode === 'disabled';
  const pinnedAgentControl = mode === 'disabled' || input.managed?.agentControl !== undefined;
  const pinnedSubagentControl =
    pinnedAgentControl || input.managed?.subagentControl !== undefined;
  const managed =
    input.managed?.mode !== undefined ||
    input.managed?.agentControl !== undefined ||
    input.managed?.subagentControl !== undefined ||
    cloudMode === 'agent_only' ||
    cloudMode === 'disabled';
  return {
    mode,
    agentControl,
    subagentControl,
    managed,
    pinnedMode,
    pinnedAgentControl,
    pinnedSubagentControl,
    ...(input.cloud?.reason === undefined ? {} : { reason: input.cloud.reason }),
  };
}
