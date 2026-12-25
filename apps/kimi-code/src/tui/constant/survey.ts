import { visibleWidth } from '@moonshot-ai/pi-tui';

import { t, type LocalizedText } from '#/tui/i18n';
import { wrapWords } from '#/tui/utils/text-width';

export const SURVEY_IDLE_EVALUATION_DELAY_MS = 2000;

export const SURVEY_PENDING_UNDO_WINDOW_MS = 3000;

export const SURVEY_THANKS_DURATION_MS = 5000;

export const SURVEY_MOUNT_PROTECTION_MS = 600;

export const SURVEY_DIGIT_DEBOUNCE_MS = 400;

export const SURVEY_MIN_OPTIONS_WIDTH = 12;

export const SURVEY_QUESTION: LocalizedText = {
  en: 'How is Kimi doing this session? (optional)',
  zh: 'Kimi 在这次会话中表现如何？（选填）',
};

export const SURVEY_OPTION_LABELS: readonly LocalizedText[] = [
  { en: '1: Bad', zh: '1：差' },
  { en: '2: Fine', zh: '2：一般' },
  { en: '3: Good', zh: '3：好' },
  { en: '0: Dismiss', zh: '0：关闭' },
];

export const SURVEY_OPTION_GAP = 2;

const SURVEY_SPACER_ROWS = 1;
const SURVEY_PANEL_HORIZONTAL_CHROME = 2;
const SURVEY_EDITOR_MIN_ROWS = 3;
const SURVEY_TRANSCRIPT_MIN_ROWS = 1;
const SURVEY_FOOTER_MIN_ROWS = 1;

export function surveyOptionsWidth(): number {
  return (
    SURVEY_OPTION_LABELS.reduce((total, label) => total + visibleWidth(t(label)), 0) +
    SURVEY_OPTION_GAP * (SURVEY_OPTION_LABELS.length - 1)
  );
}

export function surveyMinTotalHeight(contentWidth: number): number {
  const innerWidth = Math.max(1, contentWidth - SURVEY_PANEL_HORIZONTAL_CHROME);
  const optionsRows = innerWidth >= surveyOptionsWidth() ? 1 : SURVEY_OPTION_LABELS.length;
  return (
    SURVEY_SPACER_ROWS +
    wrapWords(t(SURVEY_QUESTION), innerWidth).length +
    optionsRows +
    SURVEY_EDITOR_MIN_ROWS +
    SURVEY_TRANSCRIPT_MIN_ROWS +
    SURVEY_FOOTER_MIN_ROWS
  );
}

export const SURVEY_ORDERED_LIST_START = /^[ \t]*\d{1,2}[.)][ \t]/m;

export const SURVEY_SINGLE_OPTION_DIGIT = /^[0-3]$/;

export const SURVEY_OPTION_COUNT = 4;

export const SURVEY_DISMISS_OPTION_INDEX = SURVEY_OPTION_COUNT - 1;

export const SURVEY_DIGIT_RESPONSES: Record<string, 'bad' | 'fine' | 'good' | undefined> = {
  '1': 'bad',
  '2': 'fine',
  '3': 'good',
};
