import { t } from '#/tui/i18n';
import { FollowUpBehaviorSchema, type FollowUpBehavior } from '../../config';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

function followUpBehaviorOptions(ctrlEnterRecognized: boolean): readonly (ChoiceOption & { readonly value: FollowUpBehavior })[] {
  return [
    {
      value: 'queue',
      label: t({ en: 'Queue', zh: '排队' }),
      description: t({
        en: `Enter queues follow-ups until Kimi finishes.${ctrlEnterRecognized ? ' Ctrl-Enter steers one.' : ''}`,
        zh: `Enter 让后续消息排队，等 Kimi 完成后发送。${ctrlEnterRecognized ? 'Ctrl-Enter 立即注入一条。' : ''}`,
      }),
    },
    {
      value: 'steer',
      label: t({ en: 'Steer', zh: '注入' }),
      description: t({
        en: `Enter steers follow-ups into the current turn. ${ctrlEnterRecognized ? 'Ctrl-Enter' : 'Ctrl-Q'} queues one.`,
        zh: `Enter 把后续消息注入当前轮次。${ctrlEnterRecognized ? 'Ctrl-Enter' : 'Ctrl-Q'} 让一条消息排队。`,
      }),
    },
  ];
}

export interface FollowUpBehaviorSelectorOptions {
  readonly currentValue: FollowUpBehavior;
  readonly ctrlEnterRecognized: boolean;
  readonly onSelect: (value: FollowUpBehavior) => void;
  readonly onCancel: () => void;
}

export class FollowUpBehaviorSelectorComponent extends ChoicePickerComponent {
  constructor(opts: FollowUpBehaviorSelectorOptions) {
    super({
      title: t({ en: 'Follow-up behavior', zh: '后续消息行为' }),
      options: followUpBehaviorOptions(opts.ctrlEnterRecognized),
      currentValue: opts.currentValue,
      onSelect: (value) => {
        const parsed = FollowUpBehaviorSchema.safeParse(value);
        if (parsed.success) opts.onSelect(parsed.data);
      },
      onCancel: opts.onCancel,
    });
  }
}
