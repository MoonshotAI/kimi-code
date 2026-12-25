import type { LocalizedText } from '#/tui/i18n';

export interface ToolbarTip {
  readonly text: LocalizedText;
  readonly solo?: boolean;
  readonly priority?: number;
}

export const WORKING_TIPS: readonly ToolbarTip[] = [
  {
    text: {
      en: 'ctrl-s to add guidance without waiting for the turn to finish',
      zh: 'ctrl-s 随时补充指示，不用等本轮结束',
    },
    priority: 2,
    solo: true,
  },
  {
    text: {
      en: '/tasks to check agent activity and background tasks',
      zh: '/tasks 查看 Agent 活动和后台任务',
    },
    priority: 2,
  },
  { text: { en: '/init: generate AGENTS.md', zh: '/init 生成 AGENTS.md' }, priority: 2 },
  {
    text: {
      en: '/plugins: manage plugins — try the "Kimi Datasource" for reliable financial, economic, and academic data',
      zh: '/plugins 管理插件，试试「Kimi Datasource」，获取可靠的金融、经济和学术数据',
    },
    solo: true,
    priority: 3,
  },
  {
    text: {
      en: 'ask Kimi to schedule tasks, e.g. "remind me at 5pm"',
      zh: '可以让 Kimi 定时做事，比如「下午 5 点提醒我」',
    },
    solo: true,
    priority: 3,
  },
  {
    text: {
      en: '/sessions to browse and resume earlier sessions',
      zh: '/sessions 浏览并恢复之前的会话',
    },
    solo: true,
  },
  {
    text: {
      en: '/goal for multi-step work with a clear finish line',
      zh: '/goal 适合步骤多、完成标准明确的任务',
    },
    priority: 2,
    solo: true,
  },
  {
    text: {
      en: '/goal next to queue follow-up work while the current goal keeps running',
      zh: '/goal next 添加后续目标，不影响当前目标继续运行',
    },
    solo: true,
  },
  {
    text: { en: '/web: use the Web UI for a better experience', zh: '/web 打开 Web UI，体验更好' },
    solo: true,
  },
  { text: { en: '@: mention files', zh: '@ 引用文件' }, priority: 2 },
  { text: { en: '! to run a shell command', zh: '! 运行 Shell 命令' }, priority: 2 },
];

export const TRANSCRIPT_GROUPING_TIP: ToolbarTip = {
  text: {
    en: 'click a group summary to reveal every tool call',
    zh: '点击分组摘要，查看其中每个工具调用',
  },
  priority: 2,
};

export const ALL_TIPS: readonly ToolbarTip[] = [
  ...WORKING_TIPS,
  { text: { en: 'shift+enter: newline', zh: 'shift+enter 换行' } },
  { text: { en: 'ctrl+c: cancel', zh: 'ctrl+c 取消' } },
  { text: { en: '/theme to switch the terminal UI theme', zh: '/theme 切换终端界面主题' } },
  {
    text: {
      en: '/auto when you want Kimi to handle approvals and keep going; only plans in Plan mode wait for you',
      zh: '/auto 让 Kimi 自动处理审批、一直做下去，只有 Plan 模式下的计划会等你审阅',
    },
  },
  {
    text: {
      en: '/yolo to skip most approvals for trusted batch work, only use it in repos you trust',
      zh: '/yolo 跳过大部分审批，适合批量任务，只在信任的仓库里使用',
    },
  },
  { text: { en: '/help: show commands', zh: '/help 查看命令' } },
  {
    text: {
      en: '/compact compresses context when it gets long',
      zh: '上下文太长时，用 /compact 压缩',
    },
    priority: 2,
  },
  {
    text: {
      en: 'ctrl-o to hide or reveal tool output switching between a clean chat view and full execution details',
      zh: 'ctrl-o 收起或展开工具输出，在简洁对话和完整执行细节之间切换',
    },
    priority: 2,
  },
  {
    text: {
      en: 'shift-tab to Plan mode to review the approach before Kimi edits files.',
      zh: 'shift-tab 进入 Plan 模式，在 Kimi 修改文件前先审阅方案。',
    },
    priority: 2,
  },
  { text: { en: '/model: switch model', zh: '/model 切换模型' }, priority: 2 },
];
