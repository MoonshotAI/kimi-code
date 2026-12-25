import { t, type LocalizedText } from '#/tui/i18n';
import type { ModelSwitchAction } from '#/utils/model-switch-confirm-config';

import {
  AlignedChoiceDialogComponent,
  noteLines,
  type AlignedChoiceHeader,
  type AlignedChoiceItem,
} from './aligned-choice-dialog';

const MODEL_TITLE: LocalizedText = { en: 'Switch model?', zh: '切换模型？' };

const oldSessionOptions = (): readonly AlignedChoiceItem<ModelSwitchAction>[] => [
  {
    value: 'compact',
    label: t({ en: 'Compact and continue', zh: '压缩后继续' }),
    description: t({
      en: 'Lower cost and better output quality when continuing this session',
      zh: '继续这个会话时成本更低，输出质量更好',
    }),
  },
  {
    value: 'continue',
    label: t({ en: 'Continue as-is', zh: '直接继续' }),
    description: t({
      en: 'Output quality may suffer · cache loss may increase token usage',
      zh: '输出质量可能下降 · 缓存失效可能增加 tokens 用量',
    }),
  },
  {
    value: 'cancel',
    label: t({ en: 'Cancel', zh: '取消' }),
    description: t({ en: 'Stay on the current model', zh: '继续使用当前模型' }),
  },
];

const newSessionOptions = (): readonly AlignedChoiceItem<ModelSwitchAction>[] => [
  { value: 'continue', label: t({ en: 'Confirm switch', zh: '确认切换' }) },
  {
    value: 'cancel',
    label: t({ en: 'Cancel', zh: '取消' }),
    description: t({ en: 'Stay on the current model', zh: '继续使用当前模型' }),
  },
];

const effortSessionOptions = (): readonly AlignedChoiceItem<ModelSwitchAction>[] => [
  { value: 'continue', label: t({ en: 'Confirm switch', zh: '确认切换' }) },
  {
    value: 'cancel',
    label: t({ en: 'Cancel', zh: '取消' }),
    description: t({ en: 'Stay on the current effort', zh: '保持当前思考强度' }),
  },
];

export interface ModelSwitchConfirmDialogOptions {
  readonly fromModel: string;
  readonly toModel: string;
  readonly sessionType: 'old' | 'new';
  readonly kind?: 'model' | 'effort';
  readonly hint?: string;
  readonly warning?: string;
  readonly onSelect: (action: ModelSwitchAction) => void;
  readonly onCancel: () => void;
}

export class ModelSwitchConfirmDialogComponent extends AlignedChoiceDialogComponent<ModelSwitchAction> {
  private readonly opts: ModelSwitchConfirmDialogOptions;

  constructor(opts: ModelSwitchConfirmDialogOptions) {
    super(
      opts.kind === 'effort'
        ? effortSessionOptions()
        : opts.sessionType === 'old'
          ? oldSessionOptions()
          : newSessionOptions(),
      opts.onSelect,
      opts.onCancel,
    );
    this.opts = opts;
  }

  protected header(): AlignedChoiceHeader {
    const effort = this.opts.kind === 'effort';
    return {
      title: effort
        ? t({
            en: `Switch effort from ${this.opts.fromModel} to ${this.opts.toModel}?`,
            zh: `切换思考强度：${this.opts.fromModel} → ${this.opts.toModel}？`,
          })
        : t(MODEL_TITLE),
      titleNote: effort ? undefined : `${this.opts.fromModel} → ${this.opts.toModel}`,
      notes: [...noteLines(this.opts.hint, 'text'), ...noteLines(this.opts.warning, 'warning', true)],
    };
  }
}
