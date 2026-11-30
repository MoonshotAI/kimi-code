/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { createHash } from 'node:crypto';

import { z } from 'zod';

import { AgentEvent2 } from '#/app/event/event2';
import { defineState } from '#/state/state';
import {
  toolDefinitionSchemaSignature,
  toolDefinitionVersionSignature,
  type ToolDisclosure,
  type ToolSource,
} from '#/tool/toolContract';

export interface ToolSelectTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly source: ToolSource;
  readonly disclosure?: ToolDisclosure;
  readonly origin: 'initial' | 'runtime';
}

export interface ToolSelectChange {
  readonly added: readonly ToolSelectTool[];
  readonly removed: readonly ToolSelectTool[];
}

export interface ToolSelectModelState {
  readonly initial: readonly ToolSelectTool[] | undefined;
  readonly current: readonly ToolSelectTool[];
  readonly changes: readonly ToolSelectChange[];
  readonly loaded?: Readonly<Record<string, string>>;
}

export interface ToolSelectLoadedTool {
  readonly name: string;
  readonly schemaHash: string;
}

export function toolSelectSchemaSignature(
  tool: Pick<ToolSelectTool, 'name' | 'description' | 'parameters'>,
): string {
  return toolDefinitionSchemaSignature(tool);
}

export function toolSelectSchemaHash(
  tool: Pick<ToolSelectTool, 'name' | 'description' | 'parameters'>,
): string {
  return createHash('sha256').update(toolSelectSchemaSignature(tool)).digest('hex');
}

export function toolSelectVersionSignature(tool: ToolSelectTool): string {
  return toolDefinitionVersionSignature(tool);
}

const toolSchema = z.custom<ToolSelectTool>();

const toolSelectInitializedSchema = z.object({
  agentId: z.string(),
  tools: z.array(toolSchema).readonly(),
});

export class ToolSelectInitialized extends AgentEvent2<z.infer<typeof toolSelectInitializedSchema>> {
  static override readonly type = 'tool_select.initialized';
  static override readonly durable = true;
  static override readonly schema = toolSelectInitializedSchema;
}
export interface ToolSelectInitialized {
  readonly agentId: string;
  readonly tools: readonly ToolSelectTool[];
}

const toolSelectToolsChangedSchema = z.object({
  agentId: z.string(),
  added: z.array(toolSchema).readonly(),
  removed: z.array(toolSchema).readonly(),
});

export class ToolSelectToolsChanged extends AgentEvent2<z.infer<typeof toolSelectToolsChangedSchema>> {
  static override readonly type = 'tool_select.tools_changed';
  static override readonly durable = true;
  static override readonly schema = toolSelectToolsChangedSchema;
}
export interface ToolSelectToolsChanged {
  readonly agentId: string;
  readonly added: readonly ToolSelectTool[];
  readonly removed: readonly ToolSelectTool[];
}

const toolSelectToolsLoadedSchema = z.object({
  agentId: z.string(),
  tools: z.array(z.object({ name: z.string(), schemaHash: z.string() })).readonly(),
});

export class ToolSelectToolsLoaded extends AgentEvent2<z.infer<typeof toolSelectToolsLoadedSchema>> {
  static override readonly type = 'tool_select.tools_loaded';
  static override readonly durable = true;
  static override readonly schema = toolSelectToolsLoadedSchema;
}
export interface ToolSelectToolsLoaded {
  readonly agentId: string;
  readonly tools: readonly ToolSelectLoadedTool[];
}

function byName(left: ToolSelectTool, right: ToolSelectTool): number {
  return left.name.localeCompare(right.name);
}

export const toolSelectKey = defineState('toolSelect', (): ToolSelectModelState => ({
  initial: undefined,
  current: [],
  changes: [],
})).replayable({ schema: z.custom<ToolSelectModelState>() })
  .on(ToolSelectInitialized, (s, e) => {
    if (s.initial !== undefined) return;
    s.initial = e.tools.map((tool) => ({ ...tool }));
    s.current = e.tools.map((tool) => ({ ...tool }));
  })
  .on(ToolSelectToolsChanged, (s, e) => {
    const removed = new Set(e.removed.map((tool) => tool.name));
    s.current = [
      ...s.current.filter((tool) => !removed.has(tool.name)),
      ...e.added,
    ].toSorted(byName);
    s.changes.push({
      added: e.added.map((tool) => ({ ...tool })),
      removed: e.removed.map((tool) => ({ ...tool })),
    });
  })
  .on(ToolSelectToolsLoaded, (s, e) => {
    s.loaded = {
      ...s.loaded,
      ...Object.fromEntries(e.tools.map((tool) => [tool.name, tool.schemaHash])),
    };
  });
