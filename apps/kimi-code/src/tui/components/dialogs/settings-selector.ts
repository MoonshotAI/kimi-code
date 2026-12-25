import { t } from '#/tui/i18n';
import type { ThinkingDisplay, ToolCallDensity, TranscriptConfig, WheelScrollLines } from '../../config';
import type { DockLayout } from '../chrome/dock-section';
import { ChoicePickerComponent, PreviewChoicePickerComponent, type ChoiceOption } from './choice-picker';
import { TranscriptPreview } from './transcript-preview';

const settingsOptions = () => [
  {
    value: 'model',
    label: t({ en: 'Model', zh: '模型' }),
    description: t({
      en: 'Switch the active model and thinking mode.',
      zh: '切换使用的模型和思考模式。',
    }),
  },
  {
    value: 'permission',
    label: t({ en: 'Permission', zh: '权限' }),
    description: t({ en: 'Choose how tool actions are approved.', zh: '选择工具操作的审批方式。' }),
  },
  {
    value: 'theme',
    label: t({ en: 'Theme', zh: '主题' }),
    description: t({ en: 'Change the terminal UI theme.', zh: '更改终端界面主题。' }),
  },
  {
    value: 'language',
    label: 'Language / 语言',
    description: t({
      en: 'Change the interface language, not the language Kimi replies in.',
      zh: '更改界面语言，不影响 Kimi 回复使用的语言。',
    }),
  },
  {
    value: 'tuiMode',
    label: t({ en: 'TUI mode', zh: 'TUI 模式' }),
    description: t({ en: 'Choose the regular or fullscreen layout.', zh: '选择常规或全屏布局。' }),
  },
  {
    value: 'toolCallDensity',
    label: t({ en: 'Tool call density', zh: '工具调用密度' }),
    description: t({
      en: 'Choose how much of each tool call the transcript shows.',
      zh: '选择每个工具调用在对话内容中显示多少细节。',
    }),
    fullscreenOnly: true,
  },
  {
    value: 'thinking',
    label: t({ en: 'Thinking folding', zh: '折叠思考' }),
    description: t({
      en: 'Choose whether to fold finished thinking.',
      zh: '选择是否折叠已完成的思考。',
    }),
    fullscreenOnly: true,
  },
  {
    value: 'copyOnSelect',
    label: t({ en: 'Copy on select', zh: '选中即复制' }),
    description: t({
      en: 'Choose whether selecting text in fullscreen mode copies it.',
      zh: '选择在全屏模式下选中文字时是否自动复制。',
    }),
    fullscreenOnly: true,
  },
  {
    value: 'scrollSpeed',
    label: t({ en: 'Scroll speed', zh: '滚动速度' }),
    description: t({
      en: 'Choose how many lines the mouse wheel scrolls in fullscreen mode.',
      zh: '选择全屏模式下鼠标滚轮每次滚动的行数。',
    }),
    fullscreenOnly: true,
  },
  {
    value: 'mermaid',
    label: t({ en: 'Mermaid diagrams', zh: 'Mermaid 图表' }),
    description: t({
      en: 'Draw mermaid code blocks as diagrams, or keep them as source.',
      zh: '将 mermaid 代码块画成图表，或保留源码。',
    }),
  },
  {
    value: 'editor',
    label: t({ en: 'Editor', zh: '编辑器' }),
    description: t({ en: 'Set the external editor command.', zh: '设置外部编辑器命令。' }),
  },
  {
    value: 'followUpBehavior',
    label: t({ en: 'Follow-up behavior', zh: '后续消息行为' }),
    description: t({
      en: 'Choose whether to queue follow-ups or steer the current turn.',
      zh: '选择后续消息是排队，还是注入当前轮次。',
    }),
  },
  {
    value: 'survey',
    label: t({ en: 'Feedback survey', zh: '反馈问卷' }),
    description: t({
      en: 'Turn the occasional session rating prompt on or off.',
      zh: '开启或关闭偶尔出现的会话评分。',
    }),
  },
  {
    value: 'experiments',
    label: t({ en: 'Lab', zh: '实验室' }),
    description: t({
      en: 'Turn Beta and Experimental features on or off.',
      zh: '开启或关闭 Beta 和实验性功能。',
    }),
  },
  {
    value: 'upgrade',
    label: t({ en: 'Automatic updates', zh: '自动更新' }),
    description: t({
      en: 'Turn automatic CLI updates on or off.',
      zh: '开启或关闭 CLI 自动更新。',
    }),
  },
  {
    value: 'usage',
    label: t({ en: 'Usage', zh: '用量' }),
    description: t({
      en: 'Show session tokens, context window, and plan quotas.',
      zh: '查看会话 tokens、上下文窗口和套餐额度。',
    }),
  },
] as const satisfies readonly (ChoiceOption & { readonly fullscreenOnly?: true })[];

