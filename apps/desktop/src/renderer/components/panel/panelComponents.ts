import type { Component } from 'vue';
import type { PanelTabType } from '@moonshot-ai/app-client/panel';
import {
  AgentPanel,
  CompactionPanel,
  DiffView,
  FilePreviewPanel,
  FilesPanel,
  InspectorPane,
  ProjectOverviewPanel,
  ProjectPanel,
  ProjectThreadPanel,
  SideChatPanel,
  TurnDiffPanel,
} from '@moonshot-ai/app-components';

export const panelComponents: Partial<Record<PanelTabType, Component>> = {
  file: FilePreviewPanel,
  files: FilesPanel,
  diff: DiffView,
  'turn-diff': TurnDiffPanel,
  compaction: CompactionPanel,
  agent: AgentPanel,
  btw: SideChatPanel,
  inspector: InspectorPane,
  project: ProjectPanel as Component,
  'project-overview': ProjectOverviewPanel as Component,
  'project-thread': ProjectThreadPanel as Component,
};
