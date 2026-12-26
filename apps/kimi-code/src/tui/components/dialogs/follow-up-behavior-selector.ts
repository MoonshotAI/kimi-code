import { t } from '#/tui/i18n';
import { FollowUpBehaviorSchema, type FollowUpBehavior } from '../../config';
import { ChoicePickerComponent, type ChoiceOption } from './choice-picker';

function followUpBehaviorOptions(ctrlEnterRecognized: boolean): readonly (ChoiceOption & { readonly value: FollowUpBehavior })[] {
  return [
    {
      value: 'queue',
      label: t({ en: 'Queue', zh: '加入队列' }),
      description: t({
        en: `Enter queues follow-ups until Kimi finishes.${ctrlEnterRecognized ? ' Ctrl-Enter steers one.' : ''}`,
        zh: `Enter 把消息加入队列，等 Kimi 完成后发送。${ctrlEnterRecognized ? 'Ctrl-Enter 立即插入一条。' : ''}`,
      }),
    },
    {
      value: 'steer',
      label: t({ en: 'Steer', zh: '立即插入' }),
      description: t({
        en: `Enter steers follow-ups into the current turn. ${ctrlEnterRecognized ? 'Ctrl-Enter' : 'Ctrl-Q'} queues one.`,
        zh: `Enter 把消息立即插入当前回合。${ctrlEnterRecognized ? 'Ctrl-Enter' : 'Ctrl-Q'} 把一条消息加入队列。`,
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
      title: t({ en: 'Follow-up behavior', zh: '运行中发送消息' }),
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
