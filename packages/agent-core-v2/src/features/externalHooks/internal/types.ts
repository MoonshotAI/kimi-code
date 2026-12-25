import type { ContentPart } from '@moonshot-ai/core/llm/message';

export const HOOK_EVENT_TYPES = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionResult',
  'UserPromptSubmit',
  'UserPromptQueued',
  'TurnStarted',
  'Stop',
  'StopFailure',
  'Interrupt',
  'SessionStart',
  'SessionEnd',
  'SessionHeartbeat',
  'SubagentStart',
  'SubagentStop',
  'TaskStarted',
  'PreCompact',
  'PostCompact',
  'Notification',
  'PostToolBatch',
  'CwdChanged',
] as const;

export type HookEventType = (typeof HOOK_EVENT_TYPES)[number];

export interface HookDef {
  readonly event: HookEventType;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout?: number;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
}

export interface HookResult {
  readonly action: 'allow' | 'block';
  readonly message?: string;
  readonly reason?: string;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  readonly timedOut?: boolean;
  readonly errored?: boolean;
  readonly structuredOutput?: boolean;
  readonly error?: string;
  readonly additionalContext?: string;
  readonly updatedInput?: Record<string, unknown>;
  readonly invalidUpdatedInput?: string;
  readonly updatedToolOutput?: string | readonly unknown[];
  readonly invalidUpdatedToolOutput?: string;
  readonly appendToolOutput?: string;
  readonly invalidAppendToolOutput?: string;
}

export interface HookBlockDecision {
  readonly block: true;
  readonly reason: string;
}

export type HookMatcherValue = string | readonly ContentPart[];
