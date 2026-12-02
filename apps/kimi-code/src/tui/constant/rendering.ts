// Continuation indent for transcript rows that use a two-cell leading marker.
export const MESSAGE_INDENT = '  ';

// OSC 133 semantic-zone markers (FinalTerm/shell-integration protocol):
// zero-width escape sequences prefixed onto the first/last rendered line of
// transcript messages. The fullscreen renderer strips them at paint and uses
// the A marker for previous/next-prompt navigation (Ctrl-Shift-Up/Down); in
// regular mode they pass through to native scrollback invisibly.
export const OSC133_ZONE_START = '\u001B]133;A\u0007';
export const OSC133_ZONE_END = '\u001B]133;B\u0007';
export const OSC133_ZONE_FINAL = '\u001B]133;C\u0007';

// Outer left/right padding applied to the transcript, panels, and the
// statusline so the chrome's left edge lines up with the input box's
// interior (the `>` prompt). The editor itself stays at column 0 — its
// vertical borders are the visual anchor everything else aligns against.
export const CHROME_GUTTER = 1;

// Shared preview caps used by thinking, tool results, and shell snippets.
export const RESULT_PREVIEW_LINES = 3;
// Collapsed row cap for a finished `!` shell command's output card.
export const SHELL_OUTPUT_PREVIEW_LINES = 10;
export const THINKING_PREVIEW_LINES = 2;
export const COMMAND_PREVIEW_LINES = 10;
export const NOTIFY_PANEL_PAGE_LINES = 8;

