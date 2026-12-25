import { t } from '#/tui/i18n';
import {
  StartPermissionPromptComponent,
  type StartPermissionOption,
  type StartPermissionPromptOptions,
} from './start-permission-prompt';

export type GoalStartPermissionChoice = 'auto' | 'yolo' | 'manual' | 'cancel';

export interface GoalStartPermissionPromptOptions
  extends Pick<StartPermissionPromptOptions, 'layout'> {
  readonly mode: 'manual' | 'yolo';
  readonly onSelect: (choice: GoalStartPermissionChoice) => void;
  readonly onCancel: () => void;
}

const manualOptions = (): readonly StartPermissionOption[] => [
  {
    value: 'auto',
    label: t({ en: 'Switch to Never Ask and start', zh: '切换到「完全自动」并开始' }),
    description: t({
      en: 'Best if you want Kimi Code to keep working while you are away. Tools are approved automatically and questions are skipped; only plans in Plan mode wait for your review.',
      zh: '适合离开时让 Kimi Code 继续工作。工具自动批准，不再提问，只有 Plan 模式下的计划会等你审阅。',
    }),
  },
  {
    value: 'yolo',
    label: t({ en: 'Switch to Ask When Needed and start', zh: '切换到「必要时询问」并开始' }),
    description: t({
      en: 'Tools are approved automatically. Kimi Code may still ask you questions.',
      zh: '工具自动批准，但 Kimi Code 仍可能向你提问。',
    }),
  },
  {
    value: 'manual',
    label: t({ en: 'Start in Always Ask', zh: '保持「始终询问」并开始' }),
    description: t({
      en: 'Keep approvals on. Kimi Code will ask before risky actions, so the goal may stop and wait for you.',
      zh: '审批保持开启。Kimi Code 会在高危操作前问你，目标可能停下来等你。',
    }),
  },
  {
    value: 'cancel',
    label: t({ en: 'Do not start', zh: '不开始' }),
    description: t({
      en: 'Return to the input box with your goal command.',
      zh: '回到输入框，目标命令会保留。',
    }),
  },
];

const yoloOptions = (): readonly StartPermissionOption[] => [
  {
    value: 'auto',
    label: t({ en: 'Switch to Never Ask and start', zh: '切换到「完全自动」并开始' }),
    description: t({
      en: 'Best if you want Kimi Code to keep working while you are away. Tools are approved automatically and questions are skipped; only plans in Plan mode wait for your review.',
      zh: '适合离开时让 Kimi Code 继续工作。工具自动批准，不再提问，只有 Plan 模式下的计划会等你审阅。',
    }),
  },
  {
    value: 'yolo',
    label: t({ en: 'Keep Ask When Needed and start', zh: '保持「必要时询问」并开始' }),
    description: t({
      en: 'Tools stay approved automatically. Kimi Code may still ask you questions.',
      zh: '工具仍自动批准，但 Kimi Code 可能向你提问。',
    }),
  },
  {
    value: 'cancel',
    label: t({ en: 'Do not start', zh: '不开始' }),
    description: t({
      en: 'Return to the input box with your goal command.',
      zh: '回到输入框，目标命令会保留。',
    }),
  },
];

export function goalStartOptions(mode: 'manual' | 'yolo'): readonly StartPermissionOption[] {
  return mode === 'yolo' ? yoloOptions() : manualOptions();
}

const manualNoticeLines = (): readonly string[] => [
  t({
    en: 'Always Ask mode asks you before Kimi Code runs commands, edits files, or takes other risky actions, and is not suitable for unattended goal work.',
    zh: '「始终询问」模式会在运行命令、修改文件或执行其他高危操作前先问你，不适合无人值守的目标。',
  }),
  t({ en: 'You can go back without losing your command.', zh: '可以返回，命令不会丢失。' }),
];

const yoloNoticeLines = (): readonly string[] => [
  t({
    en: 'Ask When Needed mode approves tools automatically, but can still stop for questions.',
    zh: '「必要时询问」模式会自动批准工具，但仍可能停下来提问。',
  }),
  t({
    en: 'Switch to Never Ask if you want questions skipped during goal work.',
    zh: '如果目标运行时不想被提问，可以切换到「完全自动」。',
  }),
];

export class GoalStartPermissionPromptComponent extends StartPermissionPromptComponent {
  constructor(opts: GoalStartPermissionPromptOptions) {
    super({
      title:
        opts.mode === 'yolo'
          ? t({
              en: 'Start a goal in Ask When Needed mode?',
              zh: '要在「必要时询问」模式下开始目标吗？',
            })
          : t({ en: 'Start a goal with approvals on?', zh: '要在审批开启时开始目标吗？' }),
      noticeLines: opts.mode === 'yolo' ? yoloNoticeLines() : manualNoticeLines(),
      options: goalStartOptions(opts.mode),
      onSelect: opts.onSelect,
      onCancel: opts.onCancel,
      layout: opts.layout,
    });
  }
}
