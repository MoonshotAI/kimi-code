import type { ThinkingLevel } from '../../core/api';
import type { PermissionMode } from '../../core/client/types';

export interface ComposerThreadState {
  agentId: string;
  modelId?: string;
  thinking?: ThinkingLevel;
  ctxUsed?: number;
  ctxMax?: number;
  compacting?: boolean;
  compactQueued?: boolean;
  permission?: PermissionMode;
  queued?: readonly { id: string; sending?: boolean }[];
}
