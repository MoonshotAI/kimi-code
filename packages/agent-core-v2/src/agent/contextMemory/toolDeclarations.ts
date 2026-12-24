import { readToolLifecycleMeta, type ToolDescription } from '@moonshot-ai/core/llm/message';

import type { ContextMessage } from './types';

export const DYNAMIC_TOOL_SCHEMA_VARIANT = 'dynamic_tool_schema';
export const LOADABLE_TOOLS_VARIANT = 'loadable-tools';
export const TOOLS_ADDED_BLOCK = /<tools_added>\n?([\s\S]*?)\n?<\/tools_added>/g;
export const TOOLS_REMOVED_BLOCK = /<tools_removed>\n?([\s\S]*?)\n?<\/tools_removed>/g;

export type ToolAnnouncementDisclosure<T extends { readonly name: string } = { readonly name: string }> =
  | { readonly kind: 'snapshot'; readonly revision: number; readonly tools: readonly T[] }
  | { readonly kind: 'delta'; readonly revision: number; readonly added: readonly T[]; readonly removed: readonly T[] };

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

export function isToolAnnouncementDisclosure<T extends { readonly name: string } = { readonly name: string }>(
  value: unknown,
): value is ToolAnnouncementDisclosure<T> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ToolAnnouncementDisclosure<T>>;
  if (typeof candidate.revision !== 'number') return false;
  if (candidate.kind === 'snapshot') return Array.isArray(candidate.tools);
  return candidate.kind === 'delta' && Array.isArray(candidate.added) && Array.isArray(candidate.removed);
}

export function readAnnouncementDisclosure<T extends { readonly name: string } = { readonly name: string }>(
  message: ContextMessage,
): ToolAnnouncementDisclosure<T> | undefined {
  const origin = message.origin ?? (message.attributes?.origin as ContextMessage['origin']);
  return origin?.kind === 'injection' && isToolAnnouncementDisclosure<T>(origin.disclosure)
    ? origin.disclosure
    : undefined;
}

export function matchToolNameBlocks(text: string, pattern: RegExp): string[] {
  const names: string[] = [];
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    for (const line of (match[1] ?? '').split('\n')) {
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
    for (const name of collectRemovedDynamicToolNames(message)) declaredInSuffix.delete(name);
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
  const tools = [...visibleInPrefix.values()].filter((tool) => neededNames.has(tool.name));
  return tools.length === 0
    ? []
    : [{ role: 'system', content: [], tools, origin: { kind: 'injection', variant: DYNAMIC_TOOL_SCHEMA_VARIANT } }];
}