export type SettingsSelection = ReturnType<typeof settingsOptions>[number]['value'];

export interface SettingsSelectorOptions {
  readonly fullscreen?: boolean;
  readonly onSelect: (value: SettingsSelection) => void;
  readonly onCancel: () => void;
}

export class SettingsSelectorComponent extends ChoicePickerComponent {
  constructor(opts: SettingsSelectorOptions) {
    super({
      title: t({ en: 'Settings', zh: '设置' }),
      options: settingsOptions().filter(
        (option) => opts.fullscreen === true || !('fullscreenOnly' in option),
      ),
      onSelect: (value) => {
        const matched = settingsOptions().find((option) => option.value === value);
        if (matched !== undefined) opts.onSelect(matched.value);
      },
      onCancel: opts.onCancel,
    });
  }
}

type PickableToolCallDensity = Exclude<ToolCallDensity, 'ungrouped'>;

const toolCallDensityOptions = () => [
  {
    value: 'compact',
    label: t({ en: 'Compact', zh: '紧凑' }),
    description: t({
      en: 'Fold tool calls into one summary. Subagents and questions stay as cards.',
      zh: '把工具调用折叠成一条摘要。subagent 和提问仍显示为卡片。',
    }),
  },
  {
    value: 'balanced',
    label: t({ en: 'Balanced', zh: '均衡' }),
    description: t({
      en: 'Fold read-only calls. Edits and commands get one line each that you can open.',
      zh: '折叠只读调用。修改和命令各占一行，可以展开。',
    }),
  },
  {
    value: 'detailed',
    label: t({ en: 'Detailed', zh: '详细' }),
    description: t({
      en: 'Fold read-only calls. Edits and commands stay as full cards.',
      zh: '折叠只读调用。修改和命令显示完整卡片。',
    }),
  },
] as const satisfies readonly (ChoiceOption & { readonly value: PickableToolCallDensity })[];

const thinkingOptions = () => [
  {
    value: 'grouped',
    label: t({ en: 'Fold thinking', zh: '折叠思考' }),
    description: t({
      en: 'Fold finished thinking into summary groups.',
      zh: '把已完成的思考折叠进摘要分组。',
    }),
  },
  {
    value: 'ungrouped',
    label: t({ en: "Don't fold thinking", zh: '不折叠思考' }),
    description: t({
      en: 'Show each thinking block as a two-line preview.',
      zh: '每段思考显示两行预览。',
    }),
  },
] as const satisfies readonly (ChoiceOption & { readonly value: ThinkingDisplay })[];

export interface TranscriptSettingSelectorOptions<V> {
  readonly current: TranscriptConfig;
  readonly layout?: DockLayout;
  readonly onSelect: (value: V) => void;
  readonly onCancel: () => void;
}

export class ToolCallDensitySelectorComponent extends PreviewChoicePickerComponent {
  constructor(opts: TranscriptSettingSelectorOptions<PickableToolCallDensity>) {
    super({
      title: t({ en: 'Tool call density', zh: '工具调用密度' }),
      options: toolCallDensityOptions(),
      currentValue: opts.current.toolCallDensity,
      onSelect: (value) => {
        const option = toolCallDensityOptions().find((candidate) => candidate.value === value);
        if (option !== undefined) opts.onSelect(option.value);
      },
      onCancel: opts.onCancel,
      preview: new TranscriptPreview(new Map(toolCallDensityOptions().map(
        (option) => [option.value, { ...opts.current, toolCallDensity: option.value }],
      ))),
      layout: opts.layout,
    });
  }
}

