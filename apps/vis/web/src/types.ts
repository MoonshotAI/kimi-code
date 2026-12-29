export type {
  SessionSummary,
  SessionDetail,
  AgentInfo,
  AgentNode,
  AgentTreeResponse,
  SessionHealth,
  WireResponse,
  WireEntry,
  ApiError,
  AgentRecord,
  AgentRecordOf,
  ContextMessage,
  PromptOrigin,
  TokenUsage,
  PermissionMode,
  LoopRecordedEvent,
  ContentPart,
  Message,
  ToolCall,
  BackgroundTaskInfo,
  BackgroundTaskStatus,
  ProcessBackgroundTaskInfo,
  AgentBackgroundTaskInfo,
  QuestionBackgroundTaskInfo,
  BackgroundTaskEntry,
  BackgroundTasksResponse,
  TaskOutputResponse,
  CronTask,
  CronTasksResponse,
  ImportInfo,
  ImportManifest,
  ImportResult,
  LogLine,
  LogsResponse,
  CoreContentPart,
} from '../../server/src/lib/agent-record-types';
import type { ContentPart } from '../../server/src/lib/agent-record-types';

export function mediaUrlOf(part: Extract<ContentPart, { type: 'image_url' | 'audio_url' | 'video_url' }>): string {
  switch (part.type) {
    case 'image_url':
      return part.imageUrl.url;
    case 'audio_url':
      return part.audioUrl.url;
    case 'video_url':
      return part.videoUrl.url;
  }
}

export type {
  ProjectedMessage,
  UsageTotals,
  ConfigSnapshot,
  ContextProjection,
  GoalSnapshot,
} from '../../server/src/lib/agent-record-types';

export interface DeleteSessionResponse {
  sessionId: string;
  deleted: true;
}

export interface ContextResponse {
  sessionId: string;
  agentId: string;
  messages: import('../../server/src/lib/agent-record-types').ProjectedMessage[];
  usage: import('../../server/src/lib/agent-record-types').UsageTotals;
  contextTokens: number;
  config: import('../../server/src/lib/agent-record-types').ConfigSnapshot;
  permission: { mode: import('../../server/src/lib/agent-record-types').PermissionMode | null };
  planMode: { active: boolean; id?: string };
  goal: import('../../server/src/lib/agent-record-types').GoalSnapshot | null;
  swarm: { active: boolean; trigger?: string };
}
