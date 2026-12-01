import { Container, Text } from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { SHELL_OUTPUT_PREVIEW_LINES } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { formatBashOutputForDisplay, sanitizeShellOutput } from '#/tui/utils/shell-output';

import { TruncatedOutputComponent } from './tool-renderers/truncated';

const RUNNING_TAIL_LINES = 5;
const TIMER_INTERVAL_MS = 1000;
// Cap the live running buffer so a command that spews output for minutes can't
// grow memory without bound or make every render re-strip a multi-MB string.
// Only affects the transient running tail; the final view uses the full
// captured stdout/stderr passed to finish(). When the cap drops older output,
// the expanded running view says so via the truncation notice.
const MAX_COMBINED_CHARS = 256 * 1024;
const KEEP_COMBINED_CHARS = 64 * 1024;
// A control sequence can straddle two chunks, so a trailing unterminated one
// stays raw until the next chunk completes it. Past this length the raw tail is
// stripped as it stands instead of being held back forever.
const MAX_PENDING_SEQUENCE_CHARS = 4096;
// A sequence that starts the buffer: OSC (BEL or ST), CSI, or a short ESC
// sequence. `[` and `]` are left out of the short form because they open the
// two long ones, which are only complete once their terminator arrives.
const COMPLETE_SEQUENCE_AT_START =
  /^\u001B(?:\][\s\S]*?(?:\u0007|\u001B\\)|\[[0-9:;<=>?]*[ -/]*[@-~]|[ -/][0-~]|[0-Z\\^-~])/;

/**
 * Live view for a user-initiated `!` shell command. Two phases:
 *
 *  - running: dim, ANSI-stripped tail of the combined output (the last
 *    RUNNING_TAIL_LINES lines, or the whole buffer when expanded via
 *    ctrl+o), a `+N lines` overflow marker, an elapsed `(Xs)` timer that
 *    ticks every second, and a `(ctrl+b to run in background)` hint —
 *    matching claude-code's running card so warnings are grey rather than
 *    red while the command works.
 *  - finished: the standard `formatBashOutputForDisplay` view (stderr red only
 *    on failure) through the shared TruncatedOutputComponent — collapsed to
 *    the first SHELL_OUTPUT_PREVIEW_LINES visual rows, expanded to the full
 *    output by the global ctrl+o toggle.
 *
 * Hardened so a misbehaving command can never crash the TUI: the running
 * buffer is capped, and every render/render-request path swallows errors.
 */
