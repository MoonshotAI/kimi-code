import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { ContentPart, ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import type { ToolInfo } from '#/tool/toolContract';

import type { ToolSelectTool } from './toolSelectOps';

export const SELECT_TOOLS_TOOL_NAME = 'select_tools';

export interface ToolSelectCapabilities {
  readonly dynamically_loaded_tools?: boolean;
  readonly tool_use?: boolean;
}

export interface ShapedToolEntry extends ToolInfo {
  readonly deferred?: true;
  readonly origin?: 'initial' | 'runtime';
}

export type ToolSelectAnnouncementDisclosure =
  | {
      readonly kind: 'snapshot';
      readonly revision: number;
      readonly tools: readonly ToolSelectTool[];
    }
  | {
      readonly kind: 'delta';
      readonly revision: number;
      readonly added: readonly ToolSelectTool[];
      readonly removed: readonly ToolSelectTool[];
    };

export interface ToolSelectAnnouncement {
  readonly content: readonly ContentPart[];
  readonly disclosure: ToolSelectAnnouncementDisclosure;
}

export interface LoadToolsResult {
  readonly toLoad: readonly string[];
  readonly alreadyAvailable: readonly string[];
  readonly alreadyCallable: readonly string[];
  readonly staleLoaded: readonly string[];
  readonly policyDenied: readonly string[];
  readonly unknown: readonly string[];
  readonly escalated: Readonly<Record<string, number>>;
  readonly consecutiveFailures: number;
  readonly suggestions: Readonly<Record<string, readonly string[]>>;
  readonly loadable: readonly string[];
  readonly schemas: readonly Tool[];
}

export interface IAgentToolSelectService {
  readonly _serviceBrand: undefined;

  enabled(capabilities?: ToolSelectCapabilities): boolean;

  prepareForRequest(signal?: AbortSignal): Promise<void>;

  prepareCatalog(signal?: AbortSignal): Promise<void>;

  initialTools(): readonly Tool[];

  defaultTools(disclosure?: boolean): readonly Tool[];

  requestTools(
    base: readonly Tool[] | undefined,
    disclosure?: boolean,
  ): readonly Tool[];

  shapeTools(entries: readonly ToolInfo[], disclosure?: boolean): readonly ShapedToolEntry[];

  shapeHistory(
    messages: readonly ContextMessage[],
    disclosure?: boolean,
    tools?: readonly Tool[],
    deferred?: readonly Tool[],
  ): readonly ContextMessage[];

  previewHistory(
    messages: readonly ContextMessage[],
    disclosure?: boolean,
    tools?: readonly Tool[],
    deferred?: readonly Tool[],
  ): readonly ContextMessage[];

  previewRequest(
    base: readonly Tool[] | undefined,
    messages: readonly ContextMessage[],
    disclosure?: boolean,
  ): { readonly tools: readonly Tool[]; readonly messages: readonly ContextMessage[] };

  load(names: readonly string[]): LoadToolsResult;

  loadableToolsAnnouncement(
    lastDisclosure?: ToolSelectAnnouncementDisclosure,
    includeSnapshot?: boolean,
  ): ToolSelectAnnouncement | undefined;

}

export const IAgentToolSelectService: ServiceIdentifier<IAgentToolSelectService> =
  createDecorator<IAgentToolSelectService>('agentToolSelectService');
