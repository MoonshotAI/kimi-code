import { z } from 'zod';

const HOOK_EVENT_TYPES_WIRE = [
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

export const pluginToolRegisterMessageSchema = z.object({
  type: z.literal('plugin.tool.register'),
  request_id: z.string().min(1),
  plugin_id: z.string().min(1),
  session_id: z.string().min(1).optional(),
  name: z.string().min(1),
  overwrite: z.boolean().optional(),
  disclosure: z.enum(['inline', 'deferred']).optional(),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
  has_present: z.boolean().optional(),
  has_title: z.boolean().optional(),
  title: z.string().optional(),
  title_template: z.string().optional(),
});

export type PluginToolRegisterMessage = z.infer<typeof pluginToolRegisterMessageSchema>;

export const pluginToolUnregisterMessageSchema = z.object({
  type: z.literal('plugin.tool.unregister'),
  request_id: z.string().min(1),
  plugin_id: z.string().min(1),
  session_id: z.string().min(1).optional(),
  name: z.string().min(1),
});

export type PluginToolUnregisterMessage = z.infer<typeof pluginToolUnregisterMessageSchema>;

export const pluginToolCallMessageSchema = z.object({
  type: z.literal('plugin.tool.call'),
  call_id: z.string().min(1),
  plugin_id: z.string().min(1),
  tool_name: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  session_id: z.string().min(1),
  agent_id: z.string().min(1),
});

export type PluginToolCallMessage = z.infer<typeof pluginToolCallMessageSchema>;

export const pluginToolResultMessageSchema = z.object({
  type: z.literal('plugin.tool.result'),
  call_id: z.string().min(1),
  output: z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]).optional(),
  result: z.unknown().optional(),
  is_error: z.boolean().optional(),
  error: z.string().optional(),
});

export type PluginToolResultMessage = z.infer<typeof pluginToolResultMessageSchema>;

export const pluginHookRegisterMessageSchema = z.object({
  type: z.literal('plugin.hook.register'),
  request_id: z.string().min(1),
  hook_id: z.string().min(1),
  plugin_id: z.string().min(1),
  session_id: z.string().min(1).optional(),
  event: z.enum(HOOK_EVENT_TYPES_WIRE),
  matcher: z.string().optional(),
});

export type PluginHookRegisterMessage = z.infer<typeof pluginHookRegisterMessageSchema>;

export const pluginHookUnregisterMessageSchema = z.object({
  type: z.literal('plugin.hook.unregister'),
  request_id: z.string().min(1),
  hook_id: z.string().min(1),
});

export type PluginHookUnregisterMessage = z.infer<typeof pluginHookUnregisterMessageSchema>;

export const pluginHookInvokeMessageSchema = z.object({
  type: z.literal('plugin.hook.invoke'),
  call_id: z.string().min(1),
  hook_id: z.string().min(1),
  plugin_id: z.string().min(1),
  event: z.enum(HOOK_EVENT_TYPES_WIRE),
  session_id: z.string().optional(),
  payload: z.record(z.string(), z.unknown()),
});

export type PluginHookInvokeMessage = z.infer<typeof pluginHookInvokeMessageSchema>;

export const pluginHookResultMessageSchema = z.object({
  type: z.literal('plugin.hook.result'),
  call_id: z.string().min(1),
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().optional(),
});

export type PluginHookResultMessage = z.infer<typeof pluginHookResultMessageSchema>;

export const pluginModesChangedMessageSchema = z.object({
  type: z.literal('plugin.modes_changed'),
  session_id: z.string().min(1),
  plugin_modes: z.array(z.string()),
});

export type PluginModesChangedMessage = z.infer<typeof pluginModesChangedMessageSchema>;
