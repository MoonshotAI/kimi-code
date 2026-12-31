import { computed, inject, watch, type ComputedRef } from 'vue';
import { SoleItemOpenKey } from './toolStatusContext';
import type { ToolCall, ToolStatus } from '../../../core/client/types';
import type { Translator } from '../../../core/contracts';
import { panelApiKey } from '../../../client/panel';
import { resolvePluginToolPresentation } from '../../../client/plugins';
import { normalizeToolName } from '../../../core/lib';
import { useHistoryState } from '../historyState';
import { toolLabel, toolSummary } from '../../lib/toolMeta';
import { argFallbackText, parseArgRecord } from './toolArgs';

export interface ToolCardProps {
  tool: ToolCall;
  mobile?: boolean;
}

export function useToolCard(props: ToolCardProps, t: Translator) {
  const panelApi = inject(panelApiKey, undefined);
  const status = computed<ToolStatus>(() => props.tool.status);
  const kind = computed(() => normalizeToolName(props.tool.name));
  const args = computed(() => parseArgRecord(props.tool.arg));
  const argText = computed(() => argFallbackText(props.tool.arg));
  const pluginPresentation = computed(() =>
    resolvePluginToolPresentation(props.tool.name, props.tool.arg, props.tool.id),
  );
  const toolNameLabel = computed(() => toolLabel(t, props.tool.name));
  const label = computed(
    () => pluginPresentation.value?.label ?? toolLabel(t, props.tool.name, props.tool.arg),
  );
  const summary = computed(
    () => pluginPresentation.value?.summary ?? toolSummary(t, props.tool.name, props.tool.arg),
  );
  const summaryFull = computed(() => toolSummary(t, props.tool.name, props.tool.arg, true));
  const hasOutput = computed(() => !!props.tool.output && props.tool.output.length > 0);

  return { panelApi, status, kind, args, argText, toolNameLabel, label, summary, summaryFull, hasOutput };
}

export function useToolOpenState(historyKey: string, initialOpen: boolean) {
  const open = useHistoryState(historyKey, initialOpen);
  const soleOpen = inject(SoleItemOpenKey, undefined);
  watch(
    () => soleOpen?.value,
    (value) => {
      if (value !== undefined) open.value = value;
    },
    { immediate: true },
  );
  return open;
}

export function useToolCardExpansion(props: ToolCardProps, canExpand: ComputedRef<boolean>) {
  const open = useToolOpenState(`tool:${props.tool.id}:open`, props.tool.defaultExpanded === true && canExpand.value);

  watch(
    () => [props.tool.defaultExpanded, props.tool.output?.length, props.tool.status, props.tool.name] as const,
    () => {
      if (props.tool.defaultExpanded === true && canExpand.value) open.value = true;
    },
  );

  return { open };
}