// The ellipsis marking a single-row line (card header, outcome row) that was
// cut to the terminal width or that stands in for hidden output lines.
export const TRUNCATION_ELLIPSIS = '…';
// ANSI escape sequences (CSI, OSC) — tool output can carry them — that a
// width-aware cut must treat as zero-width atomic units: never counted toward
// the budget, never split in half.
export const ANSI_ESCAPE_PATTERN =
  /\u001B(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;
// Code units a single terminal cell may hold before a tail-preserving cut's
// window can no longer see it: a ZWJ family emoji is about eleven per two
// cells, and combining sequences run longer.
export const TAIL_WINDOW_UNITS_PER_CELL = 16;
// Left indent of a collapsed tool card's outcome rows, aligning them with
// the message-body indent.
export const OUTCOME_ROW_INDENT = '  ';
// Non-empty output lines a collapsed tool card shows in full before it falls
// back to one telling outcome row.
export const OUTCOME_MAX_LINES = 3;
// Path samples a collapsed Grep/Glob card lists in its glance row before
// counting the rest as "+N more".
export const OUTCOME_GLANCE_SAMPLES = 3;

// Cap on the step-retry detail line under the waiting spinner, so huge
// provider error bodies (occasionally whole HTML error pages) can't flood
// the activity pane.
export const RETRY_DETAIL_MAX_CHARS = 160;
// Left indent (cells) for the detail line under the waiting spinner, aligning
// it with the label text: 1 (the spinner Text's own paddingX) + 2 (moon
// frame) + 1 (space between frame and label).
export const ACTIVITY_DETAIL_INDENT = 4;

// Retention caps for the subagent activity store (background-agent detail
// view): only the most recent steps are kept, older steps are discarded
// whole, and per-step text / per-call output keep bounded tails.
export const MAX_SUBAGENT_ACTIVITY_STEPS = 20;
export const SUBAGENT_STEP_TEXT_TAIL_CHARS = 4000;
export const SUBAGENT_TOOL_OUTPUT_MAX_CHARS = 8000;
// Cap on individual string argument values kept in a record (Write/Edit
// carry whole-file contents). Only header summaries and the Edit/Write line
// chips read args, so long values are truncated; chips become approximate
// beyond the cap.
export const SUBAGENT_ARG_STRING_MAX_CHARS = 16 * 1024;
// The foreground subagent card only ever shows a two-row window of the child
// agent's streamed text, so the transcript keeps a bounded trailing slice for
// display. Wrapping cost then stays flat instead of growing with the whole
// run's output.
export const SUBAGENT_PREVIEW_TEXT_MAX_CHARS = 8000;

// Sub-tool activity records kept per Agent card. A subagent making hundreds of
// tool calls would otherwise retain every sub-call and its output; only the
// most recent records are read, so older ones are evicted.
export const MAX_SUB_TOOL_ACTIVITIES = 32;

// Retention caps for the swarm progress estimator's per-member history:
// accepted tool-call samples feed the local-rate kernel, and the seen-id set
// only dedupes repeated/replayed records.
export const MAX_ESTIMATOR_TOOL_CALL_SAMPLES = 256;
export const MAX_ESTIMATOR_SEEN_TOOL_CALLS = 2048;

// Retention caps for an agent-swarm member's terminal-state label: terminal
// cells render a single-line label, so only a bounded prefix of the final
// output is worth keeping. Display width alone does not bound memory — ANSI
// sequences and zero-width graphemes add unbounded code units within a
// single column — so the retained label is capped by storage length as well.
export const MAX_FINAL_OUTPUT_LABEL_CHARS = 400;
export const MAX_FINAL_OUTPUT_LABEL_CODE_UNITS = 2_000;

// Animation frames are shared by the login/update loaders and live thinking.
export const BRAILLE_SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const BRAILLE_SPINNER_INTERVAL_MS = 80;

export const TRANSCRIPT_GROUP_SWEEP_START_DELAY_MS = 600;
export const TRANSCRIPT_GROUP_SWEEP_INTERVAL_MS = 4_000;
export const TRANSCRIPT_GROUP_SWEEP_DURATION_MS = 1_600;
export const TRANSCRIPT_GROUP_SWEEP_HALF_WIDTH_RATIO = 0.2;
export const TRANSCRIPT_GROUP_SWEEP_MIN_HALF_WIDTH = 5;
export const TRANSCRIPT_GROUP_SWEEP_LIGHT_REST_TEXT_RATIO = 0.6;
export const TRANSCRIPT_GROUP_SWEEP_LIGHT_REST_MIN_CONTRAST = 4.5;
// Every 150 ms the title highlight closes half of what is left to full or off, so it fades out
// in about a second: the speed it was tuned to on 50 ms frames.
export const TRANSCRIPT_GROUP_FADE_HALF_LIFE_MS = 150;
export const TRANSCRIPT_GROUP_TAIL_ELAPSED_MS = 2_000;
export const TRANSCRIPT_GROUP_COUNT_DELAY_MS = 200;
export const TRANSCRIPT_TAIL_ENTER_MS = 1_000;
export const TRANSCRIPT_TAIL_THOUGHT_HOLD_MS = 2_000;
export const TRANSCRIPT_TAIL_MIN_NAME_COLUMNS = 12;
export const TRANSCRIPT_TAIL_TIMER_COLUMNS = ' · 99s'.length;
export const TRANSCRIPT_TAIL_THINKING_THROTTLE_MS = 150;
export const FOREGROUND_BASH_HINT_DELAY_MS = 10_000;

export const MOON_SPINNER_FRAMES = ['🌑', '🌒', '🌓', '🌔', '🌕', '🌖', '🌗', '🌘'];
export const MOON_LOADER_FRAME_MS = 120;

/**
 * How long a newly arrived mid-turn update rests on one body row before the
 * updates box advances it. Owned here with the other animation intervals: the
 * pace is copy the user reads at, not a component's private choice.
 */
export const NOTIFY_AUTOSCROLL_INTERVAL_MS = 320;

// Rows of the docked approval request body; a longer request scrolls.
export const DOCK_APPROVAL_ROWS = 6;
export const DOCK_SESSION_PICKER_ROWS = 18;
export const DOCK_UNDO_ROWS = 5;
export const DOCK_MODEL_SELECTOR_ROWS = 10;
export const DOCK_QUESTION_ROWS = 12;
export const DOCK_PREVIEW_ROWS = Number.POSITIVE_INFINITY;
