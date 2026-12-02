/**
 * ModelSwitchConfirmDialog — cloud-gated confirmation shown when switching
 * models in a session that already has conversation history: the accumulated
 * context will be re-sent to a different model, so the prompt cache is lost
 * and output quality may vary. Offers new session / compact / continue /
 * cancel.
 *
 * The body hint comes from the matched `model_switch_confirm` rule (English
 * arm over the built-in default); the title, option labels, and keyboard hint
 * stay local per the DESIGN.md vocabulary. Layout mirrors the list-dialog
 * spec: top border, title, hint, body line, then options with right-column
 * descriptions.
 */

import { t } from '#/i18n';
import { currentTheme } from '#/tui/theme';
import type { ModelSwitchAction } from '#/utils/model-switch-confirm-config';

import { AlignedChoiceDialogComponent, type AlignedChoiceItem } from './aligned-choice-dialog';

/**
 * Labels resolve at call time rather than at module load: a `t()` captured in a
 * module-level constant would pin the locale that happened to be active when
 * the module was first imported, so switching language mid-session would leave
 * this dialog untranslated.
 */
function modelSwitchOptions(): readonly AlignedChoiceItem<ModelSwitchAction>[] {
  return [
    {
      value: 'new',
      label: t('tui.dialogs.modelSwitchConfirm.newSessionLabel'),
      description: t('tui.dialogs.modelSwitchConfirm.newSessionDescription'),
    },
    {
      value: 'compact',
      label: t('tui.dialogs.modelSwitchConfirm.compactLabel'),
      description: t('tui.dialogs.modelSwitchConfirm.compactDescription'),
    },
    {
      value: 'continue',
      label: t('tui.dialogs.modelSwitchConfirm.continueLabel'),
      description: t('tui.dialogs.modelSwitchConfirm.continueDescription'),
    },
    {
      value: 'cancel',
      label: t('tui.dialogs.modelSwitchConfirm.cancelLabel'),
      description: t('tui.dialogs.modelSwitchConfirm.cancelDescription'),
    },
  ];
}

export interface ModelSwitchConfirmDialogOptions {
  /** Display name of the model in effect before the switch. */
  readonly fromModel: string;
  /** Display name of the model the user is switching to. */
  readonly toModel: string;
  /** Body text explaining the consequences of the switch; no body line when
   *  absent. */
  readonly hint?: string;
  readonly onSelect: (action: ModelSwitchAction) => void;
  readonly onCancel: () => void;
}

export class ModelSwitchConfirmDialogComponent extends AlignedChoiceDialogComponent<ModelSwitchAction> {
  private readonly opts: ModelSwitchConfirmDialogOptions;

  constructor(opts: ModelSwitchConfirmDialogOptions) {
    super(modelSwitchOptions(), opts.onSelect, opts.onCancel);
    this.opts = opts;
  }

  protected renderHeaderLines(): string[] {
    const modelSuffix = `${this.opts.fromModel} → ${this.opts.toModel}`;
    const lines: string[] = [
      currentTheme.boldFg('primary', ` ${t('tui.dialogs.modelSwitchConfirm.title')}`) +
        currentTheme.fg('textMuted', `  ${modelSuffix}`),
      currentTheme.fg('textMuted', ` ${t('tui.dialogs.modelSwitchConfirm.keyboardHint')}`),
      '',
    ];
    if (this.opts.hint !== undefined) {
      for (const hintLine of this.opts.hint.split(/\r\n|\r|\n/)) {
        lines.push(currentTheme.fg('text', ` ${hintLine}`));
      }
    }
    return lines;
  }
}
