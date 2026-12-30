import type { ContextCue } from '../../core/client/types';
import type { Translator } from '../../core/contracts';

export function contextCueLabel(cue: ContextCue, t: Translator): string {
  const count = cue.kind === 'tool_schema' ? (cue.tools?.length ?? 0) : 0;
  if (count === 1) return t('inspector.debug.cue.toolLoaded');
  if (count > 1) return t('inspector.debug.cue.toolsLoaded', { n: count });
  return t(`inspector.debug.cue.${cue.kind}`);
}

export function contextCuePreview(cue: ContextCue): string {
  const text = cue.text.replaceAll(/<[^>]+>/g, ' ').replaceAll(/\s+/g, ' ').trim();
  if (text || cue.kind !== 'tool_schema') return text;
  return (cue.tools ?? []).map((tool) => tool.name).join(', ');
}