export class ShellRunComponent extends Container {
  private readonly textComponent: Text;
  private finalOutput = '';
  // The raw streams behind finalOutput. formatBashOutputForDisplay bakes the
  // active palette into the text it returns, so a theme switch has to format
  // them again rather than reuse the stale colours.
  private finalStdout = '';
  private finalStderr = '';
  private finalIsError: boolean | undefined;
  // Physical line count of finalOutput, cached when it is set: hasHiddenContent()
  // runs on every frame and must not re-split a multi-MB string per call.
  private finalLines = 0;
  // Sanitized running output plus the raw tail that may still end inside a
  // control sequence. Keeping the sanitized text means an arriving chunk is
  // stripped once instead of re-stripping the whole buffer on every append.
  private clean = '';
  private pendingRaw = '';
  private combinedTruncated = false;
  private running = true;
  private backgrounded = false;
  private disposed = false;
  private expanded = false;
  // Whether the collapsed running tail leaves rows (or a capped buffer) behind; refreshed by renderText().
  private runningHidesRows = false;
  private readonly startedAt = Date.now();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly requestRender: () => void) {
    super();
    this.textComponent = new Text(this.renderText(), 0, 0);
    this.addChild(this.textComponent);
    this.timer = setInterval(() => this.tick(), TIMER_INTERVAL_MS);
  }

  append(text: string): void {
    if (this.disposed || !this.running || text.length === 0) return;
    this.pendingRaw += text;
    this.commitPending();
    if (this.clean.length + this.pendingRaw.length > MAX_COMBINED_CHARS) {
      this.clean = this.clean.slice(-KEEP_COMBINED_CHARS);
      this.combinedTruncated = true;
    }
    this.flush();
  }

  /**
   * Strip everything that no later chunk can still change, and keep the raw
   * tail that may end inside a sequence the next chunk completes.
   */
  private commitPending(): void {
    const pending = this.pendingRaw;
    if (pending.length === 0) return;
    const boundary = pendingCommitBoundary(pending);
    if (boundary <= 0) return;
    this.clean += sanitizeShellOutput(pending.slice(0, boundary));
    this.pendingRaw = pending.slice(boundary);
  }

  finish(stdout: string, stderr: string, isError?: boolean): void {
    if (this.disposed || !this.running) return;
    this.running = false;
    this.clearTimer();
    this.finalStdout = stdout;
    this.finalStderr = stderr;
    this.finalIsError = isError;
    this.finalOutput = formatBashOutputForDisplay(stdout, stderr, isError);
    this.refreshFinalLines();
    this.rebuildResult();
    this.flush();
  }

  /**
   * Whether ctrl+o would change the card: a running tail with earlier rows
   * (or a capped buffer) behind it, or a finished preview cut to its row cap.
   * Drives the footer's ctrl+o hint.
   */
  isExpanded(): boolean {
    return this.expanded;
  }

  hasHiddenContent(): boolean {
    if (this.disposed || this.backgrounded) return false;
    if (this.running) return this.runningHidesRows;
    // More physical lines than the collapsed cap is hidden for certain, even
    // for a card that finished while already expanded; a wrapped overflow
    // shows up once a collapsed render has recorded it. The preview's hint
    // row replaces the hidden rows, so a single hidden row gains nothing. The
    // count is cached with finalOutput, so the per-frame footer probe never
    // re-splits it.
    return (
      this.finalLines > SHELL_OUTPUT_PREVIEW_LINES + 1 ||
      this.children.some(
        (child) => child instanceof TruncatedOutputComponent && child.wasTruncated(),
      )
    );
  }

  finishBackgrounded(): void {
    if (this.disposed || !this.running) return;
    this.running = false;
    this.backgrounded = true;
    this.clearTimer();
    this.flush();
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  setExpanded(expanded: boolean): void {
    if (this.disposed || this.expanded === expanded) return;
    this.expanded = expanded;
    // Running and backgrounded views re-render in place; only a finished
    // card rebuilds its result component with the new state.
    if (this.running || this.backgrounded) {
      this.flush();
      return;
    }
    this.rebuildResult();
    this.flush();
  }

  /**
   * A theme switch swaps the palette, but both views bake their colours in
   * when they are built — renderText() builds the running label and
   * TruncatedOutputComponent styles its text in the constructor — while the
   * inherited invalidate() only clears render caches. Rebuild whatever is on
   * screen so the new palette takes effect in the same frame.
   */
  override invalidate(): void {
    if (!this.disposed) {
      if (this.running || this.backgrounded) {
        // Re-render the live label from the current palette. Nothing here
        // reads the caches about to be cleared, so this cannot recurse.
        this.textComponent.setText(this.renderText());
      } else {
        // Re-format before rebuilding: the stored text carries the previous
        // palette's colours, and the result component only re-styles what it
        // is handed.
        this.finalOutput = formatBashOutputForDisplay(
          this.finalStdout,
          this.finalStderr,
          this.finalIsError,
        );
        this.rebuildResult();
      }
    }
    super.invalidate();
  }

  /** Physical line count of finalOutput, cached when the output is set. */
  private refreshFinalLines(): void {
    this.finalLines = this.finalOutput.length === 0 ? 0 : this.finalOutput.split('\n').length;
  }

  // Rebuild-on-toggle, mirroring ToolCallComponent: the result component is
  // immutable, so a new expansion state means a new component instance.
  private rebuildResult(): void {
    try {
      // The formatted output may have just landed, or this may be the rebuild
      // after a theme switch; keep the cached count in step with it.
      this.refreshFinalLines();
      // Build before clearing: if the constructor throws, the old view stays.
      const next = new TruncatedOutputComponent(this.finalOutput, {
        expanded: this.expanded,
        // The stream colours are already baked into the formatted text, so
        // the component must not re-colour the whole block as an error.
        isError: false,
        maxLines: SHELL_OUTPUT_PREVIEW_LINES,
        expandHint: true,
      });
      this.clear();
      this.addChild(next);
    } catch {
      // finish() runs in a promise continuation and setExpanded() in a key
      // handler — an escaping error would surface as an unhandled rejection
      // or take down the TUI.
    }
  }

  private tick(): void {
    if (!this.running) return;
    this.flush();
  }

  private flush(): void {
    if (this.disposed) return;
    try {
      if (this.running || this.backgrounded) {
        this.textComponent.setText(this.renderText());
      }
      this.requestRender();
    } catch {
      // Never let a render/render-request error escape into a timer or event
      // handler — an uncaught exception there can take down the whole TUI.
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private renderText(): string {
    try {
      if (this.backgrounded) {
        return `  ${currentTheme.fg('textDim', t('tui.messages.shellRun.backgrounded'))}`;
      }
      const elapsed = Math.floor((Date.now() - this.startedAt) / 1000);
      const dim = (s: string): string => currentTheme.fg('textDim', s);
      const trimmed = this.clean.trimEnd();
      const lineCount = trimmed.length === 0 ? 0 : trimmed.split('\n').length;
      this.runningHidesRows = this.combinedTruncated || lineCount > RUNNING_TAIL_LINES;
      let body: string;
      let extra = 0;
      if (trimmed.length === 0) {
        body = `  ${dim('Running…')}`;
      } else if (this.expanded) {
        const notice = this.combinedTruncated
          ? `  ${dim(t('tui.messages.shellRunOutputTruncated'))}\n`
          : '';
        body =
          notice +
          trimmed
            .split('\n')
            .map((line) => `  ${dim(line)}`)
            .join('\n');
      } else {
        const lines = trimmed.split('\n');
        const tail = lines.slice(-RUNNING_TAIL_LINES);
        extra = Math.max(0, lines.length - RUNNING_TAIL_LINES);
        body = tail.map((line) => `  ${dim(line)}`).join('\n');
      }
      const timing = `  ${dim(`${extra > 0 ? `+${extra} lines ` : ''}(${elapsed}s)`)}`;
      const hint = `  ${dim(t('tui.messages.shellRun.hint'))}`;
      return `${body}\n${timing}\n${hint}`;
    } catch {
      return `  ${t('tui.messages.shellRunOutputUnavailable')}`;
    }
  }
}

/**
 * How much of a raw chunk can be sanitized on its own. A sequence that
 * straddles two chunks must be stripped as one, so an unterminated trailing
 * sequence stays raw until the next chunk completes it.
 */
function pendingCommitBoundary(pending: string): number {
  const lastEscape = pending.lastIndexOf('\u001B');
  if (lastEscape < 0) return pending.length;
  if (COMPLETE_SEQUENCE_AT_START.test(pending.slice(lastEscape))) return pending.length;
  // The last ESC may sit inside the payload of an OSC that opened earlier; an
  // open OSC holds back from its own start so the sequence is never split.
  const oscStart = pending.lastIndexOf('\u001B]');
  const start =
    oscStart >= 0 && oscStart < lastEscape && !COMPLETE_SEQUENCE_AT_START.test(pending.slice(oscStart))
      ? oscStart
      : lastEscape;
  if (pending.length - start > MAX_PENDING_SEQUENCE_CHARS) return pending.length;
  return start;
}
