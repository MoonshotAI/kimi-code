
import type { InjectionKey } from 'vue';
import type { FilePreviewRequest, TurnFileChange } from '../../core/client';
import type { ChangesPanelScope } from '../stores/changes';
import type { PanelTabType, PluginTabPayload } from './panelRegistry';

export interface OpenChangesPanelOptions {
  scope?: ChangesPanelScope;
  turnNumber?: number | null;
  turnNumbers?: readonly number[];
  commitSha?: string | null;
  baseRef?: string | null;
  agentId?: string;
  root?: string;
}

export interface PanelApi {
  openFile: (req: FilePreviewRequest) => void;
  openAgent: (id: string, cwd?: string) => void;
  openPluginPanel?: (payload: PluginTabPayload) => void;
  openTurnDiff: (payload: {
    turnId: string;
    daemonTurnId?: number;
    sessionId?: string;
    agentId?: string;
    cwd?: string;
    change: TurnFileChange;
  }) => void;
  openCompaction?: (target: { turnId: string }) => void;
  isCompactionOpen?: (turnId: string) => boolean;
  openDiff: (options?: OpenChangesPanelOptions) => void;
  openBtw: () => void;
  openTerm: () => void;
  isVisible: () => boolean;
  isExpanded: () => boolean;
  activeTabType: () => PanelTabType | null;
  activeTabPurePreview: () => boolean;
  pfcHost: () => HTMLElement | null;
  togglePanel: () => void;
}

export const panelApiKey: InjectionKey<PanelApi | undefined> = Symbol('panelApi');
