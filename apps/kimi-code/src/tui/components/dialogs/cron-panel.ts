import { parseCronExpression } from '@moonshot-ai/agent-core-v2';
import {
  Container,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { centeredWindow } from '#/tui/utils/paging';

export interface CronTaskView {
  readonly id: string;
  readonly cron: string;
  readonly prompt: string;
  readonly recurring: boolean;
  readonly nextFireAt: number | null;
}

export interface CronPanelOptions {
  readonly tasks: readonly CronTaskView[];
  readonly onRefresh: () => Promise<readonly CronTaskView[]>;
  readonly onCreate: (input: {
    readonly cron: string;
    readonly prompt: string;
    readonly recurring: boolean;
  }) => Promise<CronTaskView>;
  readonly onDelete: (id: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly onError: (message: string) => void;
  /**
   * Terminal height, when the host can supply it. Tasks render one line
   * each with no paging of their own, so a long task list pushes the key
   * hints off a short terminal; with a height the visible window fits the
   * terminal and centers on the selection. Absent → a fixed window.
   */
  readonly terminalRows?: () => number;
}

/** Task rows shown at once when the host reports no terminal height. */
const DEFAULT_VISIBLE_TASKS = 12;

function formatFireTime(ms: number | null): string {
  if (ms === null) return '—';
  return new Date(ms).toLocaleString();
}

function promptText(text: string, width: number): string {
  const single = text.replaceAll(/\s+/g, ' ').trim();
  if (single.length === 0) return '—';
  return truncateToWidth(single, Math.max(8, width), '…');
}

export class CronPanelComponent extends Container implements Focusable {
  focused = false;

  private readonly opts: CronPanelOptions;
  private tasks: CronTaskView[];
  private selected = 0;
  private mode: 'list' | 'form' = 'list';
  private confirmDeleteId: string | undefined;
  private busy = false;
  private errorText: string | undefined;
  private formField = 0;
  private readonly cronInput = new Input({
    prompt: '',
    placeholder: t('tui.cron.cronPlaceholder'),
  });
  private readonly promptInput = new Input({
    prompt: '',
    placeholder: t('tui.cron.promptPlaceholder'),
  });
  private recurring = true;

  constructor(opts: CronPanelOptions) {
    super();
    this.opts = opts;
    this.tasks = [...opts.tasks];
  }

  handleInput(data: string): void {
    if (this.busy) return;
    if (this.mode === 'form') {
      this.handleFormInput(data);
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.opts.onClose();
      return;
    }
    if (this.confirmDeleteId !== undefined) {
      if (data === 'y' || data === 'Y') {
        void this.deleteTask(this.confirmDeleteId);
      } else {
        this.confirmDeleteId = undefined;
        this.invalidate();
      }
      return;
    }
    const selected = this.tasks[this.selected];
    if (matchesKey(data, Key.up)) {
      this.selected = Math.max(0, this.selected - 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selected = Math.min(Math.max(0, this.tasks.length - 1), this.selected + 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.pageUp)) {
      this.selected = Math.max(0, this.selected - this.visibleTaskCount());
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.pageDown)) {
      this.selected = Math.min(
        Math.max(0, this.tasks.length - 1),
        this.selected + this.visibleTaskCount(),
      );
      this.invalidate();
      return;
    }
    if (data === 'n' || data === 'N') {
      this.startForm();
      return;
    }
    if ((data === 'x' || data === 'X') && selected !== undefined) {
      this.confirmDeleteId = selected.id;
      this.invalidate();
      return;
    }
    if (data === 'r' || data === 'R') {
      void this.refresh();
    }
  }

  private startForm(): void {
    this.mode = 'form';
    this.formField = 0;
    this.cronInput.setValue('');
    this.promptInput.setValue('');
    this.recurring = true;
    this.errorText = undefined;
    this.invalidate();
  }

  private handleFormInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.mode = 'list';
      this.errorText = undefined;
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.enter)) {
      void this.submitForm();
      return;
    }
    if (matchesKey(data, Key.tab) || matchesKey(data, Key.down)) {
      this.formField = Math.min(2, this.formField + 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.shift('tab')) || matchesKey(data, Key.up)) {
      this.formField = Math.max(0, this.formField - 1);
      this.invalidate();
      return;
    }
    if (this.formField === 0) {
      this.cronInput.handleInput(data);
      this.invalidate();
      return;
    }
    if (this.formField === 1) {
      this.promptInput.handleInput(data);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.space)) {
      this.recurring = !this.recurring;
      this.invalidate();
    }
  }

  private async submitForm(): Promise<void> {
    const cron = this.cronInput.getValue().trim();
    const prompt = this.promptInput.getValue().trim();
    if (cron.length === 0 || prompt.length === 0) {
      this.errorText = t('tui.cron.required');
      this.invalidate();
      return;
    }
    try {
      parseCronExpression(cron);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errorText = t('tui.cron.invalidCron', { message });
      this.invalidate();
      return;
    }
    this.busy = true;
    try {
      const created = await this.opts.onCreate({ cron, prompt, recurring: this.recurring });
      this.mode = 'list';
      await this.refresh();
      const index = this.tasks.findIndex((task) => task.id === created.id);
      if (index !== -1) this.selected = index;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errorText = message;
      this.opts.onError(message);
    } finally {
      this.busy = false;
      this.invalidate();
    }
  }

  private async deleteTask(id: string): Promise<void> {
    this.busy = true;
    try {
      const deleted = await this.opts.onDelete(id);
      if (deleted) {
        this.confirmDeleteId = undefined;
        await this.refresh();
      } else {
        this.errorText = t('tui.cron.notFound');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errorText = message;
      this.opts.onError(message);
    } finally {
      this.confirmDeleteId = undefined;
      this.busy = false;
      this.invalidate();
    }
  }

  private async refresh(): Promise<void> {
    this.busy = true;
    try {
      this.tasks = [...(await this.opts.onRefresh())];
      this.selected = Math.min(this.selected, Math.max(0, this.tasks.length - 1));
      this.errorText = undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.errorText = message;
      this.opts.onError(message);
    } finally {
      this.busy = false;
      this.invalidate();
    }
  }

  override render(width: number): string[] {
    const lines: string[] = [currentTheme.boldFg('primary', t('tui.cron.title'))];
    if (this.errorText !== undefined) {
      lines.push(currentTheme.fg('warning', this.errorText));
    }
    if (this.mode === 'form') {
      lines.push(currentTheme.fg('textDim', t('tui.cron.formHint')));
      lines.push(currentTheme.boldFg(this.formField === 0 ? 'accent' : 'textDim', t('tui.cron.fieldCron')));
      lines.push(...this.cronInput.render(width));
      lines.push(currentTheme.boldFg(this.formField === 1 ? 'accent' : 'textDim', t('tui.cron.fieldPrompt')));
      lines.push(...this.promptInput.render(width));
      lines.push(
        currentTheme.boldFg(
          this.formField === 2 ? 'accent' : 'textDim',
          `${t('tui.cron.fieldRecurring')}: ${this.recurring ? t('tui.cron.yes') : t('tui.cron.no')}`,
        ),
      );
      lines.push(currentTheme.fg('textDim', t('tui.cron.formKeys')));
      return lines;
    }
    if (this.tasks.length === 0) {
      lines.push(currentTheme.fg('textDim', t('tui.cron.empty')));
    } else {
      const view = centeredWindow(this.tasks.length, this.selected, this.visibleTaskCount());
      if (view.start > 0) {
        lines.push(
          currentTheme.fg('textDim', t('tui.cron.moreAbove', { count: String(view.start) })),
        );
      }
      for (let index = view.start; index < view.end; index++) {
        const task = this.tasks[index]!;
        const marker = index === this.selected ? SELECT_POINTER : ' ';
        const repeat = task.recurring ? t('tui.cron.recurring') : t('tui.cron.once');
        const schedule = `${task.cron}  ${formatFireTime(task.nextFireAt)}  ${repeat}`;
        lines.push(
          `${marker} ${schedule}  ${currentTheme.fg('textDim', promptText(task.prompt, Math.max(10, width - visibleWidth(schedule) - 6)))}`,
        );
      }
      if (view.end < this.tasks.length) {
        lines.push(
          currentTheme.fg(
            'textDim',
            t('tui.cron.moreBelow', { count: String(this.tasks.length - view.end) }),
          ),
        );
      }
    }
    if (this.confirmDeleteId !== undefined) {
      lines.push(currentTheme.fg('warning', t('tui.cron.confirmDelete')));
    }
    lines.push(currentTheme.fg('textDim', t('tui.cron.keys')));
    if (this.busy) lines.push(currentTheme.fg('textDim', t('tui.cron.busy')));
    return lines;
  }

  /**
   * Task rows that fit the terminal: the height minus title, error, confirm,
   * both scroll indicators and the key/busy lines. Without a reported
   * height, {@link DEFAULT_VISIBLE_TASKS}.
   */
  private visibleTaskCount(): number {
    const terminalRows = this.opts.terminalRows?.();
    if (terminalRows === undefined || !Number.isFinite(terminalRows) || terminalRows <= 0) {
      return DEFAULT_VISIBLE_TASKS;
    }
    return Math.max(1, Math.floor(terminalRows) - 7);
  }
}
