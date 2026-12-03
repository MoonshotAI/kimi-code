import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

function extractAdvisorModel(description: string | undefined): string | undefined {
  if (description === undefined) return undefined;
  const match = /\(([^)]+)\)\s*$/.exec(description);
  const alias = match?.[1]?.trim();
  return alias === undefined || alias.length === 0 ? undefined : alias;
}

export function buildAdvisorHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
}): string | undefined {
  const { toolCall, result, bullet, chip } = options;
  if (toolCall.name !== 'advisor') return undefined;

  const model = extractAdvisorModel(toolCall.description);
  const modelText = model === undefined ? '' : currentTheme.dimFg('textDim', ` (${model})`);

  if (result === undefined) {
    return `${bullet}${currentTheme.boldFg('primary', t('tui.messages.advisorConsulting'))}${modelText}`;
  }
  if (result.is_error === true) {
    return `${bullet}${currentTheme.boldFg('error', t('tui.messages.advisorFailed'))}${modelText}${chip}`;
  }
  return `${bullet}${currentTheme.boldFg('primary', t('tui.messages.advisorConsulted'))}${modelText}${chip}`;
}
