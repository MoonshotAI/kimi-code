import { applyTuiModeChoice } from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { resolveTuiMode, type TmuxControlModeProbe, type TuiMode } from '#/tui/config';
import { t, type LocalizedText } from '#/tui/i18n';
import { canShowStartupPrompt } from '#/tui/utils/startup';
import { isTuiModePromptSettled, markTuiModePromptSettled } from '#/utils/tui-mode-prompt-state';

type Env = Readonly<Record<string, string | undefined>>;

type TuiModePromptDisplay = 'prompt' | 'notice';

export type TuiModePromptDecision = TuiModePromptDisplay | 'settle' | 'none';

type TuiModePromptAction = 'switch' | 'keep' | 'dismiss' | 'displaced';

export interface TuiModePromptOptions {
  readonly env?: Env;
  readonly probeTmuxControlMode?: TmuxControlModeProbe;
  readonly stateFile?: string;
}

const TUI_MODE_PROMPT_NOTICE: LocalizedText = {
  en: 'Kimi Code CLI now officially supports fullscreen mode. Switch to get mouse support and a tidier transcript.',
  zh: 'Kimi Code CLI 现已正式支持全屏模式。切换后可以使用鼠标，对话内容也更整洁。',
};
const DEFAULT_FULLSCREEN_NOTICE_TITLE: LocalizedText = {
  en: 'Kimi Code now starts in fullscreen by default.',
  zh: 'Kimi Code 现在默认以全屏模式启动。',
};
const DEFAULT_FULLSCREEN_NOTICE_DETAIL: LocalizedText = {
  en: "To keep the conversation in your terminal's scrollback, choose Regular in /settings → TUI mode.",
  zh: '想把对话留在终端的滚动缓冲区里，可以在 /settings → TUI 模式中选择「常规」。',
};

export function decideTuiModePrompt(
  configuredMode: TuiMode | undefined,
  runningMode: TuiMode,
  env: Env = process.env,
  probeTmuxControlMode?: TmuxControlModeProbe,
): TuiModePromptDecision {
  if (configuredMode === undefined) return runningMode === 'fullscreen' ? 'notice' : 'settle';
  if (configuredMode === 'fullscreen') return 'settle';
  const { mode, overriddenByEnv } = resolveTuiMode('fullscreen', env, probeTmuxControlMode);
  if (overriddenByEnv === true) return mode === 'fullscreen' ? 'settle' : 'none';
  return mode === 'fullscreen' ? 'prompt' : 'none';
}

function isPending(phase: string): phase is TuiModePromptDisplay {
  return phase === 'prompt' || phase === 'notice';
}

export class TuiModePromptController {
  private phase: 'idle' | 'checking' | TuiModePromptDisplay | 'done' = 'idle';
  private scheduled = false;

  constructor(
    private readonly host: SlashCommandHost & { readonly aborted: boolean },
    private readonly options: TuiModePromptOptions = {},
  ) {}

  async run(): Promise<void> {
    if (this.phase !== 'idle') return;
    this.phase = 'checking';
    const { env, probeTmuxControlMode, stateFile } = this.options;
    if (await isTuiModePromptSettled(stateFile)) {
      this.phase = 'done';
      return;
    }
    const { appState, ui } = this.host.state;
    const decision = decideTuiModePrompt(appState.tuiMode, ui.mode, env, probeTmuxControlMode);
    if (isPending(decision)) {
      this.phase = decision;
      this.retry();
      return;
    }
    this.phase = 'done';
    if (decision === 'settle') this.markSettled();
  }

  retry(): void {
    if (!isPending(this.phase) || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      void this.host.waitForSessionAssembly().then(
        () => {
          setImmediate(() => {
            this.scheduled = false;
            this.showWhenReady();
          });
        },
        () => {
          this.scheduled = false;
        },
      );
    });
  }

  private showWhenReady(): void {
    const pending = this.phase;
    if (!isPending(pending) || this.host.aborted || !canShowStartupPrompt(this.host)) return;
    this.phase = 'done';
    if (!this.markSettled()) return;
    const { tuiMode } = this.host.state.appState;
    if (pending === 'notice' && tuiMode === undefined) {
      this.host.track('tui_mode_default_notice_shown', {});
      this.host.showNotice(t(DEFAULT_FULLSCREEN_NOTICE_TITLE), t(DEFAULT_FULLSCREEN_NOTICE_DETAIL));
    }
    if (pending === 'prompt' && tuiMode === 'regular') this.showPrompt();
  }

  private markSettled(): boolean {
    try {
      markTuiModePromptSettled(this.options.stateFile);
      return true;
    } catch {
      return false;
    }
  }

  private showPrompt(): void {
    const { host } = this;
    let finished = false;
    const finish = (action: TuiModePromptAction): void => {
      if (finished) return;
      finished = true;
      if (action !== 'displaced') host.restoreEditor();
      host.track('tui_mode_prompt_action', { action });
      if (action === 'switch') void applyTuiModeChoice(host, 'fullscreen');
    };
    host.track('tui_mode_prompt_shown', {});
    host.mountEditorReplacement(
      new ChoicePickerComponent({
        title: t({ en: 'Fullscreen mode is here', zh: '全屏模式来了' }),
        notice: { markdown: t(TUI_MODE_PROMPT_NOTICE) },
        options: [
          { value: 'switch', label: t({ en: 'Switch to fullscreen', zh: '切换到全屏模式' }) },
          {
            value: 'keep',
            label: t({ en: 'Keep regular mode', zh: '继续使用常规模式' }),
            description: t({
              en: 'Change it anytime in /settings → TUI mode',
              zh: '随时可以在 /settings → TUI 模式中更改',
            }),
          },
        ],
        currentValue: 'keep',
        initialValue: 'switch',
        spaceSelect: false,
        onSelect: (value) => finish(value === 'switch' ? 'switch' : 'keep'),
        onCancel: () => finish('dismiss'),
      }),
      () => finish('displaced'),
    );
  }
}
