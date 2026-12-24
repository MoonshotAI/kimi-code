import { readToolLifecycleMeta, type ToolDescription } from '@moonshot-ai/core/llm/message';

import type { ContextMessage } from './types';

export const DYNAMIC_TOOL_SCHEMA_VARIANT = 'dynamic_tool_schema';
export const LOADABLE_TOOLS_VARIANT = 'loadable-tools';

export interface NamedToolDisclosureEntry {
  readonly name: string;
}

export type ToolAnnouncementDisclosureShape =
  | {
      readonly kind: 'snapshot';
      readonly revision: number;
      readonly tools: readonly NamedToolDisclosureEntry[];
    }
  | {
      readonly kind: 'delta';
      readonly revision: number;
      readonly added: readonly NamedToolDisclosureEntry[];
      readonly removed: readonly NamedToolDisclosureEntry[];
    };

export const TOOLS_ADDED_BLOCK = /<tools_added>\n?([\s\S]*?)\n?<\/tools_added>/g;
export const TOOLS_REMOVED_BLOCK = /<tools_removed>\n?([\s\S]*?)\n?<\/tools_removed>/g;

export function isDynamicToolSchemaMessage(
  message: ContextMessage,
): message is Extract<ContextMessage, { readonly role: 'system' }> {
  return message.role === 'system' && message.tools !== undefined && message.tools.length > 0;
}

export function isLoadableToolsAnnouncement(message: ContextMessage): boolean {
  const origin = message.origin ?? (message.attributes?.origin as ContextMessage['origin']);
  if (origin?.kind === 'injection') return origin.variant === LOADABLE_TOOLS_VARIANT;
  return origin?.kind === 'system_trigger' && origin.name === LOADABLE_TOOLS_VARIANT;
}

export function isToolAnnouncementDisclosureShape(
  value: unknown,
): value is ToolAnnouncementDisclosureShape {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ToolAnnouncementDisclosureShape>;
  if (typeof candidate.revision !== 'number') return false;
  if (candidate.kind === 'snapshot') return Array.isArray(candidate.tools);
  if (candidate.kind === 'delta') {
    return Array.isArray(candidate.added) && Array.isArray(candidate.removed);
  }
  return false;
}

export function readAnnouncementDisclosure(
  message: ContextMessage,
): ToolAnnouncementDisclosureShape | undefined {
  const origin = message.origin ?? (message.attributes?.origin as ContextMessage['origin']);
  if (origin?.kind !== 'injection') return undefined;
  return isToolAnnouncementDisclosureShape(origin.disclosure) ? origin.disclosure : undefined;
}

export function isLoadableToolsSnapshotAnnouncement(message: ContextMessage): boolean {
  return isLoadableToolsAnnouncement(message) && readAnnouncementDisclosure(message)?.kind === 'snapshot';
}

export function matchToolNameBlocks(text: string, pattern: RegExp): string[] {
  const names: string[] = [];
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const body = match[1] ?? '';
    for (const line of body.split('\n')) {
      const name = line.trim();
      if (name.length > 0) names.push(name);
    }
  }
  return names;
}

export function collectRemovedDynamicToolNames(message: ContextMessage): string[] {
  const removed = new Set<string>();
  for (const part of message.content) {
    const lifecycle = readToolLifecycleMeta(part);
    if (lifecycle !== undefined) {
      for (const name of lifecycle.removed) removed.add(name);
    }
  }
  if (isLoadableToolsAnnouncement(message)) {
    const disclosure = readAnnouncementDisclosure(message);
    const announced = disclosure?.kind === 'delta'
      ? disclosure.removed.map((tool) => tool.name)
      : matchToolNameBlocks(
          message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
          TOOLS_REMOVED_BLOCK,
        );
    for (const name of announced) removed.add(name);
  }
  return [...removed];
}

export function collectLoadedDynamicTools(
  history: readonly ContextMessage[],
): ReadonlyMap<string, ToolDescription> {
  const loaded = new Map<string, ToolDescription>();
  for (const message of history) {
    for (const name of collectRemovedDynamicToolNames(message)) loaded.delete(name);
    if (!isDynamicToolSchemaMessage(message)) continue;
    for (const tool of message.tools ?? []) loaded.set(tool.name, tool);
  }
  return loaded;
}

export function carryPrefixToolDeclarations(
  prefix: readonly ContextMessage[],
  suffix: readonly ContextMessage[],
): ContextMessage[] {
  if (prefix.length === 0 || suffix.length === 0) return [];
  const declaredInSuffix = new Set<string>();
  const neededNames = new Set<string>();
  for (const message of suffix) {
    for (const name of collectRemovedDynamicToolNames(message)) {
      declaredInSuffix.delete(name);
    }
    if (isDynamicToolSchemaMessage(message)) {
      for (const tool of message.tools ?? []) declaredInSuffix.add(tool.name);
    }
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        if (!declaredInSuffix.has(call.name)) neededNames.add(call.name);
      }
    }
  }
  if (neededNames.size === 0) return [];
  const visibleInPrefix = collectLoadedDynamicTools(prefix);
  if (visibleInPrefix.size === 0) return [];
  const tools: ToolDescription[] = [];
  for (const [name, tool] of visibleInPrefix) {
    if (neededNames.has(name)) tools.push(tool);
  }
  if (tools.length === 0) return [];
  return [
    {
      role: 'system',
      content: [],
      tools,
      origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT },
    },
  ];
}

export function findAssistantStepEnd(
  messages: readonly ContextMessage[],
  stepStart: number,
): number {
  const anchor = messages[stepStart]!;
  let stepEnd = stepStart + 1;
  if (anchor.role === 'assistant' && anchor.toolCalls.length > 0) {
    while (stepEnd < messages.length && messages[stepEnd]!.role === 'tool') {
      stepEnd += 1;
    }
    while (stepEnd < messages.length && isDynamicToolSchemaMessage(messages[stepEnd]!)) {
      stepEnd += 1;
    }
  }
  return stepEnd;
}

export function isStepToolExchangeClosed(
  messages: readonly ContextMessage[],
  stepStart: number,
  stepEnd = messages.length,
): boolean {
  const stepAnchor = messages[stepStart];
  if (stepAnchor?.role !== 'assistant' || stepAnchor.toolCalls.length === 0) return true;
  const answeredIds = new Set<string>();
  for (let i = stepStart + 1; i < stepEnd; i++) {
    const entry = messages[i]!;
    if (entry.role === 'tool') answeredIds.add(entry.toolCallId);
  }
  return stepAnchor.toolCalls.every((call) => answeredIds.has(call.id));
}
