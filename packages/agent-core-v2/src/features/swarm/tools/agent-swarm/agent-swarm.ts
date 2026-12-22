import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentToolPrepared, PreparedToolStop } from '#/agent/toolExecutor/toolPrepared';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';

export const MAX_AGENT_SWARM_SUBAGENTS = 128;

export const AgentSwarmTaskInputSchema = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(1)
      .describe('Complete, self-contained prompt for this subagent\'s specific task.'),
    description: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Short label for this task shown in the swarm member list. Defaults to a label derived from the swarm description and index.'),
    subagent_type: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Subagent type for this task, overriding the top-level subagent_type. Defaults to coder when omitted in both.'),
    model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Model alias for this task, overriding the top-level model. Use an alias from the latest subagent model notice in <system-reminder>.'),
  })
  .strict();

export const AgentSwarmToolInputSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1)
      .describe('Short description for this swarm batch.'),
    tasks: z
      .array(AgentSwarmTaskInputSchema)
      .max(MAX_AGENT_SWARM_SUBAGENTS)
      .optional()
      .describe(
        'Distinct tasks for new subagents to run in background. Each entry can have its own prompt, subagent_type, and model. Can be combined with resume_agent_ids.',
      ),
    resume_agent_ids: z
      .record(z.string().trim().min(1), z.string().trim().min(1))
      .optional()
      .describe(
        'Map of existing subagent agent_id to the prompt used to resume that subagent. Resumed subagents launch before tasks and keep their original model and type.',
      ),
    subagent_type: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        'Default subagent type for tasks entries that omit their own subagent_type. Defaults to coder. Has no effect on resumed subagents.',
      ),
    model: z
      .string()
      .optional()
      .describe(
        'Default model alias for tasks entries that omit their own model. Required (here or per task) when the latest subagent model notice in <system-reminder> lists several models: pass aliases from that list. Omit when the notice says to omit it. Resumed subagents keep their own model; cannot be set when resuming without tasks.',
      ),
  })
  .strict();

export type AgentSwarmTaskInput = z.infer<typeof AgentSwarmTaskInputSchema>;
export type AgentSwarmToolInput = z.infer<typeof AgentSwarmToolInputSchema>;

export const SWARM_RESUME_ONLY_WITH_MODEL_UNAVAILABLE =
  'Cannot set model when resuming existing agents without tasks. Resumed subagents keep their existing model.';

export interface AgentSwarmPrepared extends AgentToolPrepared {
  stop?: (stop: PreparedToolStop) => void;
}

export interface IAgentSwarmTool extends NativeAgentTool<AgentSwarmToolInput, AgentSwarmPrepared> { readonly _serviceBrand: undefined }
export const IAgentSwarmTool = createDecorator<IAgentSwarmTool>('agentSwarmTool');
