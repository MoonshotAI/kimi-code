import { t } from '#/tui/i18n';
import {
  StartPermissionPromptComponent,
  switchToAskWhenNeededOption,
  type StartPermissionOption,
  type StartPermissionPromptOptions,
} from './start-permission-prompt';

export type SwarmStartPermissionChoice = 'auto' | 'yolo' | 'manual';

export interface SwarmStartPermissionPromptOptions
  extends Pick<StartPermissionPromptOptions<SwarmStartPermissionChoice>, 'layout'> {
  readonly onSelect: (choice: SwarmStartPermissionChoice) => void;
  readonly onCancel: () => void;
}

const swarmStartOptions = (): readonly StartPermissionOption<SwarmStartPermissionChoice>[] => [
  {
    value: 'auto',
    label: t({ en: 'Switch to Never Ask and start', zh: '切换到「完全自动」并开始' }),
    description: t({
      en: 'Best for swarm tasks. Tools are approved automatically and questions are skipped; only plans in Plan mode wait for your review.',
      zh: '最适合 Swarm 任务。工具自动批准，不再提问，只有 Plan 模式下的计划会等你审阅。',
    }),
  },
  switchToAskWhenNeededOption(),
  {
    value: 'manual',
    label: t({ en: 'Start in Always Ask', zh: '保持「始终询问」并开始' }),
    description: t({
      en: 'Keep approvals on. Kimi Code may stop and wait for you during the swarm task.',
      zh: '审批保持开启。Swarm 任务运行时，Kimi Code 可能停下来等你。',
    }),
  },
];

const noticeLines = (): readonly string[] => [
  t({
    en: 'Always Ask mode asks you before Kimi Code runs commands, edits files, or takes other risky actions, and can block swarm work while agents are running.',
    zh: '「始终询问」模式会在运行命令、修改文件或执行其他有风险的操作前先问你，正在运行的 Swarm 任务可能因此卡住。',
  }),
  t({ en: 'You can go back without losing your command.', zh: '可以返回，命令不会丢失。' }),
];

export class SwarmStartPermissionPromptComponent extends StartPermissionPromptComponent<SwarmStartPermissionChoice> {
  constructor(opts: SwarmStartPermissionPromptOptions) {
    super({
      title: t({
        en: 'Start a swarm task with approvals on?',
        zh: '要在审批开启的情况下开始 Swarm 任务吗？',
      }),
      noticeLines: noticeLines(),
      options: swarmStartOptions(),
      onSelect: opts.onSelect,
      onCancel: opts.onCancel,
      layout: opts.layout,
    });
  }
}
