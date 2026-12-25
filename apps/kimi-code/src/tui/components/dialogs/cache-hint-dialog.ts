import { t } from '#/tui/i18n';
import { formatIdleDuration } from '#/tui/utils/cache-hint';
import { formatTokenCount } from '#/utils/usage/usage-format';

import {
  AlignedChoiceDialogComponent,
  type AlignedChoiceHeader,
  type AlignedChoiceItem,
} from './aligned-choice-dialog';

export type CacheHintAction = 'compact' | 'new' | 'continue' | 'never';

const cacheHintOptions = (): readonly AlignedChoiceItem<CacheHintAction>[] => [
  {
    value: 'compact',
    label: t({ en: 'Compact and continue', zh: '压缩后继续' }),
    description: t({
      en: 'one-time compact cost · cheapest way to keep this topic',
      zh: '只付一次压缩成本 · 继续这个话题最省的方式',
    }),
  },
  {
    value: 'new',
    label: t({ en: 'Start a new session', zh: '新建会话' }),
    description: t({
      en: 'zero context cost · best for a new task',
      zh: '没有上下文成本 · 适合新任务',
    }),
  },
  {
    value: 'continue',
    label: t({ en: 'Continue as-is', zh: '直接继续' }),
    description: t({
      en: 'full history kept · highest cost per turn',
      zh: '保留完整历史 · 每轮成本最高',
    }),
  },
  { value: 'never', label: t({ en: "Don't ask me again", zh: '不再提示' }) },
];

export interface CacheHintDialogOptions {
  readonly idleSeconds: number;
  readonly totalTokens: number;
  readonly onSelect: (action: CacheHintAction) => void;
  readonly onCancel: () => void;
}

export class CacheHintDialogComponent extends AlignedChoiceDialogComponent<CacheHintAction> {
  private readonly opts: CacheHintDialogOptions;

  constructor(opts: CacheHintDialogOptions) {
    super(cacheHintOptions(), opts.onSelect, opts.onCancel);
    this.opts = opts;
  }

  protected header(): AlignedChoiceHeader {
    return {
      title: t({
        en: `This session has been idle for ${formatIdleDuration(this.opts.idleSeconds)} and is ~${formatTokenCount(this.opts.totalTokens)} tokens.`,
        zh: `这个会话已闲置 ${formatIdleDuration(this.opts.idleSeconds)}，约有 ${formatTokenCount(this.opts.totalTokens)} tokens。`,
      }),
      notes: [
        {
          text: t({
            en: 'Cache expired — the next message re-sends the entire history at full price.',
            zh: '缓存已过期，下一条消息会按全价重新发送全部历史。',
          }),
          tone: 'text',
        },
      ],
    };
  }
}
