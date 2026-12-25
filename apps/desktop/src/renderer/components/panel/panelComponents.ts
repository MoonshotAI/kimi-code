import type { Component } from 'vue';
import type { PanelTabType } from '../../client/panel';
import {
  AgentPanel,
  CompactionPanel,
  ChangesPanel,
  FilePreviewPanel,
  FilesPanel,
  InspectorPane,
  ProjectDetailsPane,
  ProjectThreadsPane,
  SideChatPanel,
  TurnDiffPanel,
} from '../../features';

export const panelComponents: Partial<Record<PanelTabType, Component>> = {
  file: FilePreviewPanel,
  files: FilesPanel,
  diff: ChangesPanel,
  'turn-diff': TurnDiffPanel,
  compaction: CompactionPanel,
  agent: AgentPanel,
  btw: SideChatPanel,
  inspector: InspectorPane,
  'project-threads': ProjectThreadsPane as Component,
  'project-details': ProjectDetailsPane as Component,
};
