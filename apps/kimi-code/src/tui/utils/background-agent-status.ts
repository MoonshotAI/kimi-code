import { t } from '#/tui/i18n';
import type {
  BackgroundAgentMetadata,
  BackgroundAgentStatusData,
  BackgroundAgentStatusPhase,
} from '#/tui/types';

const MAX_BACKGROUND_FIELD_LENGTH = 240;

function normalizeBackgroundField(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const collapsed = value.trim().replaceAll(/\s+/g, ' ');
  if (collapsed.length === 0) return undefined;
  if (collapsed.length <= MAX_BACKGROUND_FIELD_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_BACKGROUND_FIELD_LENGTH - 1)}…`;
}

export function formatBackgroundAgentTranscript(
  phase: BackgroundAgentStatusPhase,
  meta: BackgroundAgentMetadata,
  extras: { resultSummary?: string; error?: string } | undefined = undefined,
): BackgroundAgentStatusData {
  const normalizedAgentName = normalizeBackgroundField(meta.agentName);
  const named = normalizedAgentName !== undefined ? `${normalizedAgentName} ` : '';
  const headline =
    phase === 'started'
      ? t({ en: `${named}agent started in background`, zh: `${named}Agent 已在后台启动` })
      : phase === 'completed'
        ? t({ en: `${named}agent completed in background`, zh: `${named}Agent 已在后台完成` })
        : phase === 'killed'
          ? t({ en: `${named}agent stopped`, zh: `${named}Agent 已停止` })
          : t({ en: `${named}agent failed in background`, zh: `${named}Agent 在后台运行失败` });
  const tail = phase === 'failed' ? normalizeBackgroundField(extras?.error) : undefined;
  const detailParts = [
    normalizeBackgroundField(meta.model),
    normalizeBackgroundField(meta.effort),
    normalizeBackgroundField(meta.description),
    tail,
  ].filter((part): part is string => part !== undefined);

  return {
    phase,
    headline,
    detail: detailParts.length > 0 ? detailParts.join(' · ') : undefined,
    agentId: meta.agentId,
  };
}
