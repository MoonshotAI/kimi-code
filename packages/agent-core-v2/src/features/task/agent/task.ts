import { createDecorator } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { AgentTaskInfo } from './types';

export { AgentTaskPersistence } from './persist';
export type {
  AgentTaskInfo,
  AgentTaskInfoBase,
  AgentTaskKind,
  AgentTaskStatus,
} from './types';

export const PARTIAL_OUTPUT_NOTICE =
  '[partial output] The subagent did not finish this run. Below is the text it wrote before it ended; it is incomplete and unverified.';

export const SESSION_CLOSED_REASON = 'Session closed';

/** Stop reason for a host that ends its tasks because it is closing the session. */
export class SessionClosedError extends Error {
  constructor() {
    super(SESSION_CLOSED_REASON);
    this.name = 'SessionClosedError';
  }
}

export interface AgentTaskOutputSnapshot {
  readonly outputPath?: string;
  readonly outputSizeBytes: number;
  readonly previewBytes: number;
  readonly truncated: boolean;
  readonly fullOutputAvailable: boolean;
  readonly preview: string;
}

export interface AgentTaskOutputChunk {
  readonly taskId: string;
  readonly offset: number;
  readonly text: string;
}

export interface AgentTaskOutputTail {
  readonly offset: number;
  readonly data: Uint8Array;
}

export interface AgentTaskIncrementalOutput {
  readonly outputPath?: string;
  readonly outputSizeBytes: number;
  readonly previousCursorBytes?: number;
  readonly oldEndBytes: number;
  readonly newStartBytes: number;
  readonly cursorBytes: number;
  readonly firstContext?: { readonly startBytes: number; readonly text: string };
  readonly oldOutput: string;
  readonly newOutput: string;
  readonly newOutputBytes: number;
  readonly omittedBytes: number;
  readonly truncated: boolean;
  readonly fullOutputAvailable: boolean;
}

export interface AgentTaskNotificationContext {
  readonly agentId: string;
  readonly notificationType: string;
  readonly title: string;
  readonly body: string;
  readonly severity: 'info' | 'warning';
  readonly sourceKind: string;
  readonly sourceId: string;
}

export interface IAgentTaskService {
  readonly _serviceBrand: undefined;
  readonly onDidChangeTask: Event<AgentTaskInfo>;
  getTask(taskId: string): AgentTaskInfo | undefined;
  list(activeOnly?: boolean, limit?: number): readonly AgentTaskInfo[];
  getOutputSnapshot(
    taskId: string,
    maxPreviewBytes: number,
  ): Promise<AgentTaskOutputSnapshot>;
  readOutput(taskId: string, tail?: number): Promise<string>;
  readOutputTail(taskId: string, maxBytes: number): Promise<AgentTaskOutputTail>;
  outputSizeBytes(taskId: string): number | undefined;
  readIncrementalOutput(
    taskId: string,
    maxNewBytes?: number,
    oldLines?: number,
  ): Promise<AgentTaskIncrementalOutput | undefined>;
  detach(taskId: string, text?: string): AgentTaskInfo | undefined;
  stop(taskId: string, reason?: string | SessionClosedError): Promise<AgentTaskInfo | undefined>;
  stopByUser(taskId: string): Promise<AgentTaskInfo | undefined>;
  wait(
    taskId: string,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<AgentTaskInfo | undefined>;
}

export const IAgentTaskService =
  createDecorator<IAgentTaskService>('agentTaskService');
