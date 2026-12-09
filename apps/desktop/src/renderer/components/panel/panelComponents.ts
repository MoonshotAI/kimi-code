import { defineAsyncComponent, type Component } from 'vue';
import type { PanelTabType } from '@moonshot-ai/app-client/panel';
import {
  AgentPanel,
  CompactionPanel,
  DiffView,
  FilesPanel,
  InspectorPane,
  SideChatPanel,
  TurnDiffPanel,
} from '@moonshot-ai/app-components';
import ContextPanel from '../../inspector/ContextPanel.vue';

export const panelComponents: Partial<Record<PanelTabType, Component>> = {
  files: FilesPanel,
  dashboard: defineAsyncComponent<Component>(() => import('../WorkspaceDashboardView.vue')),
  diff: DiffView,
  'turn-diff': TurnDiffPanel,
  compaction: CompactionPanel,
  agent: AgentPanel,
  btw: SideChatPanel,
  inspector: InspectorPane,
  context: ContextPanel,
};