export class ThinkingDisplaySelectorComponent extends PreviewChoicePickerComponent {
  constructor(opts: TranscriptSettingSelectorOptions<ThinkingDisplay>) {
    super({
      title: t({ en: 'Thinking folding', zh: '折叠思考' }),
      options: thinkingOptions(),
      currentValue: opts.current.thinking,
      onSelect: (value) => {
        const option = thinkingOptions().find((candidate) => candidate.value === value);
        if (option !== undefined) opts.onSelect(option.value);
      },
      onCancel: opts.onCancel,
      preview: new TranscriptPreview(new Map(thinkingOptions().map(
        (option) => [option.value, { ...opts.current, thinking: option.value }],
      ))),
      layout: opts.layout,
    });
  }
}

const copyOnSelectOptions = (): readonly ChoiceOption[] => [
  {
    value: 'on',
    label: t({ en: 'On', zh: '开启' }),
    description: t({ en: 'Copy text as soon as you select it.', zh: '选中文字后立即复制。' }),
  },
  {
    value: 'off',
    label: t({ en: 'Off', zh: '关闭' }),
    description: t({ en: 'Press Ctrl-C to copy selected text.', zh: '按 Ctrl-C 复制选中的文字。' }),
  },
];

export interface CopyOnSelectSelectorOptions {
  readonly currentValue: boolean;
  readonly onSelect: (value: boolean) => void;
  readonly onCancel: () => void;
}

export class CopyOnSelectSelectorComponent extends ChoicePickerComponent {
  constructor(opts: CopyOnSelectSelectorOptions) {
    super({
      title: t({ en: 'Copy on select', zh: '选中即复制' }),
      options: copyOnSelectOptions(),
      currentValue: opts.currentValue ? 'on' : 'off',
      onSelect: (value) => {
        if (value === 'on' || value === 'off') opts.onSelect(value === 'on');
      },
      onCancel: opts.onCancel,
    });
  }
}

export const WHEEL_SCROLL_PRESETS = [
  'auto',
  1,
  2,
  3,
  5,
  10,
] as const satisfies readonly WheelScrollLines[];

export function formatWheelScrollSpeedLabel(value: WheelScrollLines): string {
  if (value === 'auto') return t({ en: 'Auto', zh: '自动' });
  return value === 1
    ? t({ en: '1 line', zh: '1 行' })
    : t({ en: `${String(value)} lines`, zh: `${String(value)} 行` });
}

export interface ScrollSpeedSelectorOptions {
  readonly currentValue: WheelScrollLines;
  readonly onSelect: (value: WheelScrollLines) => void;
  readonly onCancel: () => void;
}

interface ScrollSpeedChoiceOption extends ChoiceOption {
  readonly lines: WheelScrollLines;
}

function buildScrollSpeedOptions(
  currentValue: WheelScrollLines,
): readonly ScrollSpeedChoiceOption[] {
  const options: ScrollSpeedChoiceOption[] = WHEEL_SCROLL_PRESETS.map((lines) => ({
    value: String(lines),
    lines,
    label: formatWheelScrollSpeedLabel(lines),
    ...(lines === 'auto'
      ? {
          description: t({
            en: 'Automatically speed up when scrolling fast.',
            zh: '快速滚动时自动加速。',
          }),
        }
      : {}),
  }));
  if (!WHEEL_SCROLL_PRESETS.some((preset) => preset === currentValue)) {
    options.push({
      value: String(currentValue),
      lines: currentValue,
      label: t({
        en: `${formatWheelScrollSpeedLabel(currentValue)} (custom)`,
        zh: `${formatWheelScrollSpeedLabel(currentValue)}（自定义）`,
      }),
      description: t({ en: 'Custom value from tui.toml.', zh: '来自 tui.toml 的自定义值。' }),
    });
  }
  return options;
}

export class ScrollSpeedSelectorComponent extends ChoicePickerComponent {
  constructor(opts: ScrollSpeedSelectorOptions) {
    const options = buildScrollSpeedOptions(opts.currentValue);
    super({
      title: t({ en: 'Scroll speed', zh: '滚动速度' }),
      options,
      currentValue: String(opts.currentValue),
      onSelect: (value) => {
        const matched = options.find((option) => option.value === value);
        if (matched !== undefined) opts.onSelect(matched.lines);
      },
      onCancel: opts.onCancel,
    });
  }
}
