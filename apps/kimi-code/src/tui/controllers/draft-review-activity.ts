import { t } from '#/i18n';

import type { HelperActivityCopy } from '../components/chrome/prompt-optimizer-activity-line';
import { HelperActivityController, type HelperActivityHost } from './helper-activity';

const DRAFT_REVIEW_COPY: HelperActivityCopy = {
  phase: (phase) => {
    switch (phase.kind) {
      case 'starting':
        return t('tui.messages.draftReviewPhases.starting');
      case 'thinking':
        return t('tui.messages.draftReviewPhases.thinking');
      case 'writing':
        return t('tui.messages.draftReviewPhases.writing');
      case 'tool': {
        const detail =
          phase.detail === undefined || phase.detail.length === 0 ? '' : ` ${phase.detail}`;
        return t('tui.messages.draftReviewPhases.tool', { tool: `${phase.toolName}${detail}` });
      }
    }
  },
  hintCollapsed: () => t('tui.messages.draftReviewPhases.hintCollapsed'),
  hintExpanded: () => t('tui.messages.draftReviewPhases.hintExpanded'),
};

export class DraftReviewActivityController extends HelperActivityController {
  constructor(host: HelperActivityHost) {
    super(host, DRAFT_REVIEW_COPY);
  }
}
