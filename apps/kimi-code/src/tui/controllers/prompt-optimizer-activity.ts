import { t } from '#/i18n';

import type { HelperActivityCopy } from '../components/chrome/prompt-optimizer-activity-line';
import { HelperActivityController, type HelperActivityHost } from './helper-activity';

const PROMPT_OPTIMIZER_COPY: HelperActivityCopy = {
  phase: (phase) => {
    switch (phase.kind) {
      case 'starting':
        return t('tui.messages.promptOptimizePhases.starting');
      case 'thinking':
        return t('tui.messages.promptOptimizePhases.thinking');
      case 'writing':
        return t('tui.messages.promptOptimizePhases.writing');
      case 'tool': {
        const detail =
          phase.detail === undefined || phase.detail.length === 0 ? '' : ` ${phase.detail}`;
        return t('tui.messages.promptOptimizePhases.tool', { tool: `${phase.toolName}${detail}` });
      }
    }
  },
  hintCollapsed: () => t('tui.messages.promptOptimizePhases.hintCollapsed'),
  hintExpanded: () => t('tui.messages.promptOptimizePhases.hintExpanded'),
};

export interface PromptOptimizerActivityHost extends HelperActivityHost {}

export class PromptOptimizerActivityController extends HelperActivityController {
  constructor(host: PromptOptimizerActivityHost) {
    super(host, PROMPT_OPTIMIZER_COPY);
  }
}
