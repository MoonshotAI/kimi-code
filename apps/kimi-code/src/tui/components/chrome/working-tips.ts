import { WORKING_TIPS, type ToolbarTip } from '#/tui/constant/tips';
import type { LocalizedText } from '#/tui/i18n';

import { buildWeightedTips } from './footer';

export { WORKING_TIPS };

const WORKING_TIP_ROTATION = buildWeightedTips(WORKING_TIPS);

export function pickRandomWorkingTip(excludeText?: LocalizedText): ToolbarTip | undefined {
  if (WORKING_TIP_ROTATION.length === 0) return undefined;
  const candidates =
    excludeText === undefined || WORKING_TIP_ROTATION.length === 1
      ? WORKING_TIP_ROTATION
      : WORKING_TIP_ROTATION.filter((t) => t.text !== excludeText);
  const pool = candidates.length > 0 ? candidates : WORKING_TIP_ROTATION;
  const index = Math.floor(Math.random() * pool.length);
  return pool[index];
}
