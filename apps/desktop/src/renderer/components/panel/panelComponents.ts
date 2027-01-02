import type { Component } from 'vue';
import type { PanelTabType } from '../../client/panel';
import {
  AgentPanel,
  CompactionPanel,
  ChangesPanel,
  FilePreviewPanel,
  FilesPanel,
  InspectorPane,
  SideChatPanel,
} from '../../features';

export const panelComponents: Partial<Record<PanelTabType, Component>> = {
  file: FilePreviewPanel,
  files: FilesPanel,
  diff: ChangesPanel,
  compaction: CompactionPanel,
  agent: AgentPanel,
  btw: SideChatPanel,
  inspector: InspectorPane,
};
