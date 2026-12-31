import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import {
  kimiCliCommand,
  NETWORK_GUARD_PRELOAD,
  networkGuardEnv,
  readNetworkViolations,
  STALL_PRELOAD,
  stallWatchEnv,
  TIMEOUTS,
  until,
  WaitTimeoutError,
} from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, PLAIN_MODEL, type ModelRequest } from '@moonshot-ai/testkit/model';
import type { IPty } from 'node-pty';

import type { DriverEvidence } from '../support/record-data';
import { saidIn, toolsUsed, turnsProblem, type Said, type ShownConversation, type ShownEntry, type ShownTurn } from '../support/shown-turns';
import {
  APPROVAL_PENDING,
  APPROVAL_SUBAGENT,
  describeApproval,
  describeTodos,
  describeTool,
  firstPromptOf,
  namesFile,
  PERMISSION_MODE_NAMES,
  PLAN_REVIEW_PENDING,
  QUESTION_PENDING,
  type RetryingOptions,
  UnexpectedTranscriptText,
  waitOutcome,
  wantedOutput,
  describeChanges,
  missingChanges,
  wrongSubagent,
  type ApprovalExpectation,
  type Control,
  type ChangedLines,
  type TargetedToolExpectation,
  type TaskExpectation,
  type TaskStatus,
  type TodoItem,
  type TodoStatus,
  type WaitExpectation,
  type WaitOutcome,
  type ApprovalToolName,
  type ApproveOptions,
  type CaretExpectation,
  type ComposerKey,
  type Diagnostic,
  type Frame,
  type PermissionMode,
  type GoalAction,
  type GoalState,
  type InstallPluginOptions,
  type KimiAccount,
  type SignInEnding,
  type PlanModeState,
  type Reopen,
  type ReopenState,
  type SessionPick,
  type SurfaceDriver,
  StartupFailure,
  type SurfaceLaunch,
  type SwarmModeState,
  type SwitchOptions,
  type TakeOverAnswer,
  type SessionMode,
  type ToolExpectation,
  type ToolName,
  type ToolStatus,
  type WindowSize,
} from '../support/verbs';
import { mismatch, observe, ObservedMismatch, sameRows } from './observation';
import { CastRecorder, recordMode, REPLAY_TYPES, SECOND_TERMINAL_CAST, type Recording } from '../support/replay';
import { productEnv } from './environment';
import { COMMON_MODELS } from '../support/kimi-models';
import { describeUsage, usageMismatch, type ShownUsage } from '../support/context-usage';
import { hasTaskAbove, lastEntryStopsTheTurn, mayRead, pinnedProvesSent, promptBlockedSince, rowsSince, squash, taskDetails, TURN_STOPPED, WORKTREE_FORM_HINT, WORKTREE_FORM_TITLE, worktreeForm, worktreeLayer, worktreePanel, type WorktreeRow } from './tui-evidence';
import { offlineStubs } from './offline';
import { typedCommand, windowsLauncher } from './windows-console';
import type { WindowsStartup } from './tui-startup';
import { MissingPlugin } from './plugin-list';
import { sessionMismatch } from './session-list';
import { approveAuthorizationPage, authorizationPageTitle, loadSignInPage, standInBrowser, type StandInBrowser } from './system-browser';
import { lagged } from './terminal-lag';
import { killTerminal, loadNodePty } from './terminal-process';

const TERMINAL_NAME = 'xterm-256color';
const TERMINAL_SIZES: Readonly<Record<WindowSize, { readonly columns: number; readonly rows: number }>> = {
  normal: { columns: 120, rows: 40 },
  narrow: { columns: 60, rows: 40 },
  tall: { columns: 120, rows: 60 },
  small: { columns: 80, rows: 24 },
};
const COLUMNS = TERMINAL_SIZES.normal.columns;
const ROWS = TERMINAL_SIZES.normal.rows;
const SCROLLBACK_LINES = 1000;
const OUTPUT_TAIL = 64 * 1024;
const RECENT_INPUTS = 12;
const RAW_OUTPUT_TAIL = 8 * 1024;
const MISSING_EXIT_MARKER = 'The launcher exited without reporting the CLI exit code.';

const FULL_REDRAW = process.platform === 'win32' ? '\x1b[2J\x1b[3J' : '\x1b[2J\x1b[H\x1b[3J';
const FRAME_END = '\x1b[?2026l';
const KITTY_KEYBOARD = /\x1b\[([<=>?])(\d*)(?:;(\d*))?u/g;
const MODIFY_OTHER_KEYS = /\x1b\[>4(?:;(\d*))?m/g;
const KITTY_DISAMBIGUATE = 1;
const KITTY_EVENT_TYPES = 2;
const KITTY_EMULATED_FLAGS = 7;
const KITTY_LEGACY_RELEASES: Readonly<Record<string, string>> = {
  '\x1b[A': '\x1b[1;1:3A',
  '\x1b[B': '\x1b[1;1:3B',
  '\x1b[C': '\x1b[1;1:3C',
  '\x1b[D': '\x1b[1;1:3D',
  '\x1b[5~': '\x1b[5;1:3~',
  '\x1b[1;5F': '\x1b[1;5:3F',
};
const KITTY_SEQUENCE_LONGEST = 16;
const KITTY_KEYS: Readonly<Record<string, { readonly code: number; readonly modifiers: number }>> = {
  '\n': { code: 13, modifiers: 2 },
  '\x1b': { code: 27, modifiers: 1 },
  '\x1b[Z': { code: 9, modifiers: 2 },
  '\x1bs': { code: 115, modifiers: 3 },
  '\x03': { code: 99, modifiers: 5 },
  '\x04': { code: 100, modifiers: 5 },
  '\x0f': { code: 111, modifiers: 5 },
  '\x11': { code: 113, modifiers: 5 },
  '\x13': { code: 115, modifiers: 5 },
  '\x02': { code: 98, modifiers: 5 },
  '\x18': { code: 120, modifiers: 5 },
  '\x0e': { code: 110, modifiers: 5 },
  '\x1bv': { code: 118, modifiers: 3 },
};
const MOUSE_PRESS = 0;
const MOUSE_DRAG = 32;
const BEGIN_FRAME = '\x1b[?2026h';
const END_FRAME = '\x1b[?2026l';
const CLEAR_SCREEN = '\x1b[2J';
const INPUT_BARRIER = 'x';
const DIALOG_CHOICE = /^(?:▶ \d+\. |→ \[\d+\] )/;
const TERMINAL_ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|(?![[\]PX^_])[@-Z\\-_])/g;
const INCOMPLETE_ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*|[\]PX^_][^\x07\x1b]*\x1b?)?$/;
const RESTORED_MODES = ['icanon', 'echo'] as const;

const KEYS = {
  enter: '\r',
  escape: '\x1b',
  interrupt: '\x03',
  quit: '\x04',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  rejectWithFeedback: '4',
  togglePlanMode: '\x1b[Z',
  focusIn: '\x1b[I',
  focusOut: '\x1b[O',
  toggleDetails: '\x0f',
  backspace: '\x7f',
  newLine: '\n',
  pageUp: '\x1b[5~',
  scrollToBottom: '\x1b[1;5F',
  queue: '\x11',
  steer: '\x13',
  background: '\x02',
  complete: '\t',
  stopTask: 's',
  confirmStop: 'y',
  deleteSession: '\x18',
  newWorktree: '\x0e',
  deleteWorktree: '\x18',
  confirmDelete: 'y',
  pasteImage: '\x16',
  pasteWindowsImage: '\x1bv',
  sessionOnly: '\x1bs',
  nextTab: '\t',
  togglePlugin: ' ',
  removePlugin: 'd',
} as const;

const KEY_INTERVAL_MS = 10;
const USER_MARK = '❯';
const WORKTREE_COMMAND = '/worktree';
const WORKTREE_FORM_HELP = 'Leave Name empty for a generated name. Base takes a branch, tag, or commit.';
const WORKTREE_SESSION_HINT = '←→ choose · Tab next field';
const WORKTREE_START_NEW = '[ Start new ]';
const WORKTREE_ENTERED = /(?:Entered worktree|Now working in worktree) \S/;
const WORKTREE_KEEP = 'Keep it';
const WORKTREE_DELETE = 'Delete worktree';
const DONE_MARK = '●';
const FAILED_MARK = '✗';
const SHELL_MARK = '$';
const TRANSCRIPT_MARKS = [USER_MARK, DONE_MARK, FAILED_MARK, SHELL_MARK] as const;
const ENTRY_INDENT = ' ';

const APPROVAL_HINT = '↵ confirm';
const PLAN_MODE_BADGE = /^(?:(?:Never Ask|Ask When Needed) )?plan(?: |$)/;
const CONTROL_STRING = /\x1b[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const WINDOW_TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const OPEN_CONTROL_STRING = /\x1b(?:$|[\]P_^X]|\[\??\d*$)/;
const FOCUS_REPORTING = /\x1b\[\?1004([hl])/g;
const MOUSE_REPORTING = /\x1b\[\?1006([hl])/g;
const CLICK_AGAIN_MS = 400;
const WHEEL_UP = 64;
const WHEEL_DOWN = 65;
const APPROVAL_CHOICE = /^(▶ )?\d+\. (.+)$/;
const APPROVE_ONCE_CHOICE = 'Approve once';
const APPROVE_FOR_SESSION_CHOICE = 'Approve for this session';
const APPROVAL_RULE = /^─+$/;
const EDITOR_TOP = /^╭─+(?: ↑ \d+ more ─+)?╮$/;
const EDITOR_PROMPT = '│ >';
const EDITOR_BOTTOM = /^╰─+(?: ↓ \d+ more ─+)?╯$/;
const EDITOR_HIDDEN_ROWS = / [↑↓] \d+ more /;
const EDITOR_SCROLLED_ROW = /[│┃█]│$/;
const PASTE_PLACEHOLDER = /\[paste #\d+ (?:\+\d+ lines|\d+ chars)\]/g;
const TYPED_TEXT_SETTLES_MS = 150;
const SHELL_MODE_TOP = /^╭ ! shell mode ─+╮$/;
const SHELL_MODE_KEY = '!';
const SHELL_RUNNING_HINT = '(ctrl+b to run in background)';
const SHELL_OUTPUT_INDENT = '   ';
const IMAGE_PLACEHOLDER = /^\[image #\d+ \(\d+×\d+\)\]$/;
const UNDO_PICKER_TITLE = 'Select messages to undo';
const UNDO_PICKER = 'Enter select · Esc cancel';
const UNDO_FAILED = 'Failed to undo:';
const ACTIVITY = /^[\u{1F311}-\u{1F318}\u2800-\u28FF]/u;
const READ_GROUP = /^Read(?:ing)? \d+ files?…?(?: · .*)?$/;
const TOOL_CARD =
  /^(?:(?:Used|Using|Truncated) [A-Za-z][\w.-]*(?: \(.*\))?|Ran a command|Running a command|Read(?:ing)? \d+ files?…?|Collected your answers|Waiting for your input|Could not collect your input|Start(?:ed|ing) background question|(?:Waiting for (?:any )?background task|Waited for (?:a )?background task|Wait interrupted by new input|Wait timed out)(?: \([^)]*\))?|No background tasks running)(?: · .*)?$/;
const MENTION_CHOICE = /^│\s*(→ )?([^\s│]+)(?:\s{2,}([^\s│]+(?: [^\s│]+)*))?\s*│$/;
const GROUP_MEMBER_LINE = /^[├└]─ (.+?)(?: · (.+))?$/;
const READ_GROUP_PENDING = 'reading…';
const READ_GROUP_FAILED = 'failed';
const TURN_COMPLETED = 'Worked for ';
const BACKGROUND_WORK = /\[\d+ (?:tasks?|agents?) running\]/g;
const DIFF_ROW = /^\d+ ([+-]) (.*)$/;
const TURN_FAILED = 'Error: [';
const FAILURE_CODE_END = '] ';
const FAILURE_HINT = 'If this persists, run `/export-debug-zip`';
const APPROVED = 'Approved: ';
const APPROVED_FOR_SESSION = 'Approved for session: ';
const REJECTED = 'Rejected: ';
const FEEDBACK_HINT = 'Type feedback · ↵ submit.';
const FEEDBACK_CHOICE = '4. Reject with feedback';
const PLAN_REVIEW_TITLE = 'Ready to build with this plan?';
const PLAN_CHOICE = /^(?:▶ )?(\d+)\. (.+)$/;
const PLAN_APPROVE = 'Approve';
const PLAN_REJECT = 'Reject';
const PLAN_REVISE = 'Revise';
const PLAN_HEADER = 'Current plan';
const PLAN_APPROVED = `${PLAN_HEADER} · Approved`;
const PLAN_SUGGESTION = '↪ Suggestion';
const PLAN_BOX_TOP = '┌ plan: ';
const PLAN_BOX_SIDE = '│';
const PLAN_BOX_BOTTOM = '└';
const APPROVAL_TITLE = '▶ ';
const APPROVAL_HEADERS: Readonly<Record<string, ApprovalToolName>> = { 'Run this command?': 'Bash', 'Apply these edits?': 'Edit', 'Write this file?': 'Write' };
const COMMAND_PROMPT = '$ ';
const GROUP_ITEM = /^(?:\$|Read|Edit|Write|View|Fetch|Find|Search|Wait for|Load skill|Read output of) /;
const GROUP_SUMMARY =
  /^(?:Thinking|Thought(?: for \S+|,|$)|(?:Read|Reading|Searched|Searching|Fetched|Fetching|Ran|Running|Loaded|Loading|Edited|Editing|Checked|Checking|Used|Using) (?:\d+ \S+|commands|files|patterns|pages|skills|tasks|tools|web searches)|(?:Updated|Updating) todos|(?:Called|Calling) \S)/;
const GROUP_BRANCH = /^[├└] /;
const FOLDED_THINKING = /^Thought(?: for \S+)?$/;
const SWARM_CARD = /^─ Agent Swarm ─/;
const GROUP_BRANCH_WIDTH = 2;
const GROUP_GUIDE = /^│ ?/;
const GROUP_TAIL = '└ ';
const GROUP_SUFFIX = ' · ';
const GROUP_DIFF = / [+-]\d+(?: [+-]\d+)?$/;
const GROUP_PART = /^(\S+) (?:(\d+) )?(.+)$/;
const GROUP_FAILED = 'failed';
const GROUP_INTERRUPTED = 'interrupted';
const GROUP_ELAPSED = /^(?:\d+(?:\.\d+)?s|\d+m(?: \d+s)?|\d+h(?: \d+m)?)$/;
const TASK_OUTPUT_LABEL = 'Read output';
const WAIT_STATUS = 'output_status: ';
const WAIT_OUTCOMES: Readonly<Record<string, WaitOutcome>> = { completed: 'finished', interrupted: 'interrupted', timed_out: 'timed out' };
const SCROLLBAR = /[│┃█]$/;
const TWO_CELL_BMP_CHARACTERS = /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/g;
const JUMP_TO_BOTTOM = '↓ Jump to bottom';
const WELCOME = 'Welcome to Kimi Code!';
const MAX_SCROLLED_PAGES = 200;
const PAGES_COMPARED = 5;
const GROUPED_TOOLS: Readonly<Record<GroupedTool, GroupedKind>> = {
  Bash: { title: '$', row: 'Bash', past: 'ran', present: 'running', noun: 'command', distinct: false },
  Read: { title: 'Read', row: 'Read', past: 'read', present: 'reading', noun: 'file', distinct: true },
  Edit: { title: 'Edit', row: 'Edit', past: 'edited', present: 'editing', noun: 'file', distinct: true },
  Write: { title: 'Write', row: 'Write', past: 'edited', present: 'editing', noun: 'file', distinct: true },
  TaskOutput: { title: 'Read output', row: 'Read output', past: 'checked', present: 'checking', noun: 'task', distinct: false },
};
const PERMISSION_COMMAND = '/permission';
const PERMISSION_PICKER = 'Select permission mode';
const PERMISSION_PICKER_ITEM = /^(❯ )?(.+?)( ← current)?$/;
const PERMISSION_SET = 'Permission mode: ';
const PERMISSION_NOTICES = ['Permission mode', 'Failed to set permission mode'] as const;
const REJECTION_NOTICE = 'was not run because the user rejected the approval request';
const TASK_WAIT = /^(?:● )?(?:Using (?:TaskOutput|WaitFor)|(?:Thought\b.*, c|C)hecking \d+ tasks?|Waiting for (?:any )?background task)/;
const UNFINISHED_TOOL = /^(?:Running a command|Using [A-Za-z]|Waiting for (?:any )?background task)/;
const TRANSCRIPT_NOTES = [APPROVED, APPROVED_FOR_SESSION, REJECTED, TURN_STOPPED, TURN_FAILED, PERMISSION_SET] as const;
const EARLIER_LINES_HIDDEN = '… ';
const QUEUED_ITEM = `${USER_MARK} `;
const CUT_SHORT = '…';
const QUESTION_TITLE = 'question';
const QUESTION_TAB_GAP = /\s{2,}/;
const QUESTION_OPTION = /^(?:→ )?\[(\d+)\] (.*)$/;
const QUESTION_CHECKBOX = /^\[([✓ ])\] (.*)$/;
const QUESTION_FOCUSED = 'esc cancel';
const QUESTION_SEVERAL_CHOICES = '↵ toggle';
const QUESTION_TYPING = 'type answer';
const INTERRUPT_AGAIN = 'Press Ctrl+C again to exit';
const QUIT_AGAIN = 'Press Ctrl+D again to exit';
const QUESTION_REVIEW = 'Ready to submit your answers?';
const QUESTION_SUBMIT = '→ [1] Submit';
const QUESTION_SCROLLS = /^showing \d+-\d+ of \d+$/;
const ASKED = 'Collected your answers';
const ASKED_QUESTION = 'Q';
const ASKED_ANSWER = '→';
const DISMISSED_NOTE = 'User dismissed the question without answering.';
const NEW_SESSION_COMMAND = '/new';
const COMPACT_COMMAND = '/compact';
const COMPACTION_SCHEDULED = 'Scheduled /compact after current turn';
const TASKS_COMMAND = '/tasks';
const TASK_BROWSER = 'TASK BROWSER';
const TASK_PREVIEW = '─ Preview Output ─';
const TASK_LOADING = '[loading…]';
const TUI_TODO_MARK: { readonly [S in TodoStatus]: string } = { pending: '○', in_progress: '●', done: '✓' };
const TODO_CARD_HEAD = /^(?:(?:Used|Read) TodoList|Update todos(?: · .*)?)$/;
const TODO_CARD_ROW = /^ [ │]+([○●✓]) (.+?)\s*$/;
const TUI_TASK_STATUS: { readonly [S in TaskStatus]: string } = { running: 'running', done: 'completed', failed: 'failed', stopped: 'killed' };
const MOVED_TO_BACKGROUND = 'to background. /tasks to view.';
const NOT_MOVED = ['No foreground task running.', 'Task already finished.', 'Command already finished.', 'Command is still starting', 'Task is still starting', 'Task cannot be moved to background', 'Tasks cannot be moved to background'];
const COMPACTION_DONE = 'Compaction complete';
const COMPACTION_CANCELLED = 'Compaction cancelled';
const COMPACTION_RUNNING = 'Compacting…';
const COMPACT_WHILE_COMPACTING = 'Cannot /compact while compacting';
const NEW_SESSION_NOTICE = 'Started a new session (';
const SESSIONS_COMMAND = '/sessions';
const FORK_COMMAND = '/fork';
const SESSION_LIST_WINDOW = /^Showing \d+-\d+ of /;
const DELETE_SESSION_PROMPT = 'Delete session "';
const DELETING_SESSION = 'Deleting session "';
const FORKED_SESSION = /Session forked \((session_[\w-]+)\)\. Still in the original session/;
const FORK_FAILED = ['Failed to fork session:', 'No active session'];
const SESSION_PICKER_TITLE = /^(Sessions|Project sessions|All sessions)(?: {2}\(type to search\))?$/;
const PROJECT_SESSIONS = 'Project sessions';
const SESSION_TABS_HINT = 'Tab switch';
/** The terminal UI shows only the latest turns of a conversation it resumes. */
const TURNS_SHOWN_AFTER_RESUME = 10;
const SENT_PICTURE = /\s*\[image\]$/;
const AGENT_CARD = /^(?:Used Agent|(?:.* )?(?:Sub)?Agent \w+) \((.*)\)(?: · |$)/;
const BACKGROUND_AGENT_CARD = /^.*\bagent started in background \((?:[^·()]+ · ){0,2}(.*)\)$/;
const SESSION_TAB_COUNT = 3;
const SESSION_PICKER_CANCEL = 'Esc cancel';
const SESSION_SEARCH = 'Search: ';
const SESSION_SEARCH_PENDING = ['searching all…', 'loading more…'] as const;
const SESSION_POINTER = '❯ ';
const SESSION_CURRENT = '← current';
const SESSION_TITLE_END = '  ';
const SESSION_RESUMED = 'Resumed session (';
const RESUME_HINT = 'To resume this session:';
const PRINTED_RESUME = /^To resume this session: kimi\s*(-[A-Za-z])\s*(\S+)$/;
const MIGRATION_ASK = 'Migrate this data to kimi-code?';
const MIGRATION_SESSIONS_ASK = 'Migrate chat sessions too? (they are bulky and slower)';
const MIGRATE_NOW = /^Migrate now$/;
const MIGRATE_SESSIONS = /^Config \+ \d+ sessions$/;
const MIGRATION_POINTER = '❯ ';
const MIGRATION_CHOICES = 3;
const MIGRATION_DONE = 'Migration complete';
const MIGRATED_SESSIONS = /^✓ \d+ sessions migrated$/;
const SESSION_SWITCHED = 'to resume this session.';
const WELCOME_SESSION = /^│\s*Session:\s+(\S+)/;
const SESSION_RESUME_FAILURES = ['Failed to resume session', 'Failed to replay session history', 'Cannot switch sessions'] as const;
const RELOAD_COMMAND = '/reload';
const SESSION_RELOADED = 'Session reloaded.';
const SESSION_IN_USE = 'Session in use';
const SESSION_STILL_IN_USE = 'Session still in use';
const TAKEOVER_REFUSED = 'Error: The other instance';
const RETRY_CHOICE = '❯ Retry';
const TAKE_OVER_CHOICE = '❯ Take over';
const STOP_TASKS_TITLE = /^Background tasks running \((\d+)\)$/;
const STOP_TASKS_CHOICE = '❯ End background tasks & take over';
const CANCEL_CHOICE = '❯ Cancel';
const INIT_COMMAND = '/init';
const SKILL_COMMAND = '/skill:';
const COMMAND_FAILED = 'Error: ';
const MODEL_COMMAND = '/model';
const MODEL_PICKER = 'Select a model';
const MODEL_PICKER_ROW = /^(?:❯ )?(.+?) {2,}(.+?)( ← current)?$/;
const PICKER_CURSOR = '❯ ';
const MODAL_TOP = /╭─+╮/g;
const MODAL_BOTTOM = /^╰─+╯$/;
const MODAL_RIGHT_BORDER = /^[│┃█]$/;
const MODAL_CURSOR = ' ▪ ';
const MODAL_IDLE = '   ';
const MODAL_CURRENT = '  ● current';
const MODAL_PROVIDER_COLUMN = /^(.+) {2,}(\S(?: ?\S)*)$/;
const MODEL_SWITCHED = 'Switched to ';
const FROM_THE_NEXT_TURN = '. Takes effect from the next turn.';
const EFFORT_COMMAND = '/effort';
const EFFORT_PICKER = 'Select thinking effort';
const MODEL_SWITCH_DIALOG = 'Switch model?';
const EFFORT_SWITCH_DIALOG = 'Switch effort from ';
const COMPACT_AND_SWITCH = 'Compact and continue';
const SWITCH_AS_IS = 'Continue as-is';
const CONFIRM_SWITCH = 'Confirm switch';
const CANCEL_SWITCH = 'Cancel';
const EFFORT_ACTIVE = /\[ [^\]]+ \]/;
const EFFORT_SEGMENT = /\[ ([^\]]+?) \]|(\S+)/g;
const EFFORT_SET = 'Thinking set to ';
const SUBAGENT_MODEL_COMMAND = '/secondary-model';
const SUBAGENT_MODEL_PICKER = 'Select a secondary model (subagents)';
const SUBAGENT_POOL_PICKER = 'Select a subagent model (replaces current pool)';
const SUBAGENT_MODEL_SET = 'Subagents now run only on ';
const PLUGINS_COMMAND = '/plugins';
const PLUGINS_PANEL = 'Plugins';
const PLUGINS_INSTALLED_HINT = 'Space toggle';
const PLUGINS_MARKETPLACE_HINT = '↑↓ navigate';
const PLUGINS_CURATED = 'Third-party plugins from our partners.';
const PLUGINS_LOADING = 'Loading marketplace…';
const PLUGINS_UNAVAILABLE = 'Marketplace unavailable: ';
const PLUGIN_PANEL_ROW = /^(❯ )?(\S(?:.*?\S)?) {2}(\S.*)$/;
const PLUGIN_INSTALLABLE = /^install(?: v\S+)?$/;
const PLUGIN_TRUST = 'Install third-party plugin ';
const PLUGIN_TRUST_CHOICE = 'Trust and install';
const PLUGIN_REMOVE_CHOICE = 'Remove plugin';
const PLUGIN_REMOVED = 'Removed ';
const PLUGIN_COMMAND_FAILED = /^(?:\/plugins failed: |Failed to load plugins: )/;
const SWITCH_NOTICES = [MODEL_SWITCHED, EFFORT_SET, SUBAGENT_MODEL_SET, 'Failed to save secondary model: ', 'Already using ', 'Saved ', 'Error: '] as const;
const ADD_DIR_COMMAND = '/add-dir';
const ADD_DIR_TITLE = 'Add directory to workspace: ';
const ADD_DIR_FOR_SESSION = `${USER_MARK} Yes, for this session`;
const ADD_DIR_ADDED = 'Added workspace directory:';
const ADD_DIR_SESSION_ONLY = 'For this session only';
const COMMAND_ERROR = 'Error: ';
const PLAN_COMMAND = '/plan';
const LOGIN_COMMAND = '/login';
const LOGOUT_COMMAND = '/logout';
const NO_MODEL = 'not set, run /login or /provider';
const CODING_PLAN_PLATFORM = 'Kimi Code (kimi.com/code)';
const LOGOUT_PICKER = 'Select a provider to log out';
const CODING_PLAN_ACCOUNT = 'Kimi Code';
const VERIFICATION_CODE = 'Verification code:';
const LOGGED_IN = '✓ Logged in.';
const LOGIN_CANCELLED = '✗ Login cancelled.';
const LOGIN_CANCEL_HINT = 'Press Ctrl-C to cancel';
const LOGIN_FAILURES = ['✗ Login failed.', LOGIN_CANCELLED];
const LOGIN_FAILURE_DETAIL = /^Error: Login (?:failed|cancelled): .+$/;
const LOGGED_OUT = 'Logged out from Kimi Code.';
const NOTHING_TO_LOG_OUT = 'Nothing to logout.';
const ALREADY_LOGGED_IN = 'Already logged in.';
const PLAN_SET: Readonly<Record<PlanModeState, string>> = { on: 'Plan mode: ON', off: 'Plan mode: OFF' };
const GOAL_COMMAND = '/goal';
const SWARM_COMMAND = '/swarm';
const SWARM_START = 'Start a swarm task with approvals on?';
const SWARM_KEEP_MODE = 'Start in Always Ask';
const MODE_LABELS: Readonly<Record<SessionMode, string>> = { auto: PERMISSION_MODE_NAMES.auto, yolo: PERMISSION_MODE_NAMES.yolo, plan: 'plan', swarm: 'swarm' };
const SWARM_MARKERS: Record<SwarmModeState, string> = { on: 'Swarm activated', off: 'Swarm deactivated' };
const GOAL_START_TITLES = ['Start a goal with approvals on?', 'Start a goal in Ask When Needed mode?'];
const GOAL_START_CHOICES = ['Switch to Never Ask and start', 'Switch to Ask When Needed and start', 'Keep Ask When Needed and start', 'Start in Always Ask', 'Do not start'];
const GOAL_KEEP_MODE = ['Start in Always Ask', 'Keep Ask When Needed and start'];
const GOAL_PAUSED = 'Goal paused. Use `/goal resume` to continue.';
const GOAL_CANCELLED = 'Goal cancelled.';
const GOAL_TURN_CANCELLED = ['Error: Goal cancelled', 'Error: Goal continuation cancelled'];
const GOAL_RESUMED = `${DONE_MARK} Goal resumed by the user.`;
const GOAL_BADGE = /\[goal ● (active|paused|blocked) · /;
const PLAN_ALREADY = 'Plan mode is already ';
const PLAN_NOTICES = ['Plan mode: ', PLAN_ALREADY, 'Error: Failed to set plan mode'] as const;
const BTW_COMMAND = '/btw';
const BTW_TITLE = '╭ BTW ─ ';
const BTW_BORDER = '│';
const BTW_QUESTION = 'Q: ';
const BTW_WAITING = 'Waiting for answer…';
const BTW_START_FAILED = 'Error: Failed to start /btw';
const BTW_FAILURE =
  /^(?:\[[\w.:-]+\] |Interrupted by user$|Provider safety policy blocked the response\.$|Prompt hook blocked the request\.$|BTW turn ended with reason: |Failed to send \/btw prompt: )/;

interface Screen {
  readonly text: string;
  readonly height: number;
  readonly viewport: readonly string[];
  readonly input: 'editor' | 'approval' | 'question' | 'none';
  readonly transcript: readonly string[];
  readonly foregrounds?: readonly (string | undefined)[];
  readonly status: readonly string[];
  readonly panel: readonly string[];
  readonly startedSession: string | undefined;
}

interface SessionCard {
  readonly title: string;
  readonly id: string;
  readonly selected: boolean;
  readonly current: boolean;
}

interface PlanChoice {
  readonly key: string;
  readonly label: string;
}

interface PendingPlanReview {
  readonly screen: Screen;
  readonly choices: readonly PlanChoice[];
}

interface ApprovalPanel {
  readonly title: string;
  readonly tool: ApprovalToolName | undefined;
  readonly rows: readonly string[];
}

interface QuestionOption {
  readonly key: string;
  readonly label: string;
}

interface QuestionDialog {
  readonly questions: number;
  readonly focused: boolean;
  readonly singleChoice: boolean;
  readonly typing: boolean;
  readonly review: boolean;
  readonly scrolls: boolean;
  readonly options: readonly QuestionOption[];
  readonly rows: readonly string[];
}

interface PendingQuestion {
  readonly dialog: QuestionDialog;
  readonly screen: Screen;
}

interface PermissionPicker {
  readonly names: readonly string[];
  readonly cursor: string | undefined;
  readonly current: string | undefined;
}

type PluginsTab = 'installed' | 'official' | 'curated' | 'custom';

interface PluginsPanel {
  readonly tab: PluginsTab;
  readonly loading: boolean;
  readonly unavailable: string | undefined;
  readonly rows: readonly PluginsPanelRow[];
}

interface PluginsPanelRow {
  readonly name: string;
  readonly status: string;
  readonly cursor: boolean;
}

interface ModelPicker {
  readonly names: readonly string[];
  readonly cursor: string | undefined;
  readonly current: string | undefined;
}

interface EffortPicker {
  readonly efforts: readonly string[];
  readonly active: string;
}

interface Block {
  readonly mark: (typeof TRANSCRIPT_MARKS)[number];
  readonly head: string;
  readonly text: string;
}

type GroupedTool = Exclude<ToolName, 'AskUserQuestion'>;

interface GroupedKind {
  readonly title: string;
  readonly row: string;
  readonly past: string;
  readonly present: string;
  readonly noun: string;
  readonly distinct: boolean;
}

interface GroupMember {
  readonly tool: GroupedTool | undefined;
  readonly head: string;
  readonly output: readonly string[];
}

interface ShownGroup {
  readonly title: string;
  readonly item: boolean;
  readonly members: readonly GroupMember[];
}

type IsGroup = (block: Block) => boolean;

interface ReadingView {
  readonly isGroup: IsGroup;
  whole(shown: Screen, reached: (page: Screen) => boolean): Promise<Screen>;
}

interface GroupedRead {
  readonly path: string;
  readonly status: ToolStatus | undefined;
}

interface Turn {
  readonly since: Screen;
}

interface QueuedMessage {
  readonly text: string;
  readonly since: Screen;
}

type Settled<T> = { readonly found: T } | { readonly over: Screen };

/** A model that is gone from the config shows under its alias. */
const REMOVED_MODEL = new RegExp(`^\\s*${FAKE_PROVIDER_DEFAULTS.alias}(?: thinking)? {2}`);

function namesSessionModel(line: string, models: readonly string[]): boolean {
  return [...COMMON_MODELS, PLAIN_MODEL.modelName, ...models].some((name) => line.includes(name)) || REMOVED_MODEL.test(line);
}

function reopenArgs({ relaunch, state }: Reopen): readonly string[] {
  if (relaunch === undefined) return ['--continue'];
  if (relaunch === 'printed-resume-command') {
    if (state.resumeCommand === undefined) {
      throw new Error('relaunch() found no "To resume this session: kimi …" line in what the terminal UI printed when it exited, so the user has no command to reopen the session with.');
    }
    return state.resumeCommand;
  }
  return ['-S', ...(relaunch.model === undefined ? [] : ['-m', relaunch.model])];
}

function printedResumeCommand(screen: Screen): readonly string[] | undefined {
  const rows = screen.text.split('\n');
  const start = rows.findLastIndex((row) => row.trim().startsWith(RESUME_HINT));
  if (start < 0) return undefined;
  let printed = rows[start]!.trim();
  for (const row of rows.slice(start + 1)) {
    if (row.trim() === '' || /^\s/.test(row)) break;
    printed += row.trimEnd();
  }
  const found = PRINTED_RESUME.exec(printed);
  return found === null ? undefined : [found[1]!, found[2]!];
}

function modelFlag(args: readonly string[]): string | undefined {
  const index = args.findIndex((arg) => arg === '-m' || arg === '--model');
  if (index !== -1) return args[index + 1];
  return args.find((arg) => arg.startsWith('--model='))?.slice('--model='.length);
}

type SideOutcome = { readonly opened: false } | { readonly opened: true; readonly shown: string; readonly answered: boolean };

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function unfinishedBeginning(text: string): number {
  for (let length = Math.min(BEGIN_FRAME.length - 1, text.length); length > 0; length -= 1) {
    if (BEGIN_FRAME.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

function unrepaintedClear(text: string): number {
  const clear = Math.max(text.lastIndexOf('\x1b[2J'), text.lastIndexOf('\x1b[3J'));
  if (clear < 0) return text.length;
  const after = text.slice(clear + 4).replaceAll(TERMINAL_ESCAPE, '').replace(INCOMPLETE_ESCAPE, '');
  if (/\S/.test(after)) return text.length;
  const frame = text.lastIndexOf(BEGIN_FRAME, clear);
  return frame >= 0 && frame > text.lastIndexOf(END_FRAME, clear) ? frame : clear;
}

function paste(text: string): string {
  return `\x1b[200~${text}\x1b[201~`;
}

function mouse(button: number, x: number, y: number, state: 'pressed' | 'released' = 'pressed'): string {
  return `\x1b[<${button};${x + 1};${y + 1}${state === 'pressed' ? 'M' : 'm'}`;
}

export function screenOf(rows: readonly string[], viewport: readonly string[]): Screen {
  const lines = rows.map((row) => row.trim());
  const startedSession = lines.findLast((line) => line.startsWith(NEW_SESSION_NOTICE));
  const frame = { text: rows.join('\n'), height: rows.length, viewport, startedSession };
  if (
    modalDialogRows(
      viewport,
      (line) =>
        line.startsWith(MODEL_PICKER) ||
        line.startsWith(SUBAGENT_MODEL_PICKER) ||
        line.startsWith(SUBAGENT_POOL_PICKER),
    ) !== undefined
  ) {
    return { ...frame, input: 'none', transcript: rows, status: [], panel: [] };
  }
  const editor = lines.findLastIndex((line, index) => EDITOR_TOP.test(line) && lines[index + 1]?.startsWith(EDITOR_PROMPT) === true);
  const hint = lines.findLastIndex((line) => line.includes(APPROVAL_HINT));
  const rule = lines.findLastIndex((line, index) => index < hint && APPROVAL_RULE.test(line));
  const question = lines.findLastIndex((line, index) => APPROVAL_RULE.test(line) && lines[index + 1] === QUESTION_TITLE);
  if (question > editor && question >= rule) {
    const end = lines.findIndex((line, index) => index > question + 1 && APPROVAL_RULE.test(line));
    return { ...frame, input: 'question', transcript: rows.slice(0, question), status: [], panel: rows.slice(question + 2, end < 0 ? undefined : end) };
  }
  if (hint > editor) {
    return { ...frame, input: 'approval', transcript: rows.slice(0, rule < 0 ? hint : rule), status: [], panel: rule < 0 ? [] : rows.slice(rule + 1, hint) };
  }
  if (editor < 0) return { ...frame, input: 'none', transcript: rows, status: [], panel: [] };
  const gap = lines.findLastIndex((line, index) => index < editor && line === '');
  const belowGap = rows.slice(gap + 1, editor);
  const transcriptReachesEditor = belowGap.some((row) => startsEntry(row) || row.trim().startsWith(SESSION_RESUMED)) && !belowGap.some((row) => ACTIVITY.test(row.trim()));
  const statusStart = transcriptReachesEditor ? editor : gap + 1;
  return { ...frame, input: 'editor', transcript: rows.slice(0, statusStart), status: lines.slice(statusStart, editor), panel: [] };
}

function inUsePrompt(screen: Screen): { readonly title: string; readonly said: string; readonly onRetry: boolean } | undefined {
  const rows = screen.viewport.map((row) => row.trim());
  const at = rows.findIndex((row) => row === SESSION_IN_USE || row === SESSION_STILL_IN_USE);
  if (at < 0) return undefined;
  const pointer = rows.findIndex((row, index) => index > at && row.startsWith('❯ '));
  if (pointer < 0) return undefined;
  return { title: rows[at] ?? '', said: rows.slice(at + 1, pointer).join(' ').replaceAll(/\s+/g, ' '), onRetry: rows[pointer] === RETRY_CHOICE };
}

function stopTasksPrompt(screen: Screen): { readonly tasks: readonly string[]; readonly pointer: string } | undefined {
  const rows = screen.viewport.map((row) => row.trim());
  const at = rows.findIndex((row) => STOP_TASKS_TITLE.test(row));
  const pointer = rows.findIndex((row, index) => at >= 0 && index > at && row.startsWith('❯ '));
  if (pointer < 0) return undefined;
  return { tasks: rows.slice(at + 1, pointer).filter((row) => row.startsWith('• ')), pointer: rows[pointer] ?? '' };
}

function rowsAboveEditor(screen: Pick<Screen, 'viewport'>): readonly string[] {
  const rows = screen.viewport.map((row) => row.trim());
  return rows.slice(0, rows.findLastIndex((row) => EDITOR_TOP.test(row))).filter((row) => row !== '');
}

function showsPlanMode(screen: Screen): boolean {
  const rows = screen.viewport.map((row) => row.trim());
  return rows.slice(rows.findLastIndex((row) => EDITOR_BOTTOM.test(row)) + 1).some((row) => PLAN_MODE_BADGE.test(row));
}

function approvalChoices(screen: Screen): readonly { readonly label: string; readonly selected: boolean }[] {
  return (approvalPanel(screen)?.rows ?? []).flatMap((row) => {
    const match = APPROVAL_CHOICE.exec(row.trim());
    return match?.[2] === undefined ? [] : [{ label: match[2], selected: match[1] !== undefined }];
  });
}

interface ComposerBox {
  readonly rows: readonly string[];
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly scrolled: boolean;
}

const READS_THE_DRAWN_CURSOR = process.platform === 'win32';

function composerBox(screen: Pick<Screen, 'viewport'>): ComposerBox | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const top = lines.findLastIndex((line, index) => EDITOR_TOP.test(line) && lines[index + 1]?.startsWith(EDITOR_PROMPT) === true);
  const bottom = lines.findIndex((line, index) => index > top && EDITOR_BOTTOM.test(line));
  if (top < 0 || bottom < 0) return undefined;
  const framed = lines.slice(top + 1, bottom);
  const bar = framed.length > 1 && framed.every((line) => EDITOR_SCROLLED_ROW.test(line));
  const edge = cellsOf((screen.viewport[top] ?? '').trimEnd());
  return {
    rows: framed.map((line, index) =>
      line
        .replace(/^│/, '')
        .replace(bar ? EDITOR_SCROLLED_ROW : /│$/, '')
        .replace(index === 0 ? /^ > ?/ : /^ {1,3}/, '')
        .trimEnd(),
    ),
    top: top + 1,
    left: edge - cellsOf(lines[top] ?? '') + cellsOf(EDITOR_PROMPT) + 1,
    right: edge - (bar ? 2 : 1),
    scrolled: bar || EDITOR_HIDDEN_ROWS.test(lines[top] ?? '') || EDITOR_HIDDEN_ROWS.test(lines[bottom] ?? ''),
  };
}

function composerText(screen: Pick<Screen, 'viewport'>): string | undefined {
  return composerBox(screen)?.rows.join('\n').trimEnd();
}

interface Caret {
  readonly row: number;
  readonly before: string;
  readonly after: string;
}

interface Composer extends ComposerBox {
  readonly caret: Caret | undefined;
}

type ActiveComposer = Composer & { readonly caret: Caret };

function cursorInBox(composer: Composer | undefined): composer is ActiveComposer {
  return composer?.caret !== undefined;
}

interface MentionChoice {
  readonly label: string;
  readonly path: string;
  readonly selected: boolean;
}

export function mentionChoices(screen: Screen, floating: boolean): readonly MentionChoice[] | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const top = lines.findLastIndex((line, index) => EDITOR_TOP.test(line) && lines[index + 1]?.startsWith(EDITOR_PROMPT) === true);
  const bottom = lines.findIndex((line, index) => index > top && EDITOR_BOTTOM.test(line));
  if (top < 0 || bottom < 0) return undefined;

  let rows: string[];
  if (floating) {
    if (!EDITOR_BOTTOM.test(lines[top - 1] ?? '')) return [];
    const start = lines.findLastIndex((line, index) => index < top && EDITOR_TOP.test(line));
    if (start < 0 || start === top - 2) return undefined;
    rows = lines.slice(start + 1, top - 1);
  } else {
    rows = [];
    for (const line of lines.slice(bottom + 1)) {
      if (!line.startsWith('│')) break;
      rows.push(line);
    }
  }
  const choices: MentionChoice[] = [];
  for (const line of rows) {
    const match = MENTION_CHOICE.exec(line);
    if (match?.[2] === undefined || (!floating && match[3] === undefined)) return undefined;
    choices.push({ label: match[2], path: match[3] ?? match[2], selected: match[1] !== undefined });
  }
  return choices.length === 0 || choices.filter((choice) => choice.selected).length === 1 ? choices : undefined;
}

function showsAddDirChoice(screen: Screen, path: string): boolean {
  const lines = screen.viewport.map((row) => row.trim());
  const title = lines.lastIndexOf(`${ADD_DIR_TITLE}${path}`);
  return title >= 0 && lines.slice(title + 1).includes(ADD_DIR_FOR_SESSION);
}

function commandNotes(screen: Screen): readonly string[] {
  return [...screen.transcript, ...screen.status].map((row) => row.trim());
}

function commandNoteCount(screen: Screen, prefix: string): number {
  return commandNotes(screen).filter((row) => row.startsWith(prefix)).length;
}

function addedDirectory(screen: Screen): readonly string[] {
  const rows = commandNotes(screen);
  const at = rows.lastIndexOf(ADD_DIR_ADDED);
  return at < 0 ? [] : rows.slice(at + 1, at + 3);
}

function compactionNotices(screen: Screen, notice: string): number {
  return screen.transcript.filter((row) => row.includes(notice)).length;
}

function sessionCards(screen: Screen): readonly SessionCard[] | undefined {
  const rows = screen.viewport.map((row) => row.trim());
  const title = rows.findLastIndex((row) => SESSION_PICKER_TITLE.test(row));
  const hint = rows.findIndex((row, index) => index > title && row.includes(SESSION_PICKER_CANCEL));
  const end = rows.findIndex((row, index) => index > hint && APPROVAL_RULE.test(row));
  if (title < 0 || hint < 0 || end < 0) return undefined;
  const groups: string[][] = [[]];
  const body = rows.slice(hint + 1, end);
  const search = rows[title]?.endsWith(')') === true ? -1 : body.findIndex((row) => row.startsWith(SESSION_SEARCH));
  for (const row of body.filter((_, index) => index !== search)) {
    if (row === '') groups.push([]);
    else groups.at(-1)?.push(row);
  }
  return groups.flatMap(([header, meta]) => {
    const id = meta?.split(/\s+/)[0];
    if (header === undefined || id === undefined) return [];
    const selected = header.startsWith(SESSION_POINTER);
    const shown = selected ? header.slice(SESSION_POINTER.length) : header;
    const cut = shown.indexOf(SESSION_TITLE_END);
    return [{ title: cut < 0 ? shown : shown.slice(0, cut), id, selected, current: header.includes(`${SESSION_TITLE_END}${SESSION_CURRENT}`) }];
  });
}

function sessionPickerTitle(screen: Screen): string | undefined {
  return screen.viewport.map((row) => SESSION_PICKER_TITLE.exec(row.trim())?.[1]).findLast((title) => title !== undefined);
}

function resumedSession(screen: Screen, id: string): boolean {
  const rows = screen.text.split('\n').map((row) => row.trim());
  if (rows.some((row) => row.startsWith(`${SESSION_RESUMED}${id})`))) return true;
  return rows.join(' ').replaceAll(/\s+/g, ' ').includes(SESSION_SWITCHED) && rows.some((row) => WELCOME_SESSION.exec(row)?.[1] === id);
}

function resumeFailures(screen: Screen): number {
  return screen.text.split('\n').filter((row) => SESSION_RESUME_FAILURES.some((failure) => row.includes(failure))).length;
}

function rowsShowing(screen: Screen, text: string, whole: boolean): number {
  return screen.text.split('\n').filter((row) => (whole ? row.trim() === text : row.includes(text))).length;
}

function goalState(screen: Screen): GoalState {
  const badge = screen.viewport.map((row) => GOAL_BADGE.exec(row)?.[1]).find((state) => state !== undefined);
  return badge === 'active' || badge === 'paused' || badge === 'blocked' ? badge : 'none';
}

const DEFAULT_WINDOW = FAKE_PROVIDER_DEFAULTS.maxContextSize;
const TUI_RETRYING = /Retrying \((\d+)\/\d+\)/;
const STILL_RETRYING_MS = 1_000;
const TUI_RETRYING_ALL = /Retrying \((\d+)\/\d+\)/g;
const RETRY_TAIL = 32;
const VT_CONTROL = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const CONTEXT_USAGE = /context: (\d+)% \((\S+)\/(\S+)\)/;

function contextUsage(screen: Screen): ShownUsage | undefined {
  const match = screen.viewport.map((row) => CONTEXT_USAGE.exec(row)).findLast((found) => found !== null);
  return match ? { used: match[2]!, max: match[3]!, percent: Number(match[1]) } : undefined;
}

function footerModes(screen: Screen, models: readonly string[]): readonly SessionMode[] | undefined {
  let rest = screen.viewport.findLast((row) => namesSessionModel(row, models))?.trimStart();
  if (rest === undefined) return undefined;
  const modes: SessionMode[] = [];
  for (;;) {
    const words: string = rest;
    const mode = (Object.keys(MODE_LABELS) as SessionMode[]).find((name) => words.startsWith(`${MODE_LABELS[name]} `));
    if (mode === undefined) return modes;
    modes.push(mode);
    rest = words.slice(MODE_LABELS[mode].length).trimStart();
  }
}

function modesPhrase(modes: readonly SessionMode[] | undefined): string {
  if (modes === undefined) return 'no status line';
  return modes.length === 0 ? 'no mode' : modes.map((mode) => JSON.stringify(MODE_LABELS[mode])).join(', ');
}

function goalPhrase(state: GoalState): string {
  return state === 'none' ? 'no goal' : `a goal that is ${state}`;
}

function goalCommandFailures(screen: Screen): number {
  return commandFailures(screen) - GOAL_TURN_CANCELLED.reduce((count, line) => count + rowsShowing(screen, line, true), 0);
}

function goalStartChoices(screen: Screen): { readonly labels: readonly string[]; readonly cursor: string | undefined } | undefined {
  const lines = screen.viewport.map((row) => row.replace(/^\s*│/, '').replace(/│\s*$/, '').trim());
  const title = lines.findLastIndex((line) => GOAL_START_TITLES.includes(line));
  if (title < 0) return undefined;
  const items = lines.slice(title + 1).flatMap((line) => {
    const cursor = line.startsWith(`${USER_MARK} `);
    const label = cursor ? line.slice(USER_MARK.length + 1).trim() : line;
    return GOAL_START_CHOICES.includes(label) ? [{ label, cursor }] : [];
  });
  if (items.length === 0) return undefined;
  return { labels: items.map((item) => item.label), cursor: items.find((item) => item.cursor)?.label };
}

function worktreeFormError(screen: Screen): string | undefined {
  const lines = screen.viewport.map((line) => line.trim());
  const hint = lines.findLastIndex((line) => line.includes(WORKTREE_FORM_HINT));
  const error = lines[hint + 1];
  return hint >= 0 && error !== undefined && error !== '' && error !== WORKTREE_FORM_HELP ? error : undefined;
}

function lastCommandFailure(screen: Screen, before: Screen): string | undefined {
  if (commandFailures(screen) <= commandFailures(before)) return undefined;
  const rows = screen.text.split('\n').map((row) => row.trim());
  const start = rows.findLastIndex((line) => line.startsWith(COMMAND_FAILED) && !line.startsWith(TURN_FAILED));
  const end = rows.findIndex((line, index) => index > start && line === '');
  return rows.slice(start, end < 0 ? undefined : end).join(' ');
}

function commandFailures(screen: Screen): number {
  return screen.text.split('\n').filter((row) => {
    const line = row.trimStart();
    return line.startsWith(COMMAND_FAILED) && !line.startsWith(TURN_FAILED);
  }).length;
}

function drawnWidth(screen: Screen): number | undefined {
  const line = screen.viewport.map((row) => row.trim()).findLast((row) => EDITOR_TOP.test(row) || APPROVAL_RULE.test(row));
  return line?.length;
}

function failureNoticeEnd(rows: readonly string[], start: number): number | undefined {
  if (!(rows[start] ?? '').trimStart().startsWith(TURN_FAILED)) return undefined;
  for (let index = start + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? '';
    const line = row.trim();
    if (line.startsWith(FAILURE_HINT)) return index;
    if (line === '' || line.startsWith(TURN_FAILED) || startsEntry(row)) return undefined;
  }
  return undefined;
}

function blocksOf(screen: Screen): Block[] {
  const blocks: { mark: Block['mark']; head: string; text: string }[] = [];
  let open: (typeof blocks)[number] | undefined;
  let notice: number | undefined;
  for (const [index, row] of screen.transcript.entries()) {
    const mark = TRANSCRIPT_MARKS.find((candidate) => row.startsWith(`${ENTRY_INDENT}${candidate} `));
    const line = row.trim();
    notice = notice !== undefined && index <= notice ? notice : failureNoticeEnd(screen.transcript, index);
    if (notice !== undefined) {
      open = undefined;
    } else if (mark !== undefined) {
      const head = line.slice(mark.length).trim();
      open = { mark, head, text: head };
      blocks.push(open);
    } else if (FOLDED_THINKING.test(line)) {
      open = undefined;
    } else if (SWARM_CARD.test(line)) {
      open = { mark: DONE_MARK, head: line, text: line };
      blocks.push(open);
    } else if (line !== '' && open !== undefined) {
      open.text = `${open.text}\n${line}`;
    }
  }
  return blocks;
}

interface TaskBrowser {
  readonly hasPrevious: boolean;
  readonly total: number;
  readonly id: string | undefined;
  readonly status: string | undefined;
  readonly description: string | undefined;
  readonly output: readonly string[];
}

function taskBrowser(screen: Screen): TaskBrowser | undefined {
  const lines = screen.viewport;
  const header = lines.find((line) => line.trimStart().startsWith(TASK_BROWSER));
  if (header === undefined) return undefined;
  const total = Number(/(\d+) total/.exec(header)?.[1] ?? 0);
  const preview = lines.findIndex((line) => line.includes(TASK_PREVIEW));
  const below = preview < 0 ? [] : lines.slice(preview + 1);
  const end = below.findIndex((line) => line.includes('└'));
  const output = (end < 0 ? below : below.slice(0, end)).map((line) => line.split('││')[1]?.replace(/│\s*$/, '').trim() ?? '').filter((text) => text !== '');
  const hasPrevious = hasTaskAbove(lines.slice(lines.indexOf(header) + 1));
  return { total, hasPrevious, ...taskDetails(preview < 0 ? lines : lines.slice(0, preview)), output };
}

type ForkOutcome = { readonly kind: 'forked'; readonly id: string } | { readonly kind: 'failed'; readonly screen: Screen };

function pickerAsksToDelete(screen: Screen): boolean {
  return screen.viewport.some((row) => {
    const line = row.trim();
    return line.startsWith(DELETE_SESSION_PROMPT) || line.startsWith(DELETING_SESSION);
  });
}

function describeCards(cards: readonly SessionCard[]): string {
  if (cards.length === 0) return 'no sessions';
  return cards.map((card) => `${JSON.stringify(card.title)}${card.current ? ' (open)' : ''}`).join(', ');
}

function statusLines(screen: Screen, prefix: string): number {
  return screen.transcript.filter((row) => row.trimStart().startsWith(prefix)).length;
}

function latestTurn(screen: Screen): Block[] {
  const blocks = blocksOf(screen);
  return blocks.slice(blocks.findLastIndex((block) => block.mark === USER_MARK) + 1);
}

interface ShellRun {
  readonly output: readonly string[];
  readonly running: boolean;
}

function shellRuns(screen: Screen, command: string): ShellRun[] {
  const rows = screen.transcript;
  return rows.flatMap((row, index) => {
    if (row.trimEnd() !== `${ENTRY_INDENT}${SHELL_MARK} ${command}`) return [];
    const below = rows.slice(index + 1);
    const end = below.findIndex((next) => next.trim() !== '' && !next.startsWith(SHELL_OUTPUT_INDENT));
    const output = (end < 0 ? below : below.slice(0, end)).map((next) => next.trim());
    while (output.at(-1) === '') output.pop();
    return [{ output, running: output.includes(SHELL_RUNNING_HINT) }];
  });
}

function shellModeText(screen: Pick<Screen, 'viewport'>): string | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const top = lines.findLastIndex((line) => SHELL_MODE_TOP.test(line));
  const bottom = lines.findIndex((line, index) => index > top && EDITOR_BOTTOM.test(line));
  if (top < 0 || bottom < 0) return undefined;
  return lines
    .slice(top + 1, bottom)
    .map((line, index) =>
      line
        .replace(/^│/, '')
        .replace(/│$/, '')
        .replace(index === 0 ? /^ ! ?/ : /^ {1,3}/, '')
        .trimEnd(),
    )
    .join('\n')
    .trimEnd();
}

function startsEntry(row: string): boolean {
  return TRANSCRIPT_MARKS.some((mark) => row.startsWith(`${ENTRY_INDENT}${mark} `));
}

function rowsAfterLatestUserMessage(screen: Screen): readonly string[] {
  return screen.transcript.slice(screen.transcript.findLastIndex((row) => row.startsWith(`${ENTRY_INDENT}${USER_MARK} `)) + 1);
}

function failuresOf(screen: Screen): string[] {
  const rows = rowsAfterLatestUserMessage(screen);
  return rows.flatMap((row, index) => {
    if (!row.trimStart().startsWith(TURN_FAILED)) return [];
    const lines = [row.trim()];
    for (const next of rows.slice(index + 1)) {
      const line = next.trim();
      if (line.startsWith(FAILURE_HINT)) {
        const failure = lines.join(' ');
        const code = failure.indexOf(FAILURE_CODE_END);
        return code < 0 ? [] : [failure.slice(code + FAILURE_CODE_END.length)];
      }
      if (line === '' || line.startsWith(TURN_FAILED) || startsEntry(next)) return [];
      lines.push(line);
    }
    return [];
  });
}

function notices(screen: Screen, text: string): number {
  const rows: string[] = [];
  let inUserMessage = false;
  for (const row of screen.transcript) {
    if (row.startsWith(`${ENTRY_INDENT}${USER_MARK} `)) inUserMessage = true;
    else if (row.trim() === '' || startsEntry(row)) inUserMessage = false;
    if (!inUserMessage) rows.push(row);
  }
  return squash(rows.join('\n')).split(squash(text)).length - 1;
}

function scrolledTranscript(screen: Screen): readonly string[] {
  return screen.transcript.slice(1).map((row) => row.trimEnd());
}

function pinnedMessage(screen: Screen): string | undefined {
  const row = screen.transcript[0] ?? '';
  return row.startsWith(`${ENTRY_INDENT}${USER_MARK} `) ? row.trim().slice(USER_MARK.length).trim() : undefined;
}

function latestUserMessage(screen: Screen): string | undefined {
  const scrolled = blocksOf({ ...screen, transcript: scrolledTranscript(screen) });
  return scrolled.findLast((block) => block.mark === USER_MARK)?.text ?? pinnedMessage(screen);
}

function userMessages(screen: Screen, text: string): number {
  return blocksOf(screen).filter((block) => block.mark === USER_MARK && squash(block.text).startsWith(squash(text))).length;
}

function showsUserMessage(screen: Screen, text: string): boolean {
  return blocksOf(screen).some((block) => block.mark === USER_MARK && squash(block.text).includes(squash(text)));
}

function showsApproval(screen: Screen): boolean {
  return screen.input === 'approval';
}

function showsPlanReview(screen: Screen): boolean {
  return approvalPanel(screen)?.title === PLAN_REVIEW_TITLE;
}

function planChoices(screen: Screen): PlanChoice[] {
  return (approvalPanel(screen)?.rows ?? []).flatMap((row) => {
    const match = PLAN_CHOICE.exec(row.trim());
    return match === null ? [] : [{ key: match[1] ?? '', label: match[2] ?? '' }];
  });
}

function shownPlan(screen: Screen): string[] {
  const rows = screen.viewport.map((row) => row.trim());
  const top = rows.findLastIndex((row) => row.startsWith(PLAN_BOX_TOP));
  if (top < 0) return [];
  const bottom = rows.findIndex((row, index) => index > top && row.startsWith(PLAN_BOX_BOTTOM));
  return rows
    .slice(top + 1, bottom < 0 ? undefined : bottom)
    .filter((row) => row.startsWith(PLAN_BOX_SIDE))
    .map((row) => row.slice(PLAN_BOX_SIDE.length, row.endsWith(PLAN_BOX_SIDE) ? -PLAN_BOX_SIDE.length : undefined).trim());
}

function latestPlanHeader(screen: Screen): string | undefined {
  return screen.transcript.map((row) => row.trim()).findLast((row) => row === PLAN_HEADER || row.startsWith(`${PLAN_HEADER} · `));
}

function planSuggestions(screen: Screen, feedback: string): number {
  const rows = screen.transcript.map((row) => row.trim());
  return rows.filter((row, index) => {
    if (row !== PLAN_SUGGESTION) return false;
    const end = rows.findIndex((next, after) => after > index && next === '');
    return squash(rows.slice(index + 1, end < 0 ? undefined : end).join(' ')) === squash(feedback);
  }).length;
}

function showsQuestion(screen: Screen): boolean {
  return screen.input === 'question';
}

function dialogChoice(screen: Screen): string | undefined {
  return screen.panel.map((row) => row.trim()).find((row) => DIALOG_CHOICE.test(row));
}

function questionDialog(screen: Screen): QuestionDialog | undefined {
  if (!showsQuestion(screen)) return undefined;
  const rows = screen.panel.map((row) => row.trim()).filter((row) => row !== '');
  const tabs = (rows[0] ?? '').split(QUESTION_TAB_GAP).filter((tab) => tab !== '');
  const hint = rows.at(-1) ?? '';
  const review = rows.includes(QUESTION_REVIEW);
  const options = review
    ? []
    : rows.flatMap((row) => {
        const option = QUESTION_OPTION.exec(row);
        return option?.[1] === undefined || option[2] === undefined ? [] : [{ key: option[1], label: option[2] }];
      });
  return {
    questions: tabs.length - 1,
    focused: hint.endsWith(QUESTION_FOCUSED),
    singleChoice: !hint.includes(QUESTION_SEVERAL_CHOICES),
    typing: hint.startsWith(QUESTION_TYPING),
    review,
    scrolls: rows.some((row) => QUESTION_SCROLLS.test(row)),
    options,
    rows,
  };
}

function reviewShows(dialog: QuestionDialog | undefined, answer: string): boolean {
  return (
    dialog?.review === true &&
    dialog.rows.includes(QUESTION_SUBMIT) &&
    dialog.rows.some((row) => squash(row) === squash(`${ASKED_ANSWER}${answer}`))
  );
}

function askedBlocks(screen: Screen): Block[] {
  return latestTurn(screen).filter((block) => block.mark === DONE_MARK && block.head === ASKED);
}

function collectedAnswers(screen: Screen, answer: string): number {
  return askedBlocks(screen).filter((block) => block.text.split('\n').some((line) => squash(line) === squash(`${ASKED_ANSWER}${answer}`))).length;
}

function dismissedQuestions(screen: Screen): number {
  return askedBlocks(screen).filter((block) => block.text.split('\n').includes(DISMISSED_NOTE)).length;
}

function asksQuestion(block: Block, question: string): boolean {
  return squash(block.text).includes(squash(`${ASKED_QUESTION}${question}${ASKED_ANSWER}`));
}

function indentOf(row: string): number {
  return row.length - row.trimStart().length;
}

function approvalPanel(screen: Screen): ApprovalPanel | undefined {
  const rows = screen.panel.map((row) => row.trimEnd());
  const head = rows.find((row) => row.trim() !== '')?.trim();
  if (head?.startsWith(APPROVAL_TITLE) !== true) return undefined;
  const title = head.slice(APPROVAL_TITLE.length).trim();
  const header = Object.keys(APPROVAL_HEADERS).find((candidate) => title === candidate || title.startsWith(`${candidate} `));
  return { title, tool: header === undefined ? undefined : APPROVAL_HEADERS[header], rows };
}

function panelSubagent(panel: ApprovalPanel): string | undefined {
  const at = panel.title.indexOf(APPROVAL_SUBAGENT);
  return at < 0 ? undefined : panel.title.slice(at + APPROVAL_SUBAGENT.length);
}

function panelCommandReadings(panel: ApprovalPanel): string[] {
  const start = panel.rows.findIndex((row) => row.trimStart().startsWith(COMMAND_PROMPT));
  const first = panel.rows[start];
  if (first === undefined) return [];
  const lines = [first.trim().slice(COMMAND_PROMPT.length)];
  for (const row of panel.rows.slice(start + 1)) {
    if (row.trim() === '' || indentOf(row) <= indentOf(first)) break;
    lines.push(row.trim());
  }
  return lines.map((_, last) => lines.slice(0, last + 1).join(' '));
}

export function approvalScreenReader(columns: number, rows: number) {
  if (!Object.values(TERMINAL_SIZES).some(size => size.columns === columns && size.rows === rows)) return undefined;
  const terminal = new VirtualTerminal(columns, rows);
  return async (output: string) => {
    terminal.write(output);
    await terminal.flush();
    const view = terminal.getViewport().map(row => withoutScrollbar(row, columns));
    const screen = screenOf(view, view);
    const concealed = view.some((row, y) => {
      if (!row.trim()) return false;
      for (let x = 0; x < columns; x++) {
        const cell = terminal.getCell(x, y);
        if (cell.invisible && cell.chars.trim()) return true;
      }
      return false;
    });
    if (concealed) return undefined;
    const panel = screen.input === 'approval' ? approvalPanel(screen) : undefined;
    const commands = panel?.tool === 'Bash' ? panelCommandReadings(panel) : [];
    const unique = panel?.rows.filter(row => row.trimStart().startsWith(COMMAND_PROMPT)).length === 1
      && !panel.rows.some(row => row.trimStart().startsWith('· '));
    const command = unique && commands.length === 1 && commands[0]?.trim() ? commands[0] : undefined;
    const notices = screen.transcript.map(line => line.trim()).filter(line => /^(?:Approved(?: for session)?|Rejected|Cancelled): /.test(line));
    return { command, notices, approval: screen.input === 'approval' };
  };
}

function panelShows(panel: ApprovalPanel, { name, target }: ApprovalExpectation, workspace: string): boolean {
  if (panel.tool !== name) return false;
  if (name !== 'Bash') return panel.rows.some((row) => namesFile(row.trim(), target, workspace));
  return panelCommandReadings(panel).some((command) => squash(command) === squash(target));
}

function panelChanges(panel: ApprovalPanel): ChangedLines {
  const lines = panel.rows.flatMap((row) => {
    const match = DIFF_ROW.exec(row.trim());
    return match === null ? [] : [{ sign: match[1], text: match[2] ?? '' }];
  });
  return {
    added: lines.filter((line) => line.sign === '+').map((line) => line.text),
    removed: lines.filter((line) => line.sign === '-').map((line) => line.text),
  };
}

function permissionPicker(screen: Screen): PermissionPicker | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const title = lines.lastIndexOf(PERMISSION_PICKER);
  if (title < 0) return undefined;
  const known: readonly string[] = Object.values(PERMISSION_MODE_NAMES);
  const items = lines.slice(title + 1).flatMap((line) => {
    const match = PERMISSION_PICKER_ITEM.exec(line);
    const name = match?.[2];
    return name !== undefined && known.includes(name) ? [{ name, cursor: match?.[1] !== undefined, current: match?.[3] !== undefined }] : [];
  });
  if (items.length !== known.length) return undefined;
  return { names: items.map((item) => item.name), cursor: items.find((item) => item.cursor)?.name, current: items.find((item) => item.current)?.name };
}

function permissionNotices(screen: Screen): number {
  return screen.transcript.filter((row) => PERMISSION_NOTICES.some((prefix) => row.trimStart().startsWith(prefix))).length;
}

function permissionSet(screen: Screen, name: string): number {
  return screen.transcript.filter((row) => row.trim() === `${PERMISSION_SET}${name}`).length;
}

function pickerRegion(screen: Screen, title: (line: string) => boolean): string[] | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const start = lines.findLastIndex(title);
  const end = lines.findIndex((line, index) => index > start && APPROVAL_RULE.test(line));
  return start < 0 || end < 0 ? undefined : lines.slice(start + 1, end);
}

function groupsOf(lines: readonly string[]): string[][] {
  const groups: string[][] = [[]];
  for (const line of lines) {
    if (line === '') groups.push([]);
    else groups.at(-1)?.push(line);
  }
  return groups.filter((group) => group.length > 0);
}

function sliceColumns(row: string, startCol: number, endCol: number): string {
  let col = 0;
  let out = '';
  for (const ch of row) {
    const width = cellsOf(ch);
    const next = col + width;
    if (next > startCol && col < endCol) {
      out += col >= startCol && next <= endCol ? ch : ' ';
    }
    col = next;
    if (col >= endCol) break;
  }
  const taken = cellsOf(out);
  return taken < endCol - startCol ? out + ' '.repeat(endCol - startCol - taken) : out;
}

function modalDialogRows(
  viewport: readonly string[],
  matchesTitle: (line: string) => boolean,
): { readonly rows: readonly string[]; readonly innerWidth: number } | undefined {
  for (let top = viewport.length - 1; top >= 0; top -= 1) {
    const topLine = viewport[top] ?? '';
    for (const match of topLine.matchAll(MODAL_TOP)) {
      const boxWidth = match[0].length;
      if (boxWidth < 20) continue;
      const leftCol = cellsOf(topLine.slice(0, match.index ?? 0));
      const rightCol = leftCol + boxWidth - 1;
      const interior: string[] = [];
      for (let r = top + 1; r < viewport.length; r += 1) {
        const row = viewport[r] ?? '';
        if (MODAL_BOTTOM.test(sliceColumns(row, leftCol, rightCol + 1))) {
          const titleAt = interior.findIndex((line) => {
            const trimmed = line.trim();
            return trimmed.endsWith(' esc') && matchesTitle(trimmed.replace(/\s+esc$/, ''));
          });
          if (titleAt >= 0) {
            return { rows: interior.slice(titleAt + 1), innerWidth: boxWidth - 2 };
          }
          break;
        }
        if (
          sliceColumns(row, leftCol, leftCol + 1) !== '│' ||
          !MODAL_RIGHT_BORDER.test(sliceColumns(row, rightCol, rightCol + 1))
        ) {
          break;
        }
        interior.push(sliceColumns(row, leftCol + 1, rightCol));
      }
    }
  }
  return undefined;
}

function modalModelPicker(
  screen: Screen,
  matchesTitle: (line: string) => boolean,
): ModelPicker | undefined {
  const modal = modalDialogRows(screen.viewport, matchesTitle);
  if (modal === undefined) return undefined;
  const groups: string[][] = [[]];
  for (const row of modal.rows) {
    if (row.trim() === '') groups.push([]);
    else groups.at(-1)?.push(row);
  }
  const rows = groups.find(
    (group) =>
      group.some((line) => line.startsWith(MODAL_CURSOR)) &&
      group.every(
        (line) =>
          (line.startsWith(MODAL_CURSOR) || line.startsWith(MODAL_IDLE)) &&
          line.slice(MODAL_CURSOR.length).trim() !== '',
      ),
  );
  if (rows === undefined) return undefined;
  const rightAlignedWidth = modal.innerWidth - 3;
  const hasProvider = rows.every((line) => {
    const trimmedRight = line.trimEnd();
    if (cellsOf(trimmedRight) !== rightAlignedWidth) return false;
    const match = MODAL_PROVIDER_COLUMN.exec(trimmedRight.slice(MODAL_CURSOR.length));
    return match !== null && match[2] !== '● current';
  });
  const items = rows.map((line) => {
    const cursor = line.startsWith(MODAL_CURSOR);
    const body = line.slice(MODAL_CURSOR.length).trimEnd();
    const left = hasProvider ? (MODAL_PROVIDER_COLUMN.exec(body)?.[1]?.trimEnd() ?? body) : body;
    const current = left.endsWith(MODAL_CURRENT);
    const name = (current ? left.slice(0, -MODAL_CURRENT.length) : left).trim();
    return { name, cursor, current };
  });
  if (items.some((item) => item.name === '') || items.filter((item) => item.cursor).length !== 1) {
    return undefined;
  }
  return {
    names: items.map((item) => item.name),
    cursor: items.find((item) => item.cursor)?.name,
    current: items.find((item) => item.current)?.name,
  };
}

export function modelPicker(screen: Screen, title = MODEL_PICKER): ModelPicker | undefined {
  const matchesTitle = (line: string): boolean =>
    line.startsWith(title) || (title === SUBAGENT_MODEL_PICKER && line.startsWith(SUBAGENT_POOL_PICKER));
  const modal = modalModelPicker(screen, matchesTitle);
  if (modal !== undefined) return modal;
  const region = pickerRegion(screen, matchesTitle);
  const rows = groupsOf(region ?? []).find((group) => group.some((line) => line.startsWith(PICKER_CURSOR)));
  if (rows === undefined) return undefined;
  const items = rows.map((line) => ({ cursor: line.startsWith(PICKER_CURSOR), match: MODEL_PICKER_ROW.exec(line) }));
  const names = items.flatMap(({ match }) => (match?.[1] === undefined ? [] : [match[1]]));
  if (names.length !== rows.length) return undefined;
  return {
    names,
    cursor: names[items.findIndex((item) => item.cursor)],
    current: names[items.findIndex((item) => item.match?.[3] !== undefined)],
  };
}

function pluginsPanel(screen: Screen): PluginsPanel | undefined {
  const region = pickerRegion(screen, (line) => line === PLUGINS_PANEL);
  if (region === undefined || region.length < 4) return undefined;
  const [hint = '', , , , ...content] = region;
  const rows = content.flatMap((line) => {
    const match = PLUGIN_PANEL_ROW.exec(line);
    return match?.[2] === undefined || match[3] === undefined ? [] : [{ cursor: match[1] !== undefined, name: match[2], status: match[3].split(/ {2,}/)[0] ?? '' }];
  });
  const tab: PluginsTab = hint.includes(PLUGINS_INSTALLED_HINT) ? 'installed' : !hint.includes(PLUGINS_MARKETPLACE_HINT) ? 'custom' : content.includes(PLUGINS_CURATED) ? 'curated' : 'official';
  return { tab, loading: content.includes(PLUGINS_LOADING), unavailable: content.find((line) => line.startsWith(PLUGINS_UNAVAILABLE)), rows };
}

function choiceCursor(screen: Screen, title: string): string | undefined {
  return pickerRegion(screen, (line) => line.startsWith(title))?.find((line) => line.startsWith(PICKER_CURSOR))?.slice(PICKER_CURSOR.length).split(/ {2,}/)[0];
}

function pluginNotices(screen: Screen, matches: (line: string) => boolean): string[] {
  return [...screen.transcript, ...screen.status].map((row) => row.trim()).filter(matches);
}

function effortPicker(screen: Screen): EffortPicker | undefined {
  const row = pickerRegion(screen, (line) => line === EFFORT_PICKER)?.find((line) => EFFORT_ACTIVE.test(line));
  if (row === undefined) return undefined;
  const segments = [...row.matchAll(EFFORT_SEGMENT)].map((match) => ({ effort: (match[1] ?? match[2] ?? '').toLowerCase(), active: match[1] !== undefined }));
  const active = segments.find((segment) => segment.active)?.effort;
  return active === undefined ? undefined : { efforts: segments.map((segment) => segment.effort), active };
}

export function switchNotices(screen: Screen): string[] {
  return [...screen.transcript, ...screen.status].map((row) => row.trim()).filter((row) => SWITCH_NOTICES.some((prefix) => row.startsWith(prefix)));
}

function rowsReading(screen: Screen, line: string): number {
  return screen.transcript.filter((row) => row.trim() === line).length;
}

function planNotices(screen: Screen): number {
  return screen.transcript.filter((row) => PLAN_NOTICES.some((prefix) => row.trimStart().startsWith(prefix))).length;
}

function sidePanel(screen: Screen): readonly string[] | undefined {
  const rows = screen.viewport.map((row) => row.trim());
  const top = rows.findLastIndex((row) => row.startsWith(BTW_TITLE));
  if (top < 0) return undefined;
  const body: string[] = [];
  for (const row of rows.slice(top + 1)) {
    if (!row.startsWith(BTW_BORDER)) break;
    body.push(row.slice(BTW_BORDER.length, row.endsWith(BTW_BORDER) ? -BTW_BORDER.length : undefined).trim());
  }
  return body;
}

function sideAnswer(body: readonly string[], question: string): string | undefined {
  const shown = squash(body.join(''));
  const asked = squash(`${BTW_QUESTION}${question}`);
  const at = shown.lastIndexOf(asked);
  if (at < 0) return undefined;
  const answer = shown.slice(at + asked.length);
  return answer === '' || answer.startsWith(squash(BTW_WAITING)) ? undefined : answer;
}

function sideFailure(body: readonly string[]): string | undefined {
  const asked = body.findLastIndex((row) => row.startsWith(BTW_QUESTION));
  return asked < 0 ? undefined : body.slice(asked + 1).find((row) => BTW_FAILURE.test(row));
}

function rejectionNote(screen: Screen): string {
  const rows = screen.transcript.map((row) => row.trim());
  const start = rows.findLastIndex((row) => row.startsWith(REJECTED));
  if (start < 0) return '';
  const end = rows.findIndex((row, index) => index > start && row === '');
  return rows.slice(start, end < 0 ? undefined : end).join(' ');
}

function showsActivity(screen: Screen): boolean {
  return screen.status.some((line) => ACTIVITY.test(line));
}

function backgroundWork(screen: Screen): string | undefined {
  const lines = screen.viewport.map((row) => row.trim());
  const bottom = lines.findLastIndex((line) => EDITOR_BOTTOM.test(line));
  if (bottom < 0) return undefined;
  const badges = lines.slice(bottom + 1).flatMap((line) => line.match(BACKGROUND_WORK) ?? []);
  return badges.length > 0 ? badges.join(' ') : undefined;
}

function showsTaskWait(screen: Screen): boolean {
  return screen.viewport.some((row) => TASK_WAIT.test(row.trim()));
}

function queuedMessages(screen: Screen): string[] {
  return screen.status.filter((line) => line.startsWith(QUEUED_ITEM)).map((line) => line.slice(QUEUED_ITEM.length));
}

function scheduledCompaction(screen: Screen): string | undefined {
  return screen.status.find((line) => line === COMPACTION_SCHEDULED || line.startsWith(`${COMPACTION_SCHEDULED}: `));
}

function queuedCutShort(screen: Screen, text: string): boolean {
  return queuedMessages(screen).some((line) => line.endsWith(CUT_SHORT) && text.startsWith(line.slice(0, -CUT_SHORT.length)));
}

function isTaskOutputHead(head: string): boolean {
  return head === TASK_OUTPUT_LABEL
    || head.startsWith(`${TASK_OUTPUT_LABEL} `)
    || head.startsWith('Using TaskOutput')
    || head.startsWith('Used TaskOutput');
}

function taskOutputStatus(lines: readonly string[]): string | undefined {
  const statusLine = lines.find((line) => line.startsWith(WAIT_STATUS));
  return statusLine?.slice(WAIT_STATUS.length).trim().split(/\s+/)[0];
}

function matchesTaskOutput(lines: readonly string[], expectation: WaitExpectation): boolean {
  const status = taskOutputStatus(lines);
  if (expectation.status === 'running') return status === undefined;
  return status !== undefined && WAIT_OUTCOMES[status] === waitOutcome(expectation);
}

function turnWithSteered(screen: Screen, steered: readonly string[]): Block[] {
  const blocks = blocksOf(screen);
  const start = blocks.findLastIndex((block) => block.mark === USER_MARK && !steered.some((text) => squash(block.text) === squash(text)));
  return blocks.slice(start + 1);
}

function showsTaskOutput(screen: Screen, expectation: WaitExpectation, steered: readonly string[]): boolean {
  return turnWithSteered(screen, steered).some(
    (block) => block.mark === DONE_MARK && isTaskOutputHead(block.head) && matchesTaskOutput(block.text.split('\n'), expectation),
  );
}

function todosShown(screen: Screen): readonly string[] | null {
  const start = screen.transcript.findLastIndex((row) => row.trim().startsWith(NEW_SESSION_NOTICE));
  const rows = screen.transcript.slice(start + 1);
  const head = rows.findLastIndex((row) => TODO_CARD_HEAD.test(row.trim().replace(/^[●├└│]\s*/, '')));
  if (head < 0) return [];
  const shown: string[] = [];
  for (const row of rows.slice(head + 1)) {
    const match = TODO_CARD_ROW.exec(row);
    if (match !== null) shown.push(`${match[1]} ${match[2]}`);
    else if (shown.length > 0 || row.trim() !== '') break;
  }
  return shown.length === 0 ? null : shown;
}

function toolHead({ name, target, status }: TargetedToolExpectation): string {
  if (name === 'AskUserQuestion') return ASKED;
  if (name === 'Bash') return `${status === 'running' ? 'Running' : 'Ran'} a command · $ ${target}`;
  return `Used ${name} (${target})`;
}

function toolStatus(block: Block): ToolStatus | undefined {
  if (block.mark === USER_MARK || block.mark === SHELL_MARK) return undefined;
  if (block.mark === DONE_MARK) return UNFINISHED_TOOL.test(block.head) ? 'running' : 'done';
  return squash(block.text).includes(squash(REJECTION_NOTICE)) ? 'rejected' : 'failed';
}

function printedLines(block: Block): string[] {
  return outputLines(block.text.split('\n').slice(1));
}

function outputLines(lines: readonly string[]): string[] {
  const note = lines.findIndex((line) => TRANSCRIPT_NOTES.some((prefix) => line.startsWith(prefix)));
  return (note < 0 ? lines : lines.slice(0, note)).map((line) => (line.startsWith(EARLIER_LINES_HIDDEN) ? line.slice(EARLIER_LINES_HIDDEN.length) : line));
}

export function showsTool(screen: Screen, expectation: ToolExpectation, steered: readonly string[]): boolean {
  if (expectation.name === 'TaskOutput') return showsTaskOutput(screen, expectation, steered);
  const head = toolHead(expectation);
  const output = wantedOutput(expectation);
  return latestTurn(screen).some(
    (block) =>
      (block.head === head || block.head.startsWith(`${head} · `)) &&
      toolStatus(block) === expectation.status &&
      (expectation.name !== 'AskUserQuestion' || asksQuestion(block, expectation.target)) &&
      (output === undefined || printedLines(block).includes(output)),
  );
}

function isGroupTitle(text: string): boolean {
  return GROUP_SUMMARY.test(text) || GROUP_ITEM.test(text);
}

function noGroups(): boolean {
  return false;
}

const PLAIN_VIEW: ReadingView = { isGroup: noGroups, whole: (shown) => Promise.resolve(shown) };

export function markedHeads(screen: Screen): string[] {
  return blocksOf(screen)
    .filter((block) => block.mark === DONE_MARK)
    .map((block) => block.head);
}

export function expandedGroup(marked: ReadonlySet<string>): IsGroup {
  return block => block.mark === DONE_MARK && isGroupTitle(block.head) && !marked.has(block.head);
}

export function toolGroupsFolded(screen: Screen, isGroup: IsGroup): boolean {
  return screen.input !== 'none' && screen.transcript.some(row => row.trim() !== '') && !blocksOf(screen).some(isGroup);
}

function shownGroups(blocks: readonly Block[], isGroup: IsGroup): ShownGroup[] {
  return blocks.filter(isGroup).map((block) => groupOf(block));
}

function groupOf(block: Block): ShownGroup {
  const lines = block.text.split('\n').slice(1);
  if (!GROUP_SUMMARY.test(block.head)) {
    return { title: block.head, item: true, members: [{ tool: groupedTool(block.head, true), head: block.head, output: lines }] };
  }
  const isTailLine = (line: string, index: number): boolean =>
    index === lines.length - 1 && line.startsWith(GROUP_TAIL) && groupedTool(line.slice(GROUP_BRANCH_WIDTH)) === undefined;
  const branched = lines.some((line, index) => !isTailLine(line, index) && GROUP_BRANCH.test(line));
  const members: { tool: GroupedTool | undefined; head: string; output: string[] }[] = [];
  for (const [index, line] of lines.entries()) {
    const tail = isTailLine(line, index);
    const row = branched ? (GROUP_BRANCH.test(line) && !tail ? line.slice(GROUP_BRANCH_WIDTH) : undefined) : index === 0 ? line : undefined;
    if (row !== undefined) {
      members.push({ tool: groupedTool(row), head: row, output: [] });
    } else if (!tail) {
      members.at(-1)?.output.push(line.replace(GROUP_GUIDE, '').trim());
    }
  }
  return { title: block.head, item: false, members };
}

function groupedTool(head: string, item = false): GroupedTool | undefined {
  if (isTaskOutputHead(head)) return 'TaskOutput';
  return (Object.keys(GROUPED_TOOLS) as GroupedTool[]).find((tool) => head.startsWith(`${item ? GROUPED_TOOLS[tool].title : GROUPED_TOOLS[tool].row} `));
}

function memberSuffix(member: GroupMember, head: string): string | undefined {
  if (member.head === head) return '';
  return member.head.startsWith(`${head}${GROUP_SUFFIX}`) ? member.head.slice(`${head}${GROUP_SUFFIX}`.length) : undefined;
}

function settledStatus(member: GroupMember, suffix: string): ToolStatus | undefined {
  if (suffix === GROUP_FAILED) return 'failed';
  if (suffix === GROUP_INTERRUPTED) return squash(member.output.join('\n')).includes(squash(REJECTION_NOTICE)) ? 'rejected' : 'failed';
  return undefined;
}

function kindProgress(group: ShownGroup, kind: GroupedKind): { readonly working: boolean; readonly counted: number } {
  const parts = group.title.split(GROUP_SUFFIX)[0]?.replace(GROUP_DIFF, '').toLowerCase().split(', ') ?? [];
  let working = false;
  let counted = 0;
  for (const part of parts) {
    const [, verb, count, noun] = GROUP_PART.exec(part) ?? [];
    if (noun === undefined || !noun.startsWith(kind.noun)) continue;
    if (verb === kind.present) working = true;
    if (verb === kind.past) counted += Number(count ?? 0);
  }
  return { working, counted };
}

function memberStatus(group: ShownGroup, member: GroupMember, tool: Exclude<GroupedTool, 'TaskOutput'>, target: string): ToolStatus | undefined {
  const kind = GROUPED_TOOLS[tool];
  const suffix = memberSuffix(member, `${group.item ? kind.title : kind.row} ${target}`);
  if (suffix === undefined) return undefined;
  const settled = settledStatus(member, suffix);
  if (settled !== undefined || group.item) return settled ?? 'done';
  const alike = group.members.filter((other) => other.tool !== undefined && GROUPED_TOOLS[other.tool].noun === kind.noun && GROUPED_TOOLS[other.tool].past === kind.past);
  const { working, counted } = kindProgress(group, kind);
  if (working) return alike.length === 1 || GROUP_ELAPSED.test(suffix) ? 'running' : undefined;
  const expected = kind.distinct ? new Set(alike.map((other) => memberPath(other, other.tool ?? tool))).size : alike.length;
  return counted === expected ? 'done' : undefined;
}

function memberPath(member: GroupMember, tool: GroupedTool): string {
  return member.head.slice(GROUPED_TOOLS[tool].row.length + 1).split(GROUP_SUFFIX)[0] ?? '';
}

function waitOutcomeOf(group: ShownGroup, member: GroupMember): WaitOutcome | 'running' | undefined {
  if (member.tool !== 'TaskOutput') return undefined;
  const status = taskOutputStatus(member.output);
  if (status !== undefined) return WAIT_OUTCOMES[status];
  if (group.item) return 'running';
  const suffix = member.head.split(GROUP_SUFFIX).slice(1).join(GROUP_SUFFIX);
  if (settledStatus(member, suffix) !== undefined) return undefined;
  return kindProgress(group, GROUPED_TOOLS.TaskOutput).working ? 'running' : undefined;
}

function showsGroupedTool(screen: Screen, expectation: ToolExpectation, steered: readonly string[], isGroup: IsGroup): boolean {
  if (expectation.name === 'AskUserQuestion') return false;
  if (expectation.name === 'TaskOutput') {
    const wanted = waitOutcome(expectation) ?? 'running';
    return shownGroups(turnWithSteered(screen, steered), isGroup).some((group) => group.members.some((member) => waitOutcomeOf(group, member) === wanted));
  }
  const output = wantedOutput(expectation);
  return shownGroups(latestTurn(screen), isGroup).some((group) =>
    group.members.some(
      (member) =>
        memberStatus(group, member, expectation.name, expectation.target) === expectation.status &&
        (output === undefined || outputLines(member.output).includes(output)),
    ),
  );
}

function cellsOf(row: string): number {
  return row.length + (row.match(TWO_CELL_BMP_CHARACTERS)?.length ?? 0);
}

export function withoutScrollbar(row: string, columns: number): string {
  return cellsOf(row) >= columns && SCROLLBAR.test(row) ? row.slice(0, -1).trimEnd() : row;
}

function scrolledRows(screen: Screen): readonly string[] {
  const rows = screen.transcript.slice(1).map((row) => row.trimEnd());
  const jump = rows.findIndex((row) => row.includes(JUMP_TO_BOTTOM));
  return jump < 0 ? rows : rows.slice(0, jump);
}

function overlapSize(upper: readonly string[], lower: readonly string[]): number {
  for (let overlap = Math.min(upper.length, lower.length) - 1; overlap > 0; overlap -= 1) {
    if (upper.slice(-overlap).every((row, index) => row === lower[index])) return overlap;
  }
  return 0;
}

export function joinedTranscript(pages: readonly Screen[]): Pick<Screen, 'transcript' | 'foregrounds'> {
  const transcript: string[] = [];
  const foregrounds: (string | undefined)[] = [];
  for (const page of pages) {
    const rows = scrolledRows(page);
    const overlap = overlapSize(transcript, rows);
    transcript.push(...rows.slice(overlap));
    // scrolledRows leaves out the pinned row at the top of each page.
    if (page.foregrounds) foregrounds.push(...page.foregrounds.slice(1 + overlap, 1 + rows.length));
  }
  return { transcript: ['', ...transcript], ...(foregrounds.length ? { foregrounds: [undefined, ...foregrounds] } : {}) };
}

export function acrossPages(pages: readonly Screen[]): readonly string[] {
  return joinedTranscript(pages).transcript;
}

function showsTurnStart(screen: Screen, steered: readonly string[]): boolean {
  return blocksOf({ ...screen, transcript: screen.transcript.slice(1) }).some(
    (block) => block.mark === USER_MARK && !steered.some((text) => squash(block.text) === squash(text)),
  );
}

function showsConversationStart(screen: Screen): boolean {
  return screen.transcript.some((row) => row.includes(WELCOME));
}

function endsWithStopNotice(screen: Screen): boolean {
  return lastEntryStopsTheTurn(screen.transcript);
}

function groupedReads(screen: Screen): GroupedRead[] {
  return latestTurn(screen)
    .filter((block) => READ_GROUP.test(block.head))
    .flatMap((block) => block.text.split('\n'))
    .flatMap((line): GroupedRead[] => {
      const file = GROUP_MEMBER_LINE.exec(line);
      if (file?.[1] === undefined) return [];
      if (file[2] === READ_GROUP_PENDING) return [{ path: file[1], status: undefined }];
      return [{ path: file[1], status: file[2] === READ_GROUP_FAILED ? 'failed' : 'done' }];
    });
}

function showsReadGroup(screen: Screen): boolean {
  return latestTurn(screen).some((block) => READ_GROUP.test(block.head));
}

function showsGroupedRead(screen: Screen, expectation: TargetedToolExpectation): boolean {
  return groupedReads(screen).some((file) => file.path === expectation.target && file.status === expectation.status);
}

function isReply(block: Block, isGroup: IsGroup): boolean {
  return block.mark === DONE_MARK && !TOOL_CARD.test(block.head) && !SWARM_CARD.test(block.head) && !isGroup(block);
}

export function answeredMessage(screen: Screen, text: string): boolean {
  return squash(latestUserMessage(screen) ?? '') === squash(text) && latestTurn(screen).some((block) => isReply(block, noGroups));
}

function showsReply(screen: Screen, text: string, isGroup: IsGroup = noGroups): boolean {
  return latestTurn(screen).some((block) => isReply(block, isGroup) && squash(block.text).includes(squash(text)));
}

export function replyCount(screen: Screen, text: string, isGroup: IsGroup = noGroups): number {
  return latestTurn(screen)
    .filter((block) => isReply(block, isGroup))
    .reduce((sum, block) => sum + squash(block.text).split(squash(text)).length - 1, 0);
}

function conversationBlocks(screen: Screen, isGroup: IsGroup = noGroups): Block[] {
  return blocksOf(screen).filter((block) => block.mark === USER_MARK || SWARM_CARD.test(block.head) || isReply(block, isGroup));
}

export function withForegrounds(page: Screen, getCell: (x: number, y: number) => { fgMode: number; fg: number }): Screen {
  const foregrounds = page.transcript.map((row, y) => {
    const column = row.search(/\S/);
    if (column < 3) return undefined;
    const { fgMode, fg } = getCell(column, y);
    return fgMode === 0 ? 'default' : `${fgMode}:${fg}`;
  });
  return { ...page, foregrounds };
}

// Parallel agents can finish in a different order from their replay. Only a
// complete group has enough evidence to compare its members without their timers.
function finishedAgents(title: string, rows: readonly string[], index: number): string | undefined {
  const count = /^(\d+) (?:.+ )?agents finished(?: · |$)/.exec(title)?.[1];
  if (count === undefined) return undefined;
  const members: string[] = [];
  for (const row of rows.slice(index + 1)) {
    const line = row.trim();
    const detail = GROUP_MEMBER_LINE.exec(line)?.[2];
    if (!detail) return undefined;
    const fields = detail.split(' · ');
    const status = fields.at(-1);
    const tools = fields.findLastIndex((field) => /^\d+ tools?$/.test(field));
    if (tools < 1 || (status !== '✓ Completed' && status !== '✗ Failed')) return undefined;
    // A live card can add the model and effort before its statistics.
    const model = fields.findIndex((field, at) => at > 0 && at < tools && COMMON_MODELS.some((name) => name === field));
    const description = fields.slice(0, model < 0 ? tools : model).join(' · ');
    members.push(`${description} · ${status}`);
    if (line.startsWith('└─ ')) return members.length === Number(count) ? JSON.stringify(members.toSorted()) : undefined;
  }
  return undefined;
}

const REPLY_BOUNDARIES = [...TRANSCRIPT_NOTES, ...PLAN_NOTICES, SESSION_RESUMED, TURN_COMPLETED, '◦ '];

type TranscriptRequest = Pick<ModelRequest, 'step' | 'userTextsSinceReply'> & Partial<Pick<ModelRequest, 'view'>>;

// Reloading drops the clipboard number and dimensions, but keeps the image marker.
function shownPrompt(line: string, requests: readonly TranscriptRequest[]): string {
  const at = line.lastIndexOf(' [image #');
  if (at < 0 || !IMAGE_PLACEHOLDER.test(line.slice(at + 1))) return line;
  const prompt = line.slice(0, at);
  const attached = requests.some(({ view }) => view?.messages.some(({ role, parts }) =>
    role === 'user' && parts[0]?.type === 'text' && parts[0].text.trimEnd() === prompt && parts.some(part => part.type === 'image')));
  return attached ? `${prompt} [image]` : line;
}

/** Leaves out the notices and the cards that the terminal UI words differently after a restart. */
export function shownEntries(screen: Screen, said: Said, requests: readonly TranscriptRequest[] = [], stoppedBeforeRequest: readonly boolean[] = []): ShownEntry[] {
  const markers = screen.transcript.filter((row) => row.trim() === TURN_STOPPED).length;
  let stop = 0;
  const thought = saidIn(requests.flatMap(({ step }) => step?.kind === 'reply' ? step.parts.flatMap((part) => part.type === 'think' ? [part.text] : []) : []));
  const entries: { readonly from: ShownEntry['from']; text: string }[] = [];
  let open: (typeof entries)[number] | undefined;
  for (const [index, row] of screen.transcript.entries()) {
    const mark = TRANSCRIPT_MARKS.find((candidate) => row.startsWith(`${ENTRY_INDENT}${candidate} `));
    const line = row.trim().slice(mark?.length ?? 0).trim();
    if (line === '') continue;
    // In scrollback the preview stays above the interruption even when the call was never submitted.
    const last = entries.at(-1);
    if (mark === undefined && line === TURN_STOPPED && last?.from === 'tools' && last.text.startsWith('Using ') && TOOL_CARD.test(last.text)) entries.pop();
    // A partial history may not contain every interruption. Keep the prompts if the counts differ.
    if (mark === undefined && line === TURN_STOPPED && markers === stoppedBeforeRequest.length) {
      if (stoppedBeforeRequest[stop] && last?.from === 'user') entries.pop();
      stop += 1;
    }
    if (mark === undefined && line === '… 1 messages' && last?.from === 'user') {
      const matching = requests.filter((request) => request.userTextsSinceReply.at(-1) === last.text);
      const step = matching.length === 1 ? matching[0]?.step : undefined;
      if (step?.kind === 'reply' && step.ending.type === 'complete') {
        const text = step.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('');
        if (text) entries.push({ from: 'model', text });
      }
    }
    if (mark === DONE_MARK && !said(line) && (thought(line) || Object.values(SWARM_MARKERS).includes(line) || /^Goal (paused|resumed)( by the user\.)?$/.test(line) || line.startsWith('bash task started in background ('))) {
      open = undefined;
      continue;
    }
    const command = mark === DONE_MARK ? /^Ran a command · \$ (.+?)(?: · \d+ more lines?)?$/.exec(line)?.[1] : undefined;
    if (command !== undefined) {
      entries.push({ from: 'command', text: command });
      open = undefined;
      continue;
    }
    const agents = mark === DONE_MARK ? finishedAgents(line, screen.transcript, index) : undefined;
    if (agents) {
      entries.push({ from: 'agents', text: agents });
      open = undefined;
      continue;
    }
    const agent = mark === undefined ? undefined : (AGENT_CARD.exec(line) ?? BACKGROUND_AGENT_CARD.exec(line))?.[1];
    const tools = agent !== undefined ? `Agent (${agent})` : mark === SHELL_MARK ? line : GROUP_SUMMARY.test(line) || (mark === DONE_MARK && TOOL_CARD.test(line)) ? toolsUsed(line) : undefined;
    // The terminal also indents status messages. Use the foreground only as
    // evidence for extra text. A known continuation can change style freely.
    const previous = screen.transcript[index - 1]?.trimEnd();
    const color = screen.foregrounds?.[index];
    const continuation = open?.from === 'model' && row.startsWith('   ') && previous
      && (!screen.foregrounds || color === 'default' || (color !== undefined && color === screen.foregrounds[index - 1]))
      && !REPLY_BOUNDARIES.some((prefix) => line.startsWith(prefix)) && !/^Worked \d+ turns? over /.test(line);
    if (tools === undefined && mark === undefined && open !== undefined && (continuation || said(line))) {
      open.text += `\n${line}`;
      continue;
    }
    open = undefined;
    if (tools === '') continue;
    if (tools !== undefined) entries.push({ from: 'tools', text: tools });
    else if (mark === USER_MARK || mark === DONE_MARK) {
      open = mark === USER_MARK ? { from: 'user', text: shownPrompt(line, requests) } : { from: 'model', text: line };
      entries.push(open);
    }
  }
  return entries;
}

export function transcriptCount(screen: Screen, text: string, isGroup: IsGroup = noGroups): number {
  return conversationBlocks(screen, isGroup).reduce((sum, block) => sum + squash(block.text).split(squash(text)).length - 1, 0);
}

function conversationEntries(screen: Screen): string {
  const entries = conversationBlocks(screen).map((block) => `${block.mark} ${block.text.replaceAll('\n', '\n  ')}`);
  return entries.length === 0 ? '(no messages)' : entries.join('\n');
}

function terminalModes(output: string, exitStatus: RegExp): readonly string[] | undefined {
  const marker = output.search(exitStatus);
  if (marker < 0) return undefined;
  const words = output.slice(marker).replaceAll(TERMINAL_ESCAPE, ' ').split(/[\s;]+/);
  return words.includes('icanon') || words.includes('-icanon') ? words : undefined;
}

function latestTurnEntries(screen: Screen): string {
  const entries = latestTurn(screen).map((block) => `${block.mark} ${block.text.replaceAll('\n', '\n  ')}`);
  return entries.length === 0 ? '(nothing after the last user message)' : entries.join('\n');
}

export class TuiDriver implements SurfaceDriver<'tui'> {
  private readonly pty: IPty;
  private readonly networkLog: string;
  private readonly exitStatus: RegExp | undefined;
  private ptyExit: number | undefined;
  private readonly terminal = new VirtualTerminal(COLUMNS, ROWS);
  private readonly inputs: string[] = [];
  private output = '';
  private unshown = '';
  private notes = '';
  private readonly lastPrompt: string | undefined;
  private readonly workspace: string;
  private closed = false;
  private released = false;
  private left = false;
  private resumeCommand: readonly string[] | undefined;
  private size: WindowSize;
  private fullRedraws = 0;
  private screenClears = 0;
  private clearTail = '';
  private redrawTail = '';
  private frames = 0;
  private barrierLeft = false;
  private frameTail = '';
  private retryTail = '';
  private retryNotices: string[] = [];
  private received = 0;
  private readonly kitty: boolean;
  private readonly fullscreen: boolean;
  private readonly floatingMenu: boolean;
  private models: readonly string[];
  private readonly clipboard: string | undefined;
  private readonly account: KimiAccount | undefined;
  private readonly browser: StandInBrowser | undefined;
  private keyboardFlags = 0;
  private bells = 0;
  private bellsSeen = 0;
  private bellTail = '';
  private reportsFocus = false;
  private reportsMouse = false;
  private windowTitle: string | undefined;
  private behindSessionList: readonly string[] | undefined;
  private recalled: string | undefined;
  private typedAt = 0;
  private selected: { readonly y: number; readonly from: number; readonly to: number } | undefined;
  private readonly pastedBlocks = new Map<string, string>();
  private readonly keyboardStack: number[] = [];
  private keyboardTail = '';
  private modifyOtherKeys = false;
  private keyboardProblem: string | undefined;
  private turn: Turn | undefined;
  private queued: QueuedMessage[] = [];
  private steered: string[] = [];
  private prompted = false;
  private inUse: string | undefined;
  private readonly answeredPages = new Set<string>();
  private readonly cast: CastRecorder | undefined;
  private readonly castFile: string;

  constructor(
    pty: IPty,
    networkLog: string,
    exitMarker: string | undefined,
    { workspace, lastPrompt, size, kitty, fullscreen, floatingMenu, models, clipboard, account, browser, terminalLagMs, cast, castFile }: {
      readonly cast: CastRecorder | undefined;
      readonly castFile: string;
      readonly workspace: string;
      readonly lastPrompt: string | undefined;
      readonly size: WindowSize;
      readonly kitty: boolean;
      readonly fullscreen: boolean;
      readonly floatingMenu: boolean;
      readonly models: readonly string[];
      readonly clipboard: string | undefined;
      readonly account: KimiAccount | undefined;
      readonly browser: StandInBrowser | undefined;
      readonly terminalLagMs: number | undefined;
    },
    private readonly startup?: WindowsStartup,
  ) {
    this.pty = pty;
    this.cast = cast;
    this.castFile = castFile;
    this.models = account === undefined ? models : [...models, account.modelName, account.modelDisplayName];
    this.clipboard = clipboard;
    this.account = account;
    this.browser = browser;
    this.kitty = kitty;
    this.fullscreen = fullscreen;
    this.floatingMenu = floatingMenu;
    this.size = size;
    this.terminal.resize(TERMINAL_SIZES[size].columns, TERMINAL_SIZES[size].rows);
    this.networkLog = networkLog;
    this.workspace = workspace;
    this.lastPrompt = lastPrompt;
    this.exitStatus = exitMarker === undefined ? undefined : new RegExp(`${exitMarker}(-?[1-9]\\d*|0)(?=\\s|\\x1b|$)`);
    const arrive = lagged(terminalLagMs);
    pty.onData((text) => {
      startup?.mark('first PTY output');
      cast?.output(text);
      arrive(() => {
        this.received += text.length;
        this.output = (this.output + text).slice(-OUTPUT_TAIL);
        this.countFullRedraws(text);
        this.countFrames(text);
        this.followNotifications(text);
        this.followRetries(text);
        if (this.kitty) this.followKeyboard(text);
        this.show(text);
      });
    });
    pty.onExit(({ exitCode }) => {
      this.closed = true;
      cast?.exit(exitCode);
      arrive(() => {
        this.ptyExit = exitCode;
        this.terminal.write(this.unshown);
        this.unshown = '';
        this.released = true;
      });
    });
    this.terminal.onReply((reply) => {
      if (this.exitCode() === undefined && !this.closed) pty.write(reply);
    });
  }

  async ready(workspaceTrust?: SurfaceLaunch['workspaceTrust'], pick?: SessionPick, migration?: SurfaceLaunch['kimiCliMigration']): Promise<void> {
    if (migration !== undefined) await this.migrateKimiCliData();
    if (workspaceTrust !== undefined) {
      await this.wait('the workspace trust prompt', (screen) =>
        screen.viewport.some((line) => line.includes('Trust this project?')) &&
        screen.viewport.some((line) => line.includes('Trust and continue'))
          ? true
          : undefined,
      );
      this.assertKeyboard();
      if (workspaceTrust === 'exit') {
        this.write(KEYS.escape);
        await this.waitForExit('declining workspace trust');
        return;
      }
      this.write(KEYS.up);
      await this.wait('the Trust and continue option to be selected', (screen) =>
        screen.viewport.some((line) => line.trim() === '❯ Trust and continue') ? true : undefined,
      );
      this.write(KEYS.enter);
    }
    if (pick !== undefined) await this.pickStartupSession(pick);
    await this.wait('the TUI to show its editor and the session model', (screen) => {
      if (this.startup && screen.viewport.some(line => line.trim())) this.startup.mark('first nonblank screen');
      return screen.input === 'editor' && screen.viewport.some((line) => namesSessionModel(line, this.models) || (this.account?.only === true && line.includes(NO_MODEL))) ? true : undefined;
    });
    this.startup?.mark('editor and model ready');
    this.assertKeyboard();
    const { lastPrompt } = this;
    if (lastPrompt !== undefined) {
      await this.wait(`the resumed conversation to show ${JSON.stringify(lastPrompt)}`, (screen) => (showsUserMessage(screen, lastPrompt) ? true : undefined));
    }
  }

  private async migrateKimiCliData(): Promise<void> {
    await this.chooseMigration(MIGRATION_ASK, MIGRATE_NOW);
    await this.chooseMigration(MIGRATION_SESSIONS_ASK, MIGRATE_SESSIONS);
    await this.wait('the migration to finish and count the migrated sessions', (screen) =>
      screen.viewport.some((row) => row.trim() === MIGRATION_DONE) && screen.viewport.some((row) => MIGRATED_SESSIONS.test(row.trim())) ? true : undefined,
    );
    this.write(KEYS.enter);
  }

  private async chooseMigration(question: string, choice: RegExp): Promise<void> {
    const options = (screen: Screen): readonly string[] | undefined => {
      const rows = screen.viewport.map((row) => row.trim());
      const asked = rows.indexOf(question);
      return asked < 0 ? undefined : rows.slice(asked + 1).filter((row) => row !== '').slice(0, MIGRATION_CHOICES);
    };
    let shown = await this.wait(`the migration screen to ask ${JSON.stringify(question)}`, options);
    for (let moves = 0; !shown.some((row) => row.startsWith(MIGRATION_POINTER) && choice.test(row.slice(MIGRATION_POINTER.length))); moves += 1) {
      if (moves > MIGRATION_CHOICES) throw this.failure(`The migration screen offers no choice matching ${String(choice)} for ${JSON.stringify(question)}.`, await this.read());
      const left = shown.find((row) => row.startsWith(MIGRATION_POINTER));
      this.write(KEYS.down);
      shown = await this.wait('the migration screen to move its selection', (screen) => {
        const now = options(screen);
        return now !== undefined && now.find((row) => row.startsWith(MIGRATION_POINTER)) !== left ? now : undefined;
      });
    }
    this.write(KEYS.enter);
  }

  private async pickStartupSession({ pick: title, firstPrompt }: SessionPick): Promise<void> {
    const cards = await this.showProjectSessions(await this.wait('kimi -S to show the session picker', (screen) => sessionCards(screen)));
    const target = cards.find((card) => card.title === title);
    if (target === undefined) {
      const listed = cards.length === 0 ? '(no sessions)' : cards.map((card) => card.title).join('\n');
      throw this.failure(`relaunch() found no session titled ${JSON.stringify(title)} in the picker kimi -S showed. It lists:\n${listed}`, await this.read());
    }
    await this.resumePickedSession('relaunch()', title, cards, target, firstPrompt);
  }

  async idle(): Promise<boolean> {
    return this.turnOver(await this.read());
  }

  reopenState(): ReopenState {
    return { size: this.size, ...(this.models.length === 0 ? {} : { models: this.models }), ...(this.resumeCommand === undefined ? {} : { resumeCommand: this.resumeCommand }) };
  }

  async expectTranscript(text: string, expectedCount: 0 | 1 = 1): Promise<void> {
    if (expectedCount === 0) await this.idleScreen('expectTranscript()');
    if (this.fullscreen) {
      await this.inExpandedView(async (view) => {
        const counted = (screen: Screen): Screen | undefined => (transcriptCount(screen, text, view.isGroup) > 0 ? screen : undefined);
        const settled = await this.settleConversation(`${JSON.stringify(text)} in the conversation`, counted, async (shown) => counted(await view.whole(shown, showsConversationStart)));
        const shown = 'over' in settled ? settled.over : settled.found;
        const screen = this.turnOver(shown) ? await view.whole(shown, showsConversationStart) : shown;
        this.checkTranscriptCount(text, expectedCount, screen, shown, view.isGroup);
      });
      return;
    }
    const settled = await this.settleConversation(`${JSON.stringify(text)} in the conversation`, (screen) => (transcriptCount(screen, text) > 0 ? screen : undefined));
    const screen = 'over' in settled ? settled.over : settled.found;
    this.checkTranscriptCount(text, expectedCount, screen, screen, noGroups);
  }

  private checkTranscriptCount(text: string, expectedCount: 0 | 1, screen: Screen, shown: Screen, isGroup: IsGroup): void {
    const times = transcriptCount(screen, text, isGroup);
    if (expectedCount === 0) {
      if (times > 0) throw new UnexpectedTranscriptText(text, times, conversationEntries(screen));
      return;
    }
    if (times === 0) {
      throw this.failure(`expectTranscript() did not find ${JSON.stringify(text)} in the conversation. It shows:\n${conversationEntries(screen)}`, shown);
    }
    if (times > 1) {
      throw this.failure(`expectTranscript() found ${JSON.stringify(text)} ${times} times in the conversation; it must appear exactly once.\n${conversationEntries(screen)}`, shown);
    }
  }

  async expectNotice(text: string): Promise<void> {
    const settled = await this.settle(`a notice showing ${JSON.stringify(text)}`, (screen) => (notices(screen, text) > 0 ? screen : undefined));
    const shown = 'over' in settled ? settled.over : settled.found;
    const screen = this.fullscreen && this.turnOver(shown) ? await this.readAcrossPages(shown, showsConversationStart) : shown;
    const times = notices(screen, text);
    if (times === 0) {
      throw this.failure(`expectNotice() found no notice showing ${JSON.stringify(text)} in the transcript. It shows:\n${screen.transcript.join('\n')}`, shown);
    }
    if (times > 1) {
      throw this.failure(`expectNotice() found ${times} notices showing ${JSON.stringify(text)}; it must appear exactly once.\n${screen.transcript.join('\n')}`, shown);
    }
  }

  async startCompaction(): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('startCompaction() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.queued = [];
    await this.command(COMPACT_COMMAND);
    const outcome = await this.wait('the CLI to start compacting the context', (screen) => {
      if (this.appeared(before, screen, (shown) => compactionNotices(shown, COMPACTION_CANCELLED))) return 'cancelled' as const;
      if (this.appeared(before, screen, (shown) => compactionNotices(shown, COMPACTION_DONE))) return 'done' as const;
      return !this.turnOver(screen) && screen.viewport.some((row) => row.includes(COMPACTION_RUNNING)) ? ('running' as const) : undefined;
    });
    if (outcome !== 'running') throw this.failure(`startCompaction() found the compaction already ${outcome}; hold the reply of the compaction lane so it is still running.`, await this.read());
  }

  async compact(instruction?: string): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('compact() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.queued = [];
    await this.command(instruction === undefined ? COMPACT_COMMAND : `${COMPACT_COMMAND} ${instruction}`);
    const outcome = await this.wait('the CLI to finish compacting the context', (screen) => {
      if (this.appeared(before, screen, (shown) => compactionNotices(shown, COMPACTION_CANCELLED))) return 'cancelled' as const;
      return this.appeared(before, screen, (shown) => compactionNotices(shown, COMPACTION_DONE)) && this.turnOver(screen) ? ('done' as const) : undefined;
    });
    if (outcome === 'cancelled') throw this.failure('compact() saw the compaction cancelled.', await this.read());
  }

  async compactDuringTurn(instruction?: string): Promise<void> {
    const verb = 'compactDuringTurn()';
    const screen = await this.read();
    this.assertTurnRunning(verb, screen);
    this.assertEmptyInput(verb, screen);
    const earlier = scheduledCompaction(screen);
    if (earlier !== undefined) throw this.failure(`${verb} found a compaction scheduled already: ${JSON.stringify(earlier)}.`, screen);
    if (screen.status.some((line) => ACTIVITY.test(line) && line.includes(COMPACTION_RUNNING))) {
      throw this.failure(`${verb} cannot schedule a compaction while a compaction is running.`, screen);
    }
    const alreadyRunningBefore = screen.viewport.filter((line) => line.includes(COMPACT_WHILE_COMPACTING)).length;
    await this.command(instruction === undefined ? COMPACT_COMMAND : `${COMPACT_COMMAND} ${instruction}`);
    const wanted = instruction === undefined ? COMPACTION_SCHEDULED : `${COMPACTION_SCHEDULED}: ${instruction}`;
    const settled = await this.settle(`${JSON.stringify(wanted)} above the input box`, (current) => {
      const scheduled = scheduledCompaction(current);
      if (scheduled !== undefined) return { kind: 'scheduled' as const, found: scheduled };
      if (current.viewport.filter((line) => line.includes(COMPACT_WHILE_COMPACTING)).length > alreadyRunningBefore) {
        return { kind: 'compacting' as const };
      }
      return undefined;
    });
    if ('over' in settled) throw this.failure(`${verb} did not see the compaction scheduled before the turn ended.`, settled.over);
    if (settled.found.kind === 'compacting') throw this.failure(`${verb} cannot schedule a compaction while a compaction is running.`, await this.read());
    if (settled.found.found !== wanted) throw this.failure(`${verb} wanted ${JSON.stringify(wanted)} above the input box, but it shows ${JSON.stringify(settled.found.found)}.`, await this.read());
  }

  async fork(): Promise<void> {
    const before = await this.idleForSessions('fork()');
    if (conversationBlocks(before).length === 0) throw this.failure('fork() needs a session with messages, but the conversation is empty.', before);
    await this.command(FORK_COMMAND);
    const failures = (screen: Screen): number => screen.viewport.filter((line) => FORK_FAILED.some((failure) => line.includes(failure))).length;
    const outcome = await this.wait('the CLI to fork the session', (screen): ForkOutcome | undefined => {
      const forked = screen.viewport.map((line) => FORKED_SESSION.exec(line)?.[1]).findLast((id) => id !== undefined);
      if (forked !== undefined && !before.viewport.some((line) => line.includes(forked))) return { kind: 'forked', id: forked };
      return failures(screen) > failures(before) ? { kind: 'failed', screen } : undefined;
    });
    if (outcome.kind === 'failed') throw this.failure('fork() needs a session with messages, but the CLI could not fork the session.', outcome.screen);
    const cards = await this.openSessionPicker('fork()');
    if (!cards.some((card) => card.id === outcome.id)) {
      const shown = await this.read();
      await this.closeSessionPicker();
      throw this.failure(`fork() forked the session into ${outcome.id}, but /sessions does not list it; it lists ${describeCards(cards)}.`, shown);
    }
    await this.resumeFromPicker('fork()', outcome.id);
  }

  async deleteSession(title: string): Promise<void> {
    const cards = await this.openSessionPicker('deleteSession()');
    const matching = cards.filter((card) => card.title === title);
    if (matching.length !== 1 || matching[0]!.current) {
      const shown = await this.read();
      await this.closeSessionPicker();
      const reason =
        matching.length === 0 ? 'no session has that title' : matching.length > 1 ? `${matching.length} sessions have that title` : 'it is the open session; open another one first';
      throw this.failure(`deleteSession() cannot pick the session ${JSON.stringify(title)}: ${reason}. /sessions lists ${describeCards(cards)}.`, shown);
    }
    const target = matching[0]!.id;
    await this.selectSessionCard('deleteSession()', target);
    this.write(KEYS.deleteSession);
    await this.wait(`the CLI to ask before deleting ${JSON.stringify(title)}`, (screen) => (pickerAsksToDelete(screen) ? true : undefined));
    this.write(KEYS.confirmDelete);
    await this.wait(`/sessions to drop ${JSON.stringify(title)}`, (screen) => {
      const now = sessionCards(screen);
      return now !== undefined && !pickerAsksToDelete(screen) && !now.some((card) => card.id === target) ? true : undefined;
    });
    await this.closeSessionPicker();
  }

  async expectSessions(titles: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    const deadline = Date.now() + TIMEOUTS.server;
    for (;;) {
      const cards = await this.openSessionPicker('expectSessions()');
      let shown: Screen;
      try {
        shown = await this.read();
      } finally {
        await this.closeSessionPicker();
      }
      if (shown.viewport.some((row) => SESSION_LIST_WINDOW.test(row.trim()))) {
        throw this.failure('expectSessions() can read only the sessions /sessions shows at once; keep the scenario to fewer sessions.', shown);
      }
      const mismatch = sessionMismatch(titles, cards.map((card) => card.title));
      if (mismatch === undefined) return;
      if (control && !sessionMismatch(control.against, mismatch.listed)) {
        throw new ObservedMismatch(this.failure(`expectSessions() wanted /sessions to list ${JSON.stringify(mismatch.wanted)}, but it listed ${JSON.stringify(mismatch.listed)}.`, shown).message);
      }
      if (Date.now() >= deadline) {
        const { wanted, listed } = mismatch;
        throw this.failure(`expectSessions() wanted /sessions to list ${JSON.stringify(wanted)}, but it still listed ${JSON.stringify(listed)} after ${TIMEOUTS.server} ms.`, shown);
      }
    }
  }

  private async idleForSessions(verb: string): Promise<Screen> {
    const screen = await this.wait('the turn to end', (current) => (this.turnOver(current) || current.input === 'approval' || current.input === 'question' ? current : undefined));
    if (!this.turnOver(screen)) throw this.failure(`${verb} needs an idle product, but an approval or a question is pending.`, screen);
    return screen;
  }

  private async openSessionPicker(verb: string): Promise<readonly SessionCard[]> {
    await this.idleForSessions(verb);
    await this.command(SESSIONS_COMMAND);
    return this.showProjectSessions(await this.wait('/sessions to list the sessions', (current) => sessionCards(current)));
  }

  private async showProjectSessions(cards: readonly SessionCard[]): Promise<readonly SessionCard[]> {
    let shown = cards;
    for (let presses = 0; presses < SESSION_TAB_COUNT; presses += 1) {
      const screen = await this.read();
      const tab = sessionPickerTitle(screen);
      if (tab === PROJECT_SESSIONS || !screen.viewport.some((row) => row.includes(SESSION_TABS_HINT))) return shown;
      this.write(KEYS.complete);
      shown = await this.wait(`/sessions to switch from ${tab ?? 'its tab'} to the next tab`, (current) => {
        const next = sessionPickerTitle(current);
        return next !== undefined && next !== tab ? sessionCards(current) : undefined;
      });
    }
    throw this.failure(`/sessions never showed ${PROJECT_SESSIONS} after ${SESSION_TAB_COUNT} presses of Tab.`, await this.read());
  }

  private async closeSessionPicker(): Promise<void> {
    this.write(KEYS.escape);
    await this.wait('/sessions to close', (screen) => (sessionCards(screen) === undefined && screen.input === 'editor' ? true : undefined));
  }

  private async selectSessionCard(verb: string, id: string): Promise<void> {
    let cards = await this.wait('/sessions to show its cards', (screen) => sessionCards(screen));
    for (let moves = 0; cards.find((card) => card.selected)?.id !== id; moves += 1) {
      if (moves > cards.length) throw this.failure(`${verb} could not select the session ${id} in /sessions.`, await this.read());
      const from = cards.find((card) => card.selected)?.id;
      const below = cards.findIndex((card) => card.id === id) > cards.findIndex((card) => card.selected);
      this.write(below ? KEYS.down : KEYS.up);
      cards = await this.wait('/sessions to move the selection', (screen) => {
        const next = sessionCards(screen);
        return next !== undefined && next.find((card) => card.selected)?.id !== from ? next : undefined;
      });
    }
  }

  private async resumeFromPicker(verb: string, id: string): Promise<void> {
    await this.selectSessionCard(verb, id);
    this.write(KEYS.enter);
    await this.wait(`the CLI to resume the session ${id}`, (screen) => (sessionCards(screen) === undefined && screen.input === 'editor' && resumedSession(screen, id) ? true : undefined));
    this.queued = [];
    this.turn = undefined;
    this.recalled = undefined;
  }

  async newSession(): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('newSession() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.queued = [];
    await this.command(NEW_SESSION_COMMAND);
    await this.wait('the CLI to report a new session', (screen) =>
      screen.startedSession !== undefined && screen.startedSession !== before.startedSession && screen.input === 'editor' ? true : undefined,
    );
    this.turn = undefined;
  }

  async newWorktreeSession(): Promise<void> {
    const before = await this.idleScreen('newWorktreeSession()');
    this.assertEmptyInput('newWorktreeSession()', before);
    await this.openWorktreePanel('newWorktreeSession()', before);
    this.write(KEYS.newWorktree);
    const form = await this.wait(`the ${WORKTREE_FORM_TITLE} form`, (screen) => worktreeForm(screen.viewport));
    if (form.sessionField) {
      this.write(KEYS.complete);
      this.write(KEYS.complete);
      const focused = await this.wait('the Session field of the form to take the arrow keys', (screen) => (screen.viewport.some((line) => line.includes(WORKTREE_SESSION_HINT)) ? screen : undefined));
      if (!focused.viewport.some((line) => line.includes(WORKTREE_START_NEW))) this.write(KEYS.right);
      await this.wait(`${WORKTREE_START_NEW} to be chosen`, (screen) => (screen.viewport.some((line) => line.includes(WORKTREE_START_NEW)) ? true : undefined));
    }
    this.write(KEYS.enter);
    const outcome = await this.wait('the CLI to enter the new worktree, or the form to refuse it', (screen) => {
      const entered = screen.viewport.findLast((line) => WORKTREE_ENTERED.test(line));
      if (entered !== undefined && !before.viewport.includes(entered) && screen.input === 'editor') return { kind: 'entered' as const };
      const refusal = worktreeFormError(screen) ?? lastCommandFailure(screen, before);
      return refusal === undefined ? undefined : { kind: 'refused' as const, refusal, screen };
    });
    if (outcome.kind === 'refused') {
      await this.closeWorktreePanel();
      throw this.failure(`newWorktreeSession() found that the product cannot create a worktree here: ${outcome.refusal}`, outcome.screen);
    }
    this.turn = undefined;
    this.queued = [];
    this.recalled = undefined;
    await this.wait('the new worktree session to be idle', (screen) => (this.turnOver(screen) ? true : undefined));
  }

  async switchWorktree(name: string): Promise<void> {
    const verb = 'switchWorktree()';
    const before = await this.idleScreen(verb);
    this.assertEmptyInput(verb, before);
    const rows = await this.openWorktreePanel(verb, before);
    try {
      await this.selectCheckout(verb, name, rows);
    } catch (error) {
      await this.closeWorktreePanel();
      throw error;
    }
    this.write(KEYS.enter);
    const source = basename(this.workspace);
    await this.wait(`the terminal to enter ${name}`, (screen) => {
      if (screen.input !== 'editor' || worktreeLayer(screen.viewport) !== undefined) return undefined;
      const notice = screen.viewport.map((line) => line.trim()).findLast((line) => /^(?:Back in |Now working in worktree )/.test(line));
      const arrived = name === source
        ? notice?.startsWith('Back in ') && notice.replaceAll('\\', '/').endsWith(`/${source}`)
        : notice === `Now working in worktree ${name}`;
      return arrived ? true : undefined;
    });
    this.turn = undefined;
    this.queued = [];
    this.recalled = undefined;
    await this.wait('the selected checkout to be ready', (screen) => this.turnOver(screen) || undefined);
  }

  private async selectCheckout(verb: string, name: string, initial: readonly WorktreeRow[]): Promise<void> {
    let rows = initial;
    if (rows.filter((row) => row.name === name).length !== 1) {
      throw this.failure(`${verb} needs one checkout named ${JSON.stringify(name)}, found ${JSON.stringify(rows.map((row) => row.name))}.`, await this.read());
    }
    for (let moves = 0; !rows.some((row) => row.name === name && row.selected); moves += 1) {
      const from = rows.findIndex((row) => row.selected);
      const to = rows.findIndex((row) => row.name === name);
      if (from < 0 || to < 0 || moves >= initial.length) throw this.failure(`${verb} could not move the selection to ${name}.`, await this.read());
      this.write(to > from ? KEYS.down : KEYS.up);
      rows = await this.wait('the worktree selection to move', (screen) => {
        const next = worktreePanel(screen.viewport)?.rows;
        return next !== undefined && next.findIndex((row) => row.selected) !== from ? next : undefined;
      });
    }
  }

  async deleteWorktree(choice: 'keep' | 'delete', uncommittedFiles: number): Promise<void> {
    const before = await this.idleScreen('deleteWorktree()');
    this.assertEmptyInput('deleteWorktree()', before);
    const rows = await this.openWorktreePanel('deleteWorktree()', before);
    try {
      const source = this.workspace.slice(Math.max(this.workspace.lastIndexOf('/'), this.workspace.lastIndexOf('\\')) + 1);
      const targets = rows.filter((row) => row.name !== source);
      if (targets.length !== 1) {
        throw this.failure(`deleteWorktree() needs exactly one worktree besides the source checkout; found ${targets.length}: ${JSON.stringify(rows.map((row) => row.name))}.`, await this.read());
      }
      const target = targets[0]!;
      await this.selectCheckout('deleteWorktree()', target.name, rows);
      this.write(KEYS.deleteWorktree);
      const asked = await this.wait(`the ${JSON.stringify(`Delete worktree ${target.name}?`)} confirmation, or a notice refusing it`, (screen) => {
        if (screen.viewport.some((line) => line.includes(`Delete worktree ${target.name}?`))) return { kind: 'asked' as const, screen };
        const notice = worktreePanel(screen.viewport)?.notice;
        return notice === undefined || notice.startsWith(`Checking ${target.name}`) ? undefined : { kind: 'refused' as const, notice, screen };
      });
      if (asked.kind === 'refused') throw this.failure(`deleteWorktree() was refused by the worktree panel: ${asked.notice}`, asked.screen);
      const text = asked.screen.viewport.join('\n');
      const losses = [...text.matchAll(/\b(\d+) uncommitted files? will be lost\./g)].map((match) => Number(match[1]));
      const lossShown = uncommittedFiles === 0 ? losses.length === 0 : losses.length === 1 && losses[0] === uncommittedFiles;
      if (!lossShown || text.includes(`Force delete worktree`)) {
        const problem = lossShown
          ? 'the worktree is locked or has submodules, so the product offers only Force delete'
          : `the confirmation warns about ${losses.length === 0 ? 'no uncommitted files' : `${losses.join(', ')} uncommitted file(s)`}, but the scenario expected ${uncommittedFiles}`;
        throw this.failure(`deleteWorktree() did not answer the confirmation: ${problem}.`, asked.screen);
      }
      const label = choice === 'keep' ? WORKTREE_KEEP : WORKTREE_DELETE;
      if (choice === 'delete') this.write(KEYS.down);
      await this.wait(`${label} to be selected`, (screen) => (screen.viewport.some((line) => line.trim() === `${USER_MARK} ${label}`) ? true : undefined));
      this.write(KEYS.enter);
      const outcome = await this.wait(choice === 'keep' ? `the worktree panel to list ${target.name} again` : `the panel to report Deleted ${target.name}.`, (screen) => {
        const panel = worktreePanel(screen.viewport);
        if (panel === undefined) return undefined;
        if (choice === 'keep') return panel.rows.some((row) => row.name === target.name) ? { kind: 'done' as const } : undefined;
        if (screen.viewport.some((line) => line.includes(`Deleted ${target.name}.`))) return { kind: 'done' as const };
        const notice = panel.notice;
        return notice === undefined || notice.startsWith(`Deleting ${target.name}`) ? undefined : { kind: 'failed' as const, notice, screen };
      });
      if (outcome.kind === 'failed') throw this.failure(`deleteWorktree() saw the deletion fail: ${outcome.notice}`, outcome.screen);
    } finally {
      await this.closeWorktreePanel();
    }
  }

  private async openWorktreePanel(verb: string, before: Screen): Promise<readonly WorktreeRow[]> {
    await this.command(WORKTREE_COMMAND);
    const opened = await this.wait('the worktree panel to list the checkouts, or the CLI to refuse /worktree', (screen) => {
      const panel = worktreePanel(screen.viewport);
      if (panel !== undefined) return { kind: 'opened' as const, rows: panel.rows };
      const refusal = lastCommandFailure(screen, before);
      return refusal === undefined ? undefined : { kind: 'refused' as const, refusal, screen };
    });
    if (opened.kind === 'refused') throw this.failure(`${verb} found that the product cannot create a worktree here: ${opened.refusal}`, opened.screen);
    return opened.rows;
  }

  private async closeWorktreePanel(): Promise<void> {
    let { layer } = await this.wait('the worktree panel, a dialog over it, or the message input', (screen) => {
      const shown = worktreeLayer(screen.viewport);
      return shown !== undefined || screen.input === 'editor' ? { layer: shown } : undefined;
    });
    while (layer !== undefined) {
      const back = layer === 'panel' ? undefined : 'panel';
      this.write(KEYS.escape);
      await this.wait(back === undefined ? 'Esc to close the worktree panel and bring back the message input' : `Esc on the worktree ${layer} to bring back the panel`, (screen) =>
        worktreeLayer(screen.viewport) === back && (back !== undefined || screen.input === 'editor') ? true : undefined,
      );
      layer = back;
    }
  }

  async renameSession(title: string): Promise<void> {
    const before = await this.idleScreen('renameSession()');
    this.assertEmptyInput('renameSession()', before);
    if (!title.trim() || title.trim() !== title || /[\r\n]/.test(title)) {
      throw this.failure('renameSession() needs a nonempty single-line title without surrounding whitespace.', before);
    }
    const command = async (screen: Screen, input: string, notice: string): Promise<Screen> => {
      await this.command(input);
      return this.wait(`${input} to report ${JSON.stringify(notice)}`, (now) => {
        const error = lastCommandFailure(now, screen);
        if (error !== undefined) throw this.failure(`renameSession() failed: ${error}`, now);
        return this.turnOver(now) && this.appeared(screen, now, (shown) => shown.transcript.filter((row) => row.trim() === notice).length) ? now : undefined;
      });
    };
    const changed = await command(before, `/title ${title}`, `Session title set to: ${title}`);
    await command(changed, '/title', `Session title: ${title}`);
  }

  async openSession(title: string, turns?: readonly ShownTurn[]): Promise<void> {
    const { cards, target } = await this.otherSessionCard('openSession()', title);
    const latest = turns?.slice(-TURNS_SHOWN_AFTER_RESUME);
    await this.resumePickedSession('openSession()', title, cards, target, latest?.[0]?.prompt);
    if (latest === undefined) return;
    const resumed = await this.read();
    const whole = this.fullscreen ? await this.readAcrossPages(resumed, showsConversationStart) : resumed;
    const problem = turnsProblem(conversationBlocks(whole).map(({ mark, text }) => (mark === USER_MARK ? { from: 'user', text: text.replace(SENT_PICTURE, '') } : { from: 'model', text })), latest);
    if (problem !== undefined) throw this.failure(`openSession() resumed ${JSON.stringify(title)} and read its latest ${latest.length} turns: ${problem}.`, resumed);
  }

  async openBrokenSession(title: string, problem: string): Promise<void> {
    const { target } = await this.otherSessionCard('openBrokenSession()', title);
    await this.selectSessionCard('openBrokenSession()', target.id);
    const before = await this.read();
    const told = (shown: Screen): number => notices(shown, problem);
    this.write(KEYS.enter);
    const outcome = await this.wait(`the terminal UI to say it cannot resume ${target.id} because ${JSON.stringify(problem)}`, (screen) => {
      if (resumedSession(screen, target.id)) return 'resumed' as const;
      return told(screen) > told(before) || this.appeared(before, screen, told) ? ('told' as const) : undefined;
    });
    if (outcome === 'resumed') {
      this.turn = undefined;
      this.queued = [];
      this.recalled = undefined;
      throw this.failure(`openBrokenSession() picked ${JSON.stringify(title)}, which this release cannot read, but the terminal UI resumed it instead of saying ${JSON.stringify(problem)}.`, await this.read());
    }
    if (sessionCards(await this.read()) !== undefined) await this.closeSessionPicker();
  }

  private async otherSessionCard(verb: string, title: string): Promise<{ readonly cards: readonly SessionCard[]; readonly target: SessionCard }> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure(`${verb} needs an idle product: a turn is running, a message is queued or an approval is pending.`, before);
    this.assertEmptyInput(verb, before);
    await this.command(SESSIONS_COMMAND);
    const cards = await this.showProjectSessions(await this.wait('the session picker to list the sessions', (screen) => sessionCards(screen)));
    const target = cards.find((card) => card.title === title);
    if (target === undefined || target.current) {
      const listed = cards.length === 0 ? '(no sessions)' : cards.map((card) => `${card.title}${card.current ? ` ${SESSION_CURRENT}` : ''}`).join('\n');
      const problem =
        target === undefined
          ? `${verb} found no session titled ${JSON.stringify(title)} in the session picker. It lists:\n${listed}`
          : `${verb} found that the session titled ${JSON.stringify(title)} is the session already open; go back to another session.`;
      this.write(KEYS.escape);
      await this.wait('the session picker to close', (screen) => (screen.input === 'editor' ? true : undefined));
      throw this.failure(problem, await this.read());
    }
    return { cards, target };
  }

  async searchSession(query: string, title: string): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('searchSession() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.assertEmptyInput('searchSession()', before);
    await this.command(SESSIONS_COMMAND);
    await this.showProjectSessions(await this.wait('the session picker to list the sessions', (screen) => sessionCards(screen)));
    this.keys(query);
    const cards = await this.wait(`the session picker to search for ${JSON.stringify(query)}`, (screen) =>
      screen.viewport.some((row) => row.trim() === `${SESSION_SEARCH}${query}`) && !SESSION_SEARCH_PENDING.some((pending) => screen.text.includes(pending)) ? sessionCards(screen) : undefined,
    );
    const matching = cards.filter((card) => card.title === title);
    if (matching.length !== 1 || matching[0]!.current) {
      const listed = cards.length === 0 ? '(no matches)' : cards.map((card) => `${card.title}${card.current ? ` ${SESSION_CURRENT}` : ''}`).join('\n');
      const problem =
        matching.length === 0
          ? `found no session titled ${JSON.stringify(title)} among the results`
          : matching.length > 1
            ? `found ${matching.length} sessions titled ${JSON.stringify(title)} among the results`
            : `found that the session titled ${JSON.stringify(title)} is the session already open`;
      this.write(KEYS.escape);
      await this.wait('the session picker to clear the search', (screen) =>
        sessionPickerTitle(screen) !== undefined && !screen.viewport.some((row) => row.trim().startsWith(SESSION_SEARCH)) ? true : undefined,
      );
      await this.closeSessionPicker();
      throw this.failure(`searchSession() searched for ${JSON.stringify(query)} and ${problem}. The results are:\n${listed}`, await this.read());
    }
    await this.resumePickedSession('searchSession()', title, cards, matching[0]!);
  }

  private async resumePickedSession(verb: string, title: string, shown: readonly SessionCard[], target: SessionCard, firstPrompt = firstPromptOf(title)): Promise<void> {
    let cards = shown;
    for (let moves = 0; cards.find((card) => card.selected)?.id !== target.id; moves += 1) {
      const from = cards.findIndex((card) => card.selected);
      const to = cards.findIndex((card) => card.id === target.id);
      if (from < 0 || moves > cards.length) throw this.failure(`${verb} could not move the session picker's selection to ${JSON.stringify(title)}.`, await this.read());
      const left = cards[from]?.id;
      this.write(to > from ? KEYS.down : KEYS.up);
      cards = await this.wait(`the session picker to move its selection toward ${JSON.stringify(title)}`, (screen) => {
        const now = sessionCards(screen);
        return now !== undefined && now.some((card) => card.selected && card.id !== left) ? now : undefined;
      });
    }
    const failed = resumeFailures(await this.read());
    this.write(KEYS.enter);
    const outcome = await this.wait(`the terminal UI to resume session ${target.id} and show ${JSON.stringify(firstPrompt)} in its conversation`, (screen) => {
      if (resumeFailures(screen) > failed) return 'failed' as const;
      if (screen.input !== 'editor' || !resumedSession(screen, target.id)) return undefined;
      if (title === target.id || userMessages(screen, firstPrompt) > 0) return 'resumed' as const;
      return this.fullscreen ? ('scrolled' as const) : undefined;
    });
    if (outcome === 'failed') throw this.failure(`${verb} picked ${JSON.stringify(title)}, but the terminal UI could not resume it.`, await this.read());
    if (outcome === 'scrolled') {
      const resumed = await this.read();
      const whole = await this.readAcrossPages(resumed, showsConversationStart);
      if (userMessages(whole, firstPrompt) === 0) {
        throw this.failure(`${verb} resumed session ${target.id}, but its conversation does not show ${JSON.stringify(firstPrompt)}. It shows:\n${conversationEntries(whole)}`, resumed);
      }
    }
    this.turn = undefined;
    this.queued = [];
    this.recalled = undefined;
  }

  async reload(): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) {
      throw this.failure('reload() needs an idle product: the terminal UI refuses /reload while a turn runs, a message is queued or an approval is pending.', before);
    }
    this.assertEmptyInput('reload()', before);
    if (!blocksOf(before).some((block) => block.mark === USER_MARK)) {
      throw this.failure('reload() reloads the conversation on screen, but it shows no message yet; send one first.', before);
    }
    const reloaded = rowsShowing(before, SESSION_RELOADED, true);
    const failures = commandFailures(before);
    this.queued = [];
    this.turn = undefined;
    await this.type(RELOAD_COMMAND);
    const beforeSubmit = this.renderProgress();
    this.write(KEYS.enter);
    let previous: string | undefined;
    const outcome = await this.wait('the CLI to reload the session and finish redrawing it', (screen) => {
      if (commandFailures(screen) > failures) return 'failed' as const;
      if (this.renderProgress() <= beforeSubmit || rowsShowing(screen, SESSION_RELOADED, true) <= reloaded || !this.turnOver(screen) || composerText(screen) !== '') {
        previous = undefined;
        return undefined;
      }
      const settled = screen.text === previous;
      previous = screen.text;
      return settled ? ('reloaded' as const) : undefined;
    });
    if (outcome === 'failed') throw this.failure('reload() saw the CLI fail to reload the session.', await this.read());
  }

  async init(): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('init() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.assertEmptyInput('init()', before);
    const failures = commandFailures(before);
    this.turn = { since: before };
    this.queued = [];
    this.recalled = undefined;
    await this.command(INIT_COMMAND);
    const outcome = await this.wait(`the CLI to start ${INIT_COMMAND}`, (screen) => {
      if (commandFailures(screen) > failures) return 'failed' as const;
      return !this.turnOver(screen) ? ('started' as const) : undefined;
    });
    if (outcome === 'failed') throw this.failure('init() saw the CLI fail to run /init.', await this.read());
  }

  async useSkill(name: string, args?: string): Promise<void> {
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure('useSkill() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('useSkill()', screen);
    const command = args === undefined ? `${SKILL_COMMAND}${name}` : `${SKILL_COMMAND}${name} ${args}`;
    await this.type(command);
    await this.enter(command, screen);
  }

  mention(path: string, text: string): Promise<void> {
    return this.mentionBy(path.slice(path.lastIndexOf('/') + 1), path, text);
  }

  async mentionBy(typed: string, path: string, text: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('mention() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('mention()', screen);
    if (!this.prompted) {
      throw this.failure(
        'mention() needs a message sent since the CLI started: when the CLI finishes loading skills and plugin commands after start-up it replaces its completion provider and closes an @ menu that is already open, and the menu stays closed until the user types again. Send a message first.',
        screen,
      );
    }
    this.turn = undefined;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const menu = (current: Screen) => mentionChoices(current, this.floatingMenu);
    const names = (choice: MentionChoice): boolean => choice.label === name && choice.path.replaceAll('\\', '/') === path;
    for (const key of `@${typed}`) this.write(key);
    let offered: readonly MentionChoice[];
    try {
      offered = await this.wait(`the @ menu to offer ${JSON.stringify(path)}`, (current) => {
        if (composerText(current) !== `@${typed}`) return undefined;
        const choices = menu(current);
        return choices?.some(names) ? choices : undefined;
      });
    } catch (error) {
      if (!(error instanceof Error && error.cause instanceof WaitTimeoutError) || error.cause.cause !== undefined || this.exitCode() !== undefined) throw error;
      const current = await this.readPainted();
      if (!this.turnOver(current) || composerText(current) !== `@${typed}` || this.exitCode() !== undefined) throw error;
      const choices = menu(current);
      if (choices === undefined) throw this.failure('mention() could not identify the file menu and a unique cursor.', current);
      offered = choices;
      if (!offered.some(names)) {
        throw this.failure(`mention() typed @${typed}, but the @ menu does not offer ${JSON.stringify(path)} once. ${offered.length === 0 ? 'No file menu is visible.' : `It offers: ${JSON.stringify(offered)}.`}`, current);
      }
    }
    const target = offered.findIndex(names);
    if (offered.findLastIndex(names) !== target) {
      throw this.failure(`mention() found ${JSON.stringify(path)} more than once in the @ menu.`, await this.read());
    }
    const selected = offered.findIndex((choice) => choice.selected);
    const step = target > selected ? KEYS.down : KEYS.up;
    for (let moves = Math.abs(target - selected); moves > 0; moves -= 1) this.write(step);
    await this.wait(`${JSON.stringify(name)} to be selected in the @ menu`, (current) => (menu(current)?.find(names)?.selected === true ? true : undefined));
    this.write(KEYS.complete);
    let held: string | undefined;
    const picked = await this.wait(`the input box to hold the mention of ${JSON.stringify(path)}`, (current) => {
      held = composerText(current);
      return held?.startsWith('@') === true && menu(current)?.length === 0 ? held : undefined;
    });
    if (picked !== `@${path}`) {
      throw this.failure(`mention() picked ${JSON.stringify(name)} in the @ menu, but the input box holds ${JSON.stringify(held)} instead of ${JSON.stringify(`@${path}`)}.`, await this.read());
    }
    await this.type(text, `@${path} `);
    await this.enter(`@${path} ${text}`, screen);
    this.steered = [];
  }

  async addDir(path: string): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('addDir() needs an idle product: a turn is running, a message is queued or an approval is pending.', before);
    this.assertEmptyInput('addDir()', before);
    await this.command(`${ADD_DIR_COMMAND} ${path}`);
    await this.wait(`the CLI to ask whether to add ${JSON.stringify(path)}, with "Yes, for this session" selected`, (screen) => (showsAddDirChoice(screen, path) ? true : undefined));
    this.write(KEYS.enter);
    const outcome = await this.wait(`the CLI to report ${JSON.stringify(path)} as added`, (screen) => {
      if (screen.input !== 'editor') return undefined;
      if (this.appeared(before, screen, (shown) => commandNoteCount(shown, COMMAND_ERROR))) return 'refused' as const;
      return this.appeared(before, screen, (shown) => commandNoteCount(shown, ADD_DIR_ADDED)) ? ('added' as const) : undefined;
    });
    const screen = await this.read();
    if (outcome === 'refused') throw this.failure(`addDir() saw the CLI refuse to add ${JSON.stringify(path)}.`, screen);
    const reported = addedDirectory(screen);
    if (reported[0] !== path || reported[1] !== ADD_DIR_SESSION_ONLY) {
      throw this.failure(`addDir() expected the CLI to report ${JSON.stringify(path)} added for this session only, but it reported ${JSON.stringify(reported)}.`, screen);
    }
  }

  async resize(size: WindowSize): Promise<void> {
    const from = TERMINAL_SIZES[this.size];
    const to = TERMINAL_SIZES[size];
    if (size === this.size) throw new Error(`resize() found the terminal already ${size} (${from.columns}×${from.rows}); resize it to the other size.`);
    const screen = await this.read();
    const drawn = drawnWidth(screen);
    if (drawn === undefined) throw this.failure('resize() needs the input box or a panel on screen to tell when the CLI has redrawn.', screen);
    const clears = (): number => (this.fullscreen ? this.screenClears : this.fullRedraws);
    const before = clears();
    this.terminal.resize(to.columns, to.rows);
    this.pty.resize(to.columns, to.rows);
    this.cast?.resize(to.columns, to.rows);
    this.size = size;
    const wanted = drawn - from.columns + to.columns;
    let previous: string | undefined;
    await this.wait(`the CLI to redraw its input box or panel ${wanted} columns wide after the resize and stay put`, (current) => {
      if (clears() <= before || drawnWidth(current) !== wanted) {
        previous = undefined;
        return undefined;
      }
      const settled = current.text === previous;
      previous = current.text;
      return settled ? true : undefined;
    });
  }

  async exit(): Promise<void> {
    await this.idleToLeave('exit()');
    this.write(KEYS.interrupt);
    await this.wait('the terminal UI to ask for Ctrl+C again', (current) => (current.text.includes(INTERRUPT_AGAIN) ? true : undefined));
    this.write(KEYS.interrupt);
    await this.waitForExit('Ctrl+C was pressed twice');
  }

  async runShell(command: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('runShell() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('runShell()', screen);
    this.write(SHELL_MODE_KEY);
    await this.wait('the input box to switch to shell mode', (current) => (shellModeText(current) === '' ? true : undefined));
    await this.type(command, '', shellModeText);
    await this.wait(`the shell mode input box to hold ${JSON.stringify(command)}`, (current) => (shellModeText(current) === command ? true : undefined));
    const before = await this.read();
    this.write(KEYS.enter);
    await this.wait(`the command ${JSON.stringify(command)} to run and finish`, (current) =>
      this.appeared(before, current, (shown) => shellRuns(shown, command).length) && shellRuns(current, command).at(-1)?.running === false && !showsActivity(current) && current.input === 'editor' ? true : undefined,
    );
    this.recalled = undefined;
  }

  async expectShellOutput(command: string, line: string): Promise<void> {
    if (this.fullscreen) {
      await this.inExpandedView(() => this.checkShellOutput(command, line));
      return;
    }
    await this.checkShellOutput(command, line);
  }

  private async checkShellOutput(command: string, line: string): Promise<void> {
    const latest = (screen: Screen): ShellRun | undefined => shellRuns(screen, command).at(-1);
    const settled = await this.settleConversation(`the output of ${JSON.stringify(command)} to show ${JSON.stringify(line)}`, (screen) => (latest(screen)?.output.includes(line) === true ? true : undefined));
    if ('found' in settled) return;
    const run = latest(settled.over);
    const got = run === undefined ? `the conversation shows no shell command ${JSON.stringify(command)}` : `its output shows:\n${run.output.join('\n')}`;
    throw this.failure(`expectShellOutput() found no line ${JSON.stringify(line)} in the output of ${JSON.stringify(command)}: ${got}`, settled.over);
  }

  async expectWindowsConsoleRestored(): Promise<void> {
    if (!this.left) throw new Error('expectWindowsConsoleRestored() needs exit() first.');
    const match = this.exitStatus?.exec(this.output);
    if (!match) throw this.failure('The launcher did not report the CLI exit.', await this.read());
    const line = this.output.slice(match.index).replaceAll(TERMINAL_ESCAPE, '');
    const modes = /modes=(\d+),(\d+)\./.exec(line);
    if (!modes || Number(modes[1]) === 0 || modes[1] !== modes[2]) {
      throw this.failure(`Windows console input mode was not restored: ${line.slice(0, 96)}`, await this.read());
    }
    await this.terminal.flush();
    if (this.terminal.isAlternateScreen()) throw this.failure('The CLI left the alternate screen open.', await this.read());
  }

  async expectTerminalRestored(): Promise<void> {
    if (!this.left) throw new Error('expectTerminalRestored() reads the shell after the CLI has left; call exit() first.');
    if (process.platform === 'win32') return this.expectWindowsConsoleRestored();
    const exitStatus = this.exitStatus;
    if (exitStatus === undefined) throw new Error('expectTerminalRestored() reads stty from the launcher shell, which was not started.');
    let modes: readonly string[] | undefined;
    try {
      modes = await until('the shell to print its terminal modes', () => terminalModes(this.output, exitStatus), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`expectTerminalRestored() found no terminal modes printed by the shell after the CLI exited.\n${await this.describe()}`, { cause });
    }
    if (this.kitty && this.keyboardProblem !== undefined) throw new Error(`${this.keyboardProblem}\n${await this.describe()}`);
    if (this.kitty && (this.keyboardFlags !== 0 || this.keyboardStack.length > 0)) {
      throw new Error(`The CLI left the Kitty keyboard protocol on after it exited: flags ${this.keyboardFlags}, ${this.keyboardStack.length} pushed level(s) not popped.\n${await this.describe()}`);
    }
    const off = RESTORED_MODES.filter((mode) => !modes.includes(mode) || modes.includes(`-${mode}`));
    if (off.length > 0) {
      throw new Error(`The shell got the terminal back with ${off.join(' and ')} off after the CLI exited.\nModes: ${modes.join(' ')}\n${await this.describe()}`);
    }
    await this.terminal.flush();
    if (this.terminal.isAlternateScreen()) {
      throw new Error(`The shell got the terminal back on the alternate screen after the CLI exited, so the user's scrollback is hidden.\n${await this.describe()}`);
    }
  }

  async send(text: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('send() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('send()', screen);
    this.retryNotices = [];
    await this.type(text);
    await this.enter(text, screen);
    this.steered = [];
  }

  async sendPasted(pasted: string, question: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('sendPasted() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('sendPasted()', screen);
    this.write(paste(`${pasted}\n`.replaceAll('\n', '\r')));
    const held = await this.wait('the paste to reach the input box', (current) => composerText(current) || undefined);
    await this.type(question, held);
    await this.enter(`${pasted}\n${question}`.replaceAll('\t', '    '), screen);
    this.steered = [];
  }

  async authorizeMcp(server: string): Promise<void> {
    const verb = 'authorizeMcp()';
    const browser = this.browser;
    if (browser === undefined) throw this.failure(`${verb} needs the stand-in browser, which the driver sets up for scenarios with an OAuth MCP server or a Kimi account.`, await this.read());
    const asked = `Open this URL in your browser to authorize "${server}":`;
    const failed = `OAuth flow for MCP server "${server}" did not complete`;
    const shown = await this.wait(`the terminal UI to ask the user to authorize ${server} in the browser`, (screen) => {
      if (approvalPanel(screen) !== undefined) return 'approval' as const;
      if (screen.viewport.some((row) => row.trim() === asked)) return 'asked' as const;
      const other = screen.viewport.map((row) => /^Open this URL in your browser to authorize "(.+)":$/u.exec(row.trim())?.[1]).find((name) => name !== undefined);
      if (other !== undefined) return { other };
      return this.turnOver(screen) ? ('idle' as const) : undefined;
    });
    if (shown === 'approval') throw this.failure(`${verb} found an approval pending before the terminal UI asked to authorize ${server}; answer it with approve() or reject() first.`, await this.read());
    if (shown === 'idle') throw this.failure(`${verb} found the turn over without the terminal UI asking to authorize ${server}.`, await this.read());
    if (typeof shown === 'object') throw this.failure(`${verb} wanted to authorize ${server}, but the terminal UI asks to authorize ${JSON.stringify(shown.other)}.`, await this.read());
    const title = `Authorize ${server}`;
    let url: string | undefined;
    try {
      url = await until(`the CLI to open the authorization page of ${server} in the browser`, async () => {
        for (const opened of browser.opened()) {
          if (!this.answeredPages.has(opened) && (await authorizationPageTitle(opened)) === title) return opened;
        }
        return undefined;
      }, { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      throw this.failure(`${verb} saw the terminal UI ask to authorize ${server}, but the browser opened no page titled ${JSON.stringify(title)}; it opened ${JSON.stringify(browser.opened())}: ${cause instanceof Error ? cause.message : String(cause)}`, await this.read());
    }
    const connections = (screen: Screen): number => screen.viewport.filter((row) => row.trim().startsWith(`MCP server "${server}" connected`)).length;
    const connectedBefore = connections(await this.read());
    await approveAuthorizationPage(url);
    this.answeredPages.add(url);
    const reconnecting = `Authorized — reconnecting ${server}…`;
    const ended = await this.wait(`the terminal UI to say ${server} is authorized`, (screen) => {
      if (screen.viewport.some((row) => row.includes(failed))) return 'failed' as const;
      return screen.viewport.some((row) => row.trim() === reconnecting) || connections(screen) > connectedBefore ? ('authorized' as const) : undefined;
    });
    if (ended === 'failed') throw this.failure(`${verb} approved the authorization page of ${server}, but the terminal UI says the OAuth flow did not complete.`, await this.read());
  }

  async sendWhileInUse(text: string, holder: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('sendWhileInUse() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    if (composerText(screen) !== text) {
      this.assertEmptyInput('sendWhileInUse()', screen);
      await this.type(text);
    }
    this.write(KEYS.enter);
    const prompt = await this.wait(`the terminal UI to say the session is in use by another ${holder} instead of sending ${JSON.stringify(text)}`, (current) => {
      const asked = inUsePrompt(current);
      if (asked !== undefined) return asked;
      return this.sentMessage(screen, current, text) && answeredMessage(current, text) ? ('answered' as const) : undefined;
    });
    if (prompt === 'answered') {
      this.prompted = true;
      this.turn = { since: screen };
      this.queued = [];
      this.recalled = undefined;
      throw this.failure(`sendWhileInUse() sent ${JSON.stringify(text)} and the product answered it: it did not say the session is in use by another ${holder}.`, await this.read());
    }
    if (prompt.title !== SESSION_IN_USE) {
      throw this.failure(`sendWhileInUse() expected the ${JSON.stringify(SESSION_IN_USE)} prompt, but the terminal UI shows ${JSON.stringify(prompt.title)}.`, await this.read());
    }
    this.inUse = text;
    if (!prompt.said.includes(`another ${holder} `)) {
      throw this.failure(`sendWhileInUse() saw the ${JSON.stringify(SESSION_IN_USE)} prompt, but it does not say the session is in use by another ${holder}: ${JSON.stringify(prompt.said)}.`, await this.read());
    }
  }

  async retrySend(): Promise<void> {
    const text = this.inUse;
    if (text === undefined) throw new Error('retrySend() answers the "Session in use" prompt that sendWhileInUse() left open; call sendWhileInUse() first.');
    const screen = await this.read();
    const prompt = inUsePrompt(screen);
    if (prompt?.title !== SESSION_IN_USE) throw this.failure(`retrySend() found no ${JSON.stringify(SESSION_IN_USE)} prompt to answer.`, screen);
    if (!prompt.onRetry) throw this.failure(`retrySend() expected the pointer on ${JSON.stringify(RETRY_CHOICE)} in the ${JSON.stringify(SESSION_IN_USE)} prompt.`, screen);
    this.inUse = undefined;
    this.prompted = true;
    this.turn = { since: screen };
    this.queued = [];
    this.recalled = undefined;
    this.write(KEYS.enter);
    const outcome = await this.wait(`the message ${JSON.stringify(text)} to go out after Retry`, (current) => {
      if (inUsePrompt(current)?.title === SESSION_STILL_IN_USE) return 'still' as const;
      if (inUsePrompt(current) !== undefined) return undefined;
      return this.sentMessage(screen, current, text) && latestUserMessage(current)?.startsWith(text) === true && latestTurn(current).length > 0 ? ('sent' as const) : undefined;
    });
    if (outcome === 'still') throw this.failure('retrySend() chose Retry, but the session was still in use: the terminal UI asked whether to take it over.', await this.read());
    this.steered = [];
  }

  async retryStillInUse(): Promise<void> {
    const text = this.inUse;
    if (text === undefined) throw new Error('retryStillInUse() answers the "Session in use" prompt that sendWhileInUse() left open; call sendWhileInUse() first.');
    const screen = await this.read();
    const prompt = inUsePrompt(screen);
    if (prompt?.title !== SESSION_IN_USE || !prompt.onRetry) {
      throw this.failure(`retryStillInUse() expected the pointer on ${JSON.stringify(RETRY_CHOICE)} in the ${JSON.stringify(SESSION_IN_USE)} prompt.`, screen);
    }
    this.write(KEYS.enter);
    const outcome = await this.wait('the terminal UI to say the session is still in use and offer to take it over', (current) => {
      const asked = inUsePrompt(current);
      if (asked?.title === SESSION_STILL_IN_USE) return 'still' as const;
      return asked === undefined && this.sentMessage(screen, current, text) && answeredMessage(current, text) ? ('sent' as const) : undefined;
    });
    if (outcome === 'sent') {
      this.inUse = undefined;
      this.sentAfterPrompt(screen);
      throw this.failure(`retryStillInUse() chose Retry and the terminal UI sent ${JSON.stringify(text)}: the session was no longer in use.`, await this.read());
    }
  }

  async takeOver(answer?: TakeOverAnswer): Promise<void> {
    const text = this.inUse;
    const screen = await this.read();
    if (text === undefined || inUsePrompt(screen)?.title !== SESSION_STILL_IN_USE) {
      throw this.failure(`takeOver() answers the ${JSON.stringify(SESSION_STILL_IN_USE)} prompt; call sendWhileInUse() and retryStillInUse() first.`, screen);
    }
    this.inUse = undefined;
    this.write(KEYS.down);
    await this.wait(`the pointer to reach ${JSON.stringify(TAKE_OVER_CHOICE)}`, (current) => (current.viewport.some((row) => row.trim() === TAKE_OVER_CHOICE) ? true : undefined));
    this.write(KEYS.enter);
    const refused = answer !== undefined && 'refusedBecause' in answer ? answer.refusedBecause : undefined;
    const settled = (label: string, asking: (current: Screen) => boolean): Promise<'sent' | 'unsent' | 'tasks'> =>
      this.wait(label, (current) => {
        if (asking(current)) return undefined;
        if (stopTasksPrompt(current) !== undefined) return 'tasks' as const;
        if (current.input !== 'editor') return undefined;
        if (composerText(current) === text) return 'unsent' as const;
        return this.sentMessage(screen, current, text) && latestUserMessage(current)?.startsWith(text) === true && latestTurn(current).length > 0 ? ('sent' as const) : undefined;
      });
    let outcome = await settled('the other client to answer the request to take the session over', (current) => inUsePrompt(current) !== undefined);
    const tasks = answer === undefined || 'refusedBecause' in answer ? undefined : 'stopsTasks' in answer ? answer.stopsTasks : answer.keepsTasks;
    if (outcome === 'tasks') {
      const asked = stopTasksPrompt(await this.read());
      const listed = asked?.tasks ?? [];
      if (tasks === undefined || listed.length !== tasks.length || !tasks.every((task) => listed.some((line) => line.startsWith(`• Bash: ${task} (running `)))) {
        const wrong = this.failure(`takeOver() expected the terminal UI to list ${JSON.stringify(tasks ?? [])} as background tasks to stop, but it lists ${JSON.stringify(listed)}.`, await this.read());
        if (asked?.pointer === CANCEL_CHOICE) this.write(KEYS.enter);
        throw wrong;
      }
      if (asked?.pointer !== CANCEL_CHOICE) throw this.failure(`takeOver() expected the pointer to start on ${JSON.stringify(CANCEL_CHOICE)}, so Enter alone stops no task.`, await this.read());
      if (answer !== undefined && 'stopsTasks' in answer) {
        this.write(KEYS.down);
        await this.wait(`the pointer to reach ${JSON.stringify(STOP_TASKS_CHOICE)}`, (current) => (stopTasksPrompt(current)?.pointer === STOP_TASKS_CHOICE ? true : undefined));
      }
      this.write(KEYS.enter);
      outcome = await settled('the terminal UI to finish the takeover', (current) => stopTasksPrompt(current) !== undefined);
      if (answer !== undefined && 'keepsTasks' in answer) {
        if (outcome !== 'unsent') throw this.failure(`takeOver() cancelled the takeover, but ${JSON.stringify(text)} did not come back to the input box.`, await this.read());
        return;
      }
    } else if (tasks !== undefined) {
      if (outcome === 'sent') this.sentAfterPrompt(screen);
      throw this.failure(`takeOver() expected the terminal UI to ask before it stops ${JSON.stringify(tasks)}, but it did not: ${outcome}.`, await this.read());
    }
    if (outcome === 'sent') this.sentAfterPrompt(screen);
    if (refused !== undefined) {
      if (outcome !== 'unsent') throw this.failure(`takeOver() expected the other client to refuse because ${JSON.stringify(refused)}, but ${JSON.stringify(text)} went out.`, await this.read());
      await this.wait(`the terminal UI to say the other client refused because ${JSON.stringify(refused)}`, (current) => (this.appeared(screen, current, (shown) => statusLines(shown, `${TAKEOVER_REFUSED} ${refused}`)) ? true : undefined));
      return;
    }
    if (outcome !== 'sent') throw this.failure(`takeOver() did not get the session, so ${JSON.stringify(text)} was not sent.`, await this.read());
    this.steered = [];
  }

  private sentAfterPrompt(since: Screen): void {
    this.prompted = true;
    this.turn = { since };
    this.queued = [];
    this.recalled = undefined;
  }

  async pasteWindowsImage(text: string, width: number, height: number): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) throw this.failure('pasteWindowsImage() needs an idle product.', screen);
    this.assertEmptyInput('pasteWindowsImage()', screen);
    this.write(paste(`${text} `));
    await this.wait('the question before Alt+V', current => composerText(current) === text ? true : undefined);
    this.write(KEYS.pasteWindowsImage);
    const held = await this.wait('a pasted Windows image in the input', current => {
      const now = composerText(current) ?? '';
      return now.startsWith(`${text} `) && IMAGE_PLACEHOLDER.test(now.slice(text.length + 1)) ? now : undefined;
    });
    if (!held.endsWith(`(${width}×${height})]`)) throw this.failure(`The pasted image did not match ${width}×${height}: ${held}`, await this.read());
    await this.enter(held, screen);
    this.steered = [];
  }

  async pasteImage(path: string, text: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('pasteImage() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('pasteImage()', screen);
    await this.enter(await this.pasteBesideText('pasteImage()', path, text, screen), screen);
    this.steered = [];
  }

  private async pasteBesideText(verb: string, path: string, text: string, screen: Screen): Promise<string> {
    const clipboard = this.clipboard;
    if (clipboard === undefined && process.platform !== 'win32') throw this.failure(`${verb} has no stand-in clipboard on ${process.platform}.`, screen);
    const file = join(this.workspace, ...path.split('/'));
    if (!existsSync(file)) throw this.failure(`${verb} found no ${JSON.stringify(path)} to copy: the workspace has no such file.`, screen);
    if (clipboard !== undefined) await writeFile(clipboard, process.platform === 'darwin' ? file : pathToFileURL(file).href);
    try {
      this.write(paste(`${text} `));
      await this.wait(`the input box to hold ${JSON.stringify(text)}`, (current) => (composerText(current) === text ? true : undefined));
      this.write(clipboard === undefined ? KEYS.pasteWindowsImage : KEYS.pasteImage);
      return await this.wait('the input box to show the pasted image', (current) => {
        const now = composerText(current) ?? '';
        return now.startsWith(`${text} `) && IMAGE_PLACEHOLDER.test(now.slice(text.length + 1)) ? now : undefined;
      });
    } finally {
      if (clipboard !== undefined) await writeFile(clipboard, '');
    }
  }

  async submit(text: string): Promise<void> {
    const screen = await this.readPainted();
    if (!this.turnOver(screen)) {
      throw this.failure('submit() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    const held = this.withPastedText(composerText(screen));
    const whole = composerBox(screen)?.scrolled === true ? `\n${text}\n`.includes(`\n${held}\n`) : held === text;
    if (!whole) throw this.failure(`submit() expected the input box to hold ${JSON.stringify(text)}, but it holds ${JSON.stringify(held)}.`, screen);
    await this.enter(text, screen);
    this.steered = [];
  }

  async expectComposer(text: string): Promise<void> {
    let held: string | undefined;
    const settled = await this.settle(`the input box to hold ${JSON.stringify(text)}`, (current) => {
      held = composerText(current);
      return held === text ? true : undefined;
    });
    if ('over' in settled) throw this.failure(`expectComposer() expected the input box to hold ${JSON.stringify(text)}, but it holds ${JSON.stringify(held)}.`, settled.over);
  }

  async typeInComposer(text: string): Promise<void> {
    for (const [index, line] of text.split('\n').entries()) {
      if (index > 0) await this.changeComposer('typeInComposer() pressed the key for a new line', KEYS.newLine, (now) => now.caret.before === '');
      const { caret, left, right } = await this.activeComposer('typeInComposer()');
      if (cellsOf(caret.before + line + caret.after) >= right - left) {
        throw this.failure(`typeInComposer() types text that fits the row the cursor is on, but ${JSON.stringify(line)} is too long for it.`, await this.read());
      }
      await this.changeComposer(`typeInComposer() typed ${JSON.stringify(line)}`, line, (now) => now.caret.before !== caret.before && now.caret.before.endsWith(line));
    }
    this.typedAt = Date.now();
  }

  async pressInComposer(key: ComposerKey, times = 1): Promise<void> {
    for (let press = 1; press <= times; press += 1) {
      const was = await this.activeComposer('pressInComposer()');
      await this.changeComposer(`pressInComposer() pressed ${key} (${press} of ${times})`, KEYS[key], (now) =>
        JSON.stringify([now.rows, now.caret]) !== JSON.stringify([was.rows, was.caret]),
      );
    }
  }

  async pasteBlock(text: string): Promise<void> {
    const { caret } = await this.activeComposer('pasteBlock()');
    const pasted = `pasteBlock() pasted ${text.split('\n').length} line(s)`;
    const now = await this.changeComposer(pasted, paste(text), (current) => current.caret.before !== caret.before);
    const placeholder = [...now.caret.before.matchAll(PASTE_PLACEHOLDER)].at(-1)?.[0];
    if (placeholder === undefined || !now.caret.before.endsWith(placeholder)) {
      throw this.failure(`${pasted}, but the input box did not fold them into a placeholder.`, await this.read());
    }
    this.pastedBlocks.set(placeholder, text);
  }

  async selectInComposer(text: string): Promise<void> {
    const { rows, top, left } = await this.activeComposer('selectInComposer()');
    const holding = rows.flatMap((row, index) => (row.includes(text) ? [{ row, y: top + index }] : []));
    const [only] = holding;
    if (only === undefined || holding.length > 1 || only.row.indexOf(text) !== only.row.lastIndexOf(text)) {
      throw this.failure(`selectInComposer() needs ${JSON.stringify(text)} exactly once on the rows the input box shows.`, await this.read());
    }
    const from = left + cellsOf(only.row.slice(0, only.row.indexOf(text)));
    const to = from + cellsOf(text) - 1;
    const expectHighlight = (when: string): Promise<void> =>
      observe(`the input box to highlight ${JSON.stringify(text)}`, {
        read: () => this.highlighted(only.y, from, to),
        matches: (shown) => shown === text,
        difference: async (shown) =>
          this.failure(`selectInComposer() dragged the mouse over ${JSON.stringify(text)}, but ${when} the input box highlights ${JSON.stringify(shown)}.`, await this.read()).message,
      });
    this.selected = { y: only.y, from, to };
    this.write(mouse(MOUSE_PRESS, from, only.y));
    this.write(mouse(MOUSE_DRAG, Math.floor((from + to) / 2), only.y));
    this.write(mouse(MOUSE_DRAG, to, only.y));
    await expectHighlight('with the button held');
    this.write(mouse(MOUSE_PRESS, to, only.y, 'released'));
    await expectHighlight('after the button is released');
  }

  async expectCaret({ before, after, outOfView }: CaretExpectation): Promise<void> {
    const wanted = `the terminal cursor in the input box between ${JSON.stringify(before)} and ${JSON.stringify(after)}`;
    const now = await this.reachComposer(wanted, `expectCaret() expected ${wanted}`, ({ caret }) => caret.before === before && caret.after === after);
    if (outOfView !== undefined && now.rows.some((row) => row.includes(outOfView))) {
      throw this.failure(`expectCaret() expected ${JSON.stringify(outOfView)} to be scrolled out of the input box, but the box still shows it.`, await this.read());
    }
  }

  private activeComposer(verb: string): Promise<ActiveComposer> {
    return this.reachComposer(`the terminal cursor to stand in the input box`, `${verb} needs the terminal cursor in the input box`, () => true);
  }

  private changeComposer(action: string, input: string, reached: (now: ActiveComposer) => boolean): Promise<ActiveComposer> {
    this.write(input);
    return this.reachComposer(`the input box to answer: ${action}`, action, reached);
  }

  private async reachComposer(label: string, expected: string, reached: (now: ActiveComposer) => boolean): Promise<ActiveComposer> {
    let last: Composer | undefined;
    try {
      return await until(
        label,
        async () => {
          last = await this.composerNow();
          return cursorInBox(last) && reached(last) ? last : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      const found =
        last === undefined
          ? 'the screen shows no input box'
          : last.caret === undefined
            ? this.cursorOutsideBox(last)
            : `the cursor stands between ${JSON.stringify(last.caret.before)} and ${JSON.stringify(last.caret.after)}`;
      throw new Error(this.failure(`${expected}, but ${found}.`, await this.read()).message, { cause });
    }
  }

  private async composerNow(): Promise<Composer | undefined> {
    const screen = await this.read();
    const box = composerBox(screen);
    if (box === undefined) return undefined;
    const at = this.caretCell(box);
    if (at === undefined) return { ...box, caret: undefined };
    const { x, y } = at;
    const row = y - box.top;
    if (row < 0 || row >= box.rows.length || x < box.left || x > box.right) return { ...box, caret: undefined };
    const line = screen.viewport[y] ?? '';
    return { ...box, caret: { row, before: sliceColumns(line, box.left, x), after: sliceColumns(line, x, box.right).trimEnd() } };
  }

  private caretCell(box: ComposerBox): { readonly x: number; readonly y: number } | undefined {
    const drawn = this.drawnCursor(box);
    if (READS_THE_DRAWN_CURSOR) return drawn;
    const cursor = this.terminal.getCursorPosition();
    return this.drawnElsewhere(box) ? undefined : cursor;
  }

  private drawnElsewhere(box: ComposerBox): boolean {
    const drawn = this.drawnCursor(box);
    const { x, y } = this.terminal.getCursorPosition();
    const inside = y >= box.top && y < box.top + box.rows.length && x >= box.left && x <= box.right;
    return inside && drawn?.cells === 1 && (drawn.x !== x || drawn.y !== y);
  }

  private drawnCursor(box: ComposerBox): { readonly x: number; readonly y: number; readonly cells: number } | undefined {
    const drawn: { x: number; y: number }[] = [];
    for (let y = box.top; y < box.top + box.rows.length; y += 1) {
      for (let x = box.left; x <= box.right; x += 1) {
        if (this.terminal.getCell(x, y).inverse) drawn.push({ x, y });
      }
    }
    const [first] = drawn;
    return first !== undefined && drawn.every((cell, index) => cell.y === first.y && cell.x === first.x + index) ? { ...first, cells: drawn.length } : undefined;
  }

  private cursorOutsideBox(box: ComposerBox): string {
    if (READS_THE_DRAWN_CURSOR) return 'the rows the input box shows do not draw one cursor';
    const { x, y } = this.terminal.getCursorPosition();
    if (this.drawnElsewhere(box)) return `the terminal cursor stands at column ${x + 1} of row ${y + 1}, but the input box draws its cursor in another cell`;
    return `the cursor is outside the rows the input box shows, at column ${x + 1} of row ${y + 1}`;
  }

  private async highlighted(y: number, from: number, to: number): Promise<string | undefined> {
    const composer = await this.composerNow();
    if (composer === undefined) return undefined;
    const cursor = READS_THE_DRAWN_CURSOR ? undefined : this.terminal.getCursorPosition().x;
    const background = (x: number): string => {
      const { inverse, bgMode, bg } = this.terminal.getCell(x, y);
      return `${inverse} ${bgMode} ${bg}`;
    };
    const plain = background(composer.left - 1);
    let shown = '';
    for (let x = composer.left; x < composer.right; x += 1) {
      const caretBesideSelection = x === cursor && (x < from || x > to);
      if (background(x) !== plain && !caretBesideSelection) shown += this.terminal.getCell(x, y).chars;
    }
    return shown;
  }

  private withPastedText(held: string | undefined): string | undefined {
    return held?.replaceAll(PASTE_PLACEHOLDER, (placeholder) => this.pastedBlocks.get(placeholder) ?? placeholder);
  }

  async recallPrevious(): Promise<void> {
    const screen = await this.read();
    const before = composerText(screen);
    if (before === undefined) throw this.failure('recallPrevious() needs the input box on screen.', screen);
    if (before !== '' && before !== this.recalled) {
      throw this.failure(
        `recallPrevious() needs an empty input box, or one holding the prompt it recalled last; it holds ${JSON.stringify(before)}, and the up key there moves the cursor instead of walking the history.`,
        screen,
      );
    }
    this.write(KEYS.up);
    let readable = false;
    try {
      this.recalled = await until(
        'an earlier prompt to appear in the input box',
        async () => {
          readable = false;
          const now = composerText(await this.read());
          readable = now === before;
          return now !== undefined && now !== '' && now !== before ? now : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || cause.cause !== undefined) throw cause;
      const screen = await this.read();
      if (!readable || this.exitCode() !== undefined || composerText(screen) !== before) throw cause;
      throw new ObservedMismatch(this.failure('recallPrevious() found no earlier prompt: the input box did not change.', screen).message, { cause });
    }
  }

  async recallNext(): Promise<void> {
    const screen = await this.idleScreen('recallNext()');
    const before = composerText(screen);
    if (!before || before !== this.recalled) {
      throw this.failure('recallNext() needs a prompt recalled from the input history.', screen);
    }
    this.write(KEYS.down);
    this.recalled = await this.wait('a newer history entry to replace the recalled prompt', (now) => {
      const text = composerText(now);
      return text !== undefined && text !== before ? text : undefined;
    });
  }

  async undo(prompt?: string): Promise<void> {
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure('undo() needs an idle product: the terminal UI refuses /undo while a turn runs, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('undo()', screen);
    const latest = this.fullscreen ? latestUserMessage(screen) : blocksOf(screen).findLast((block) => block.mark === USER_MARK)?.text;
    if (latest === undefined) throw this.failure('undo() found no user message to withdraw.', screen);
    const target = prompt ?? latest;
    const shown = userMessages(screen, target);
    if (prompt === undefined && this.kitty) {
      this.write(KEYS.escape);
      this.write(KEYS.escape);
    } else {
      await this.command('/undo');
    }
    await this.wait('the terminal UI to list the prompts it can undo', (current) => (current.text.includes(UNDO_PICKER) ? true : undefined));
    if (prompt !== undefined) await this.pickPromptToUndo(prompt);
    this.write(KEYS.enter);
    const outcome = await this.wait(`the user message ${JSON.stringify(target.split('\n')[0])} to leave the transcript and come back to the input box`, (current) => {
      if (current.text.includes(UNDO_FAILED)) return 'failed' as const;
      const restored = composerText(current) ?? '';
      if (current.text.includes(UNDO_PICKER) || restored === '') return undefined;
      const undone = this.fullscreen
        ? mayRead(target, restored) && scrolledTranscript(current).join('\n') !== scrolledTranscript(screen).join('\n')
        : userMessages(current, target) < shown;
      return undone ? ('undone' as const) : undefined;
    });
    if (outcome === 'failed') throw this.failure(`undo() picked ${JSON.stringify(target)}, but the terminal UI could not undo it.`, await this.read());
    this.recalled = undefined;
  }

  private async pickPromptToUndo(prompt: string): Promise<void> {
    const choices = (screen: Screen): readonly string[] => pickerRegion(screen, (line) => line.startsWith(UNDO_PICKER_TITLE)) ?? [];
    const pointer = (screen: Screen): string | undefined => choices(screen).find((line) => line.startsWith(PICKER_CURSOR));
    let current = await this.read();
    if (!choices(current).some((line) => line.replace(PICKER_CURSOR, '') === prompt)) {
      this.write(KEYS.escape);
      await this.wait('the list of prompts to close', (screen) => (screen.input === 'editor' && !screen.text.includes(UNDO_PICKER) ? true : undefined));
      throw this.failure(`undo() found no message ${JSON.stringify(prompt)} among the latest prompts the terminal UI can undo:\n${choices(current).join('\n')}`, current);
    }
    while (pointer(current) !== `${PICKER_CURSOR}${prompt}`) {
      const from = pointer(current);
      this.write(KEYS.up);
      current = await this.wait('the list of prompts to move its cursor', (screen) => (pointer(screen) !== undefined && pointer(screen) !== from ? screen : undefined));
    }
  }

  private async type(text: string, after = '', held = composerText): Promise<void> {
    let typed = after;
    for (const key of text) {
      this.write(key);
      typed += key;
      const wanted = squash(typed);
      let shown: string | undefined;
      let echoed = false;
      try {
        await until(`the input box to show ${JSON.stringify(typed)}`, async () => {
          const previouslyEchoed = echoed;
          shown = held({ viewport: await this.readViewport() });
          echoed = shown !== undefined && squash(shown).startsWith(wanted);
          return previouslyEchoed && echoed;
        }, { timeoutMs: TIMEOUTS.server, intervalMs: KEY_INTERVAL_MS });
      } catch (cause) {
        throw new Error(this.failure(`The user typed ${JSON.stringify(typed)}, but the input box holds ${JSON.stringify(shown)}.`, await this.read()).message, { cause });
      }
    }
  }

  private async command(text: string): Promise<void> {
    await this.type(text);
    this.write(KEYS.enter);
  }

  private async enter(text: string, screen: Screen): Promise<void> {
    this.prompted = true;
    this.turn = { since: screen };
    this.queued = [];
    this.recalled = undefined;
    await until('typed text to stop counting as an unbracketed paste', () => Date.now() - this.typedAt > TYPED_TEXT_SETTLES_MS);
    this.write(KEYS.enter);
    await this.wait(`the user message ${JSON.stringify(text)} to appear in the transcript`, (current) =>
      this.sentMessage(screen, current, text) || promptBlockedSince(screen.transcript, current.transcript) ? true : undefined,
    );
  }

  private assertEmptyInput(verb: string, screen: Screen): void {
    const held = composerText(screen);
    if (held !== undefined && held !== '') {
      throw this.failure(`${verb} needs an empty input box, but it holds ${JSON.stringify(held)}; send it with submit() first.`, screen);
    }
  }

  async editQueued(text: string, addition: string): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('editQueued()', screen);
    this.assertEmptyInput('editQueued()', screen);
    const waiting = queuedMessages(screen);
    if (waiting.at(-1) !== text) {
      throw this.failure(`editQueued() needs ${JSON.stringify(text)} to be the last message in the queue, because the up key takes back the last one; the queue holds ${JSON.stringify(waiting)}.`, screen);
    }
    this.write(KEYS.up);
    await this.wait(`the up key to move ${JSON.stringify(text)} from the queue back into the input box`, (current) =>
      composerText(current) === text && queuedMessages(current).length === waiting.length - 1 ? true : undefined,
    );
    this.queued.pop();
    await this.type(addition, text);
    this.write(KEYS.enter);
    const edited = `${text}${addition}`;
    await this.wait(`the edited message ${JSON.stringify(edited)} to wait in the queue`, (current) =>
      queuedMessages(current).at(-1) === edited && queuedMessages(current).length === waiting.length && composerText(current) === '' ? true : undefined,
    );
    this.queued.push({ text: edited, since: screen });
  }

  async discardDraft(draft: string): Promise<void> {
    const screen = await this.read();
    this.assertEmptyInput('discardDraft()', screen);
    const running = !this.turnOver(screen);
    await this.type(draft);
    this.write(KEYS.interrupt);
    const after = await this.wait('Ctrl+C to empty the input box', (current) => (composerText(current) === '' ? current : undefined));
    if (running && (!showsActivity(after) || this.appeared(screen, after, (shown) => statusLines(shown, TURN_STOPPED)))) {
      throw this.failure('discardDraft() pressed Ctrl+C once with a draft in the input box, and the running turn stopped too.', after);
    }
  }

  async interrupt(): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('interrupt()', screen);
    this.assertEmptyInput('interrupt()', screen);
    this.write(KEYS.interrupt);
    await this.waitForStop('interrupt()', screen);
  }

  async openSessionList(): Promise<void> {
    const before = await this.readPainted();
    if (!this.turnOver(before)) throw this.failure('openSessionList() needs an idle product: the CLI refuses /sessions while a turn runs.', before);
    this.assertEmptyInput('openSessionList()', before);
    await this.command(SESSIONS_COMMAND);
    await this.wait('/sessions to list the sessions', (screen) => sessionCards(screen));
    this.behindSessionList = rowsAboveEditor(before);
  }

  async leaveSessionList(): Promise<void> {
    const shown = this.behindSessionList;
    if (shown === undefined) throw this.failure('leaveSessionList() needs the session list open; open it with openSessionList() first.', await this.read());
    this.behindSessionList = undefined;
    this.write(KEYS.escape);
    await this.wait('Esc to close the session list and give the input box back', (screen) => (screen.input === 'editor' && sessionCards(screen) === undefined ? true : undefined));
    let now: readonly string[] = [];
    try {
      await this.wait('the conversation to look as it did before the session list opened', (screen) => {
        now = rowsAboveEditor(screen);
        return now.length > 0 && sameRows(now, this.fullscreen ? shown : shown.slice(-now.length)) ? true : undefined;
      });
    } catch (cause) {
      const missing = shown.filter((row) => !now.includes(row));
      throw new Error(this.failure(`leaveSessionList() closed the session list with Esc, but the conversation no longer looks as before; these rows are gone: ${JSON.stringify(missing)}.`, await this.read()).message, { cause });
    }
  }

  async expectWindowTitle(title: string): Promise<void> {
    try {
      await until(`the terminal window to be titled ${JSON.stringify(title)}`, () => this.windowTitle?.includes(title) === true, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(this.failure(`expectWindowTitle() wanted ${JSON.stringify(title)} in the title of the terminal window, but it reads ${JSON.stringify(this.windowTitle)}.`, await this.read()).message, { cause });
    }
  }

  async lookAway(): Promise<void> {
    await this.changeFocus('lookAway()', KEYS.focusOut);
  }

  async lookBack(): Promise<void> {
    await this.changeFocus('lookBack()', KEYS.focusIn);
  }

  private async changeFocus(verb: string, report: string): Promise<void> {
    await this.requireRunning(`${verb} reached the terminal`);
    const screen = await this.read();
    if (!this.reportsFocus) throw this.failure(`${verb} cannot tell the CLI: it never asked the terminal to report focus, so it cannot know whether the user is looking.`, screen);
    this.write(report);
    const looking = report === KEYS.focusIn;
    if (screen.input === 'editor') {
      await this.wait(`the cursor in the input box to ${looking ? 'fill in' : 'go hollow'}`, () => (this.showsFilledCursor() === looking ? true : undefined));
    }
    this.bellsSeen = this.bells;
  }

  async approveByClick(): Promise<void> {
    const screen = await this.pendingApproval('approveByClick()');
    const rows = this.terminal.getViewport();
    const y = rows.findLastIndex((row) => APPROVAL_CHOICE.exec(row.trim())?.[2] === APPROVE_ONCE_CHOICE);
    const line = rows[y];
    if (line === undefined) throw this.failure(`approveByClick() found no ${JSON.stringify(APPROVE_ONCE_CHOICE)} to click.`, screen);
    const x = line.indexOf(APPROVE_ONCE_CHOICE) + 1;
    const approved = async (): Promise<boolean> => {
      const current = await this.read();
      if (this.appeared(screen, current, (shown) => statusLines(shown, APPROVED))) return true;
      if (this.terminal.getViewport()[y] === line && showsApproval(current)) {
        this.mouse('approveByClick()', current, 0, x, y, 'press');
        this.mouse('approveByClick()', current, 0, x, y, 'release');
      }
      return false;
    };
    try {
      await until('a click to approve the request', approved, { timeoutMs: TIMEOUTS.wait, intervalMs: CLICK_AGAIN_MS });
    } catch (cause) {
      throw new Error(this.failure(`approveByClick() clicked ${JSON.stringify(APPROVE_ONCE_CHOICE)}, but the approval is not recorded as approved.`, await this.read()).message, { cause });
    }
  }

  async scrollBack(text: string): Promise<void> {
    await this.wheel('scrollBack()', text, WHEEL_UP);
  }

  async scrollDown(text: string): Promise<void> {
    await this.wheel('scrollDown()', text, WHEEL_DOWN);
  }

  private async wheel(verb: string, text: string, button: number): Promise<void> {
    let screen = await this.read();
    const shows = (current: Screen): boolean => current.viewport.some((row) => row.includes(text));
    if (shows(screen)) throw this.failure(`${verb} needs ${JSON.stringify(text)} off the screen, but it is already there.`, screen);
    while (!shows(screen)) {
      const before = screen.viewport.join('\n');
      this.mouse(verb, screen, button, 10, 5, 'press');
      try {
        screen = await this.wait('the conversation to move with the wheel', (current) => (current.viewport.join('\n') !== before ? current : undefined));
      } catch (cause) {
        throw new Error(this.failure(`${verb} turned the wheel, but the conversation stopped moving before ${JSON.stringify(text)} came into view.`, await this.read()).message, { cause });
      }
    }
  }

  private mouse(verb: string, screen: Screen, button: number, x: number, y: number, kind: 'press' | 'release'): void {
    if (!this.reportsMouse) throw this.failure(`${verb} cannot reach the CLI: it never asked the terminal to report the mouse, so the terminal keeps clicks and the wheel to itself.`, screen);
    this.write(`\x1b[<${button};${x + 1};${y + 1}${kind === 'press' ? 'M' : 'm'}`);
  }

  private keys(text: string): void {
    for (const key of text) this.write(key);
  }

  private showsFilledCursor(): boolean {
    const { columns, rows } = TERMINAL_SIZES[this.size];
    const top = this.terminal.getViewport().findLastIndex((row) => EDITOR_TOP.test(row.trim()));
    for (let y = Math.max(top, 0); y < rows; y += 1) {
      for (let x = 0; x < columns; x += 1) if (this.terminal.getCell(x, y).inverse) return true;
    }
    return false;
  }

  async expectNotifications(count: number): Promise<void> {
    try {
      await until(`the terminal to ring ${count} times`, () => this.bells - this.bellsSeen >= count, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(this.failure(`expectNotifications() expected ${count} since the user last changed windows, but the terminal rang ${this.bells - this.bellsSeen} times.`, await this.read()).message, { cause });
    }
    const screen = await this.read();
    const rung = this.bells - this.bellsSeen;
    if (rung !== count) throw this.failure(`expectNotifications() expected ${count} since the user last changed windows, but the terminal rang ${rung} times.`, screen);
  }

  async queue(text: string, evidence?: DriverEvidence): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('queue()', screen);
    this.assertEmptyInput('queue()', screen);
    if (queuedMessages(screen).includes(text)) {
      throw this.failure(`queue() found ${JSON.stringify(text)} already in the queue; queue each message once.`, screen);
    }
    await this.type(text);
    this.write(showsTaskWait(await this.read()) ? KEYS.queue : KEYS.enter);
    if (evidence) evidence.input = 'queue-key';
    const settled = await this.settle(`the message ${JSON.stringify(text)} to wait in the queue`, (current) => {
      if (queuedMessages(current).includes(text)) return 'queued' as const;
      return queuedCutShort(current, text) ? ('cut' as const) : undefined;
    });
    if ('over' in settled) {
      throw this.failure(`queue() did not see ${JSON.stringify(text)} in the queue before the turn ended.`, settled.over);
    }
    this.queued.push({ text, since: screen });
    if (settled.found === 'cut') {
      throw this.failure(`queue() put ${JSON.stringify(text)} in the queue, but the queue cuts it short to fit one line; queue a shorter message.`, await this.read());
    }
    if (evidence) evidence.observed = 'queued';
  }

  async queueSkill(name: string, args?: string, _entry?: 'picked' | 'typed', file?: string): Promise<void> {
    if (file !== undefined) throw new Error(`queueSkill() cannot add ${JSON.stringify(file)} in the terminal UI, which has no Add menu; leave the file out here.`);
    this.assertTurnRunning('queueSkill()', await this.read());
    await this.queue(args === undefined ? `${SKILL_COMMAND}${name}` : `${SKILL_COMMAND}${name} ${args}`);
  }

  async steer(text: string): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('steer()', screen);
    this.assertEmptyInput('steer()', screen);
    if (queuedMessages(screen).length > 0) {
      throw this.failure(
        'steer() needs an empty queue: with messages queued, Ctrl+S on the terminal UI steers the whole queue into the turn along with this message, while Desktop and Web steer only this one. Let the queue run first.',
        screen,
      );
    }
    await this.type(text);
    await this.steerTyped('steer()', text, screen);
  }

  async steerImage(path: string, text: string): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('steerImage()', screen);
    this.assertEmptyInput('steerImage()', screen);
    if (queuedMessages(screen).length > 0) throw this.failure('steerImage() needs an empty queue: Ctrl+S steers the queued messages along with this one.', screen);
    await this.steerTyped('steerImage()', await this.pasteBesideText('steerImage()', path, text, screen), screen);
  }

  async queueImage(path: string, text: string): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('queueImage()', screen);
    this.assertEmptyInput('queueImage()', screen);
    const held = await this.pasteBesideText('queueImage()', path, text, screen);
    this.write(KEYS.enter);
    const settled = await this.settle(`the message ${JSON.stringify(held)} to wait in the queue`, (current) => (queuedMessages(current).includes(held) ? true : undefined));
    if ('over' in settled) throw this.failure(`queueImage() did not see ${JSON.stringify(held)} in the queue before the turn ended.`, settled.over);
    this.queued.push({ text: held, since: screen });
  }

  private async steerTyped(verb: string, text: string, screen: Screen): Promise<void> {
    this.write(KEYS.steer);
    this.steered.push(text);
    const settled = await this.settle(`the message ${JSON.stringify(text)} to reach the running turn`, (current) =>
      this.sentMessage(screen, current, text) && !queuedMessages(current).includes(text) ? true : undefined,
    );
    if ('over' in settled) {
      throw this.failure(`${verb} did not see ${JSON.stringify(text)} reach the turn before it ended.`, settled.over);
    }
  }

  async background(): Promise<void> {
    const screen = await this.read();
    if (showsQuestion(screen)) throw this.failure(`background() cannot move a command: ${QUESTION_PENDING}.`, screen);
    if (showsApproval(screen)) throw this.failure('background() cannot move a command while an approval is pending; answer it with approve() or reject() first.', screen);
    if (this.turnOver(screen)) throw this.failure('background() needs a running command, but the product is idle.', screen);
    const moved = screen.viewport.filter((line) => line.includes(MOVED_TO_BACKGROUND)).length;
    this.write(KEYS.background);
    const settled = await this.settle('the command to move to the background', (current) => {
      if (current.viewport.filter((line) => line.includes(MOVED_TO_BACKGROUND)).length > moved) return 'moved' as const;
      return current.viewport.some((line) => NOT_MOVED.some((hint) => line.includes(hint))) ? ('refused' as const) : undefined;
    });
    if ('over' in settled) throw this.failure('background() did not see the command move to the background before the turn ended.', settled.over);
    if (settled.found === 'refused') throw this.failure('background() found no running command to move to the background.', await this.read());
  }

  async expectTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void> {
    if (this.fullscreen) {
      await this.inExpandedView(() => this.checkTodos(todos, control));
      return;
    }
    await this.checkTodos(todos, control);
  }

  private async checkTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void> {
    const wanted = JSON.stringify(todos.map(({ title, status }) => `${TUI_TODO_MARK[status]} ${title}`));
    const settled = await this.settleConversation(describeTodos(todos), (screen) => (JSON.stringify(todosShown(screen)) === wanted ? true : undefined));
    if ('found' in settled) return;
    const shown = todosShown(settled.over);
    const got = shown === null ? 'the latest to-do card shows no items' : shown.length === 0 ? 'the conversation shows no to-do list' : `the latest to-do card shows:\n${shown.join('\n')}`;
    const expected = control?.against.map(({ title, status }) => `${TUI_TODO_MARK[status]} ${title}`);
    throw mismatch(this.failure(`expectTodos() wanted ${describeTodos(todos)}, but ${got}`, settled.over).message, !!expected && !!shown && sameRows(shown, expected));
  }

  async expectTask({ description, status, output }: TaskExpectation, control?: Control<readonly string[]>): Promise<void> {
    const screen = await this.read();
    if (showsQuestion(screen)) throw this.failure(`expectTask() cannot open the task browser: ${QUESTION_PENDING}.`, screen);
    if (showsApproval(screen)) throw this.failure('expectTask() cannot open the task browser while an approval is pending; answer it with approve() or reject() first.', screen);
    await this.command(TASKS_COMMAND);
    let browser = await this.selectTask(description, await this.wait('the task browser to open', (current) => taskBrowser(current)));
    const shown = await this.wait('the task preview to load', (current) => {
      const loaded = taskBrowser(current);
      return loaded !== undefined && !loaded.output.includes(TASK_LOADING) ? current : undefined;
    });
    browser = taskBrowser(shown) ?? browser;
    this.write(KEYS.escape);
    await this.wait('the task browser to close', (current) => (current.input === 'editor' && taskBrowser(current) === undefined ? true : undefined));
    if (browser.description !== description) {
      throw this.failure(`expectTask() found no task described as ${JSON.stringify(description)} among the ${browser.total} task(s) the task browser lists.`, shown);
    }
    if (browser.status !== TUI_TASK_STATUS[status]) {
      throw this.failure(`expectTask() found ${JSON.stringify(description)} ${browser.status ?? 'without a status'}, not ${TUI_TASK_STATUS[status]}.`, shown);
    }
    if (output !== undefined && !browser.output.includes(output)) {
      const error = this.failure(`expectTask() found ${JSON.stringify(description)}, but its output has no line ${JSON.stringify(output)}; it shows:\n${browser.output.join('\n')}`, shown);
      throw mismatch(error.message, !!control && sameRows(browser.output, control.against));
    }
  }

  async stopTask(description: string): Promise<void> {
    const screen = await this.read();
    if (showsQuestion(screen)) throw this.failure(`stopTask() cannot open the task browser: ${QUESTION_PENDING}.`, screen);
    if (showsApproval(screen)) throw this.failure('stopTask() cannot open the task browser while an approval is pending; answer it with approve() or reject() first.', screen);
    await this.command(TASKS_COMMAND);
    const browser = await this.selectTask(description, await this.wait('the task browser to open', (current) => taskBrowser(current)));
    if (browser.description !== description || browser.status !== TUI_TASK_STATUS.running) {
      const shown = await this.read();
      this.write(KEYS.escape);
      await this.wait('the task browser to close', (current) => (current.input === 'editor' && taskBrowser(current) === undefined ? true : undefined));
      const reason = browser.description === description ? `it is ${browser.status ?? 'without a status'}` : 'the task browser does not list it';
      throw this.failure(`stopTask() needs a running task described as ${JSON.stringify(description)}, but ${reason}.`, shown);
    }
    const id = browser.id;
    if (id === undefined) throw this.failure(`stopTask() found no task ID for ${JSON.stringify(description)}.`, await this.read());
    this.write(KEYS.stopTask);
    await this.wait('the task browser to ask for confirmation', (current) => (current.viewport.some((line) => line.includes(`Stop ${id}?`)) ? true : undefined));
    this.write(KEYS.confirmStop);
    const stopped = await this.wait(`the task browser to show ${JSON.stringify(description)} stopped`, (current) => {
      const now = taskBrowser(current);
      return now?.id === id && now.status !== undefined && now.status !== TUI_TASK_STATUS.running ? current : undefined;
    });
    this.write(KEYS.escape);
    await this.wait('the task browser to close', (current) => (current.input === 'editor' && taskBrowser(current) === undefined ? true : undefined));
    const final = taskBrowser(stopped);
    if (final?.status !== TUI_TASK_STATUS.stopped) throw this.failure(`stopTask() stopped ${JSON.stringify(description)}, but the task browser shows it ${final?.status ?? 'without a status'}.`, stopped);
  }

  private async selectTask(description: string, opened: TaskBrowser): Promise<TaskBrowser> {
    let browser = opened;
    const move = async (key: string) => {
      const from = browser.id;
      this.write(key);
      browser = await this.wait('the task browser selection to change', (current) => {
        const next = taskBrowser(current);
        return next !== undefined && next.id !== undefined && next.id !== from ? next : undefined;
      });
    };
    for (let moves = 0; browser.description !== description && browser.hasPrevious && moves < opened.total - 1; moves += 1) {
      await move(KEYS.up);
    }
    for (let moves = 0; browser.description !== description && moves < browser.total - 1; moves += 1) {
      await move(KEYS.down);
    }
    return browser;
  }

  async steerQueued(): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('steerQueued()', screen);
    this.assertEmptyInput('steerQueued()', screen);
    const queued = queuedMessages(screen);
    if (queued.length !== 1) {
      throw this.failure(
        `steerQueued() needs exactly one message in the queue, but ${queued.length} wait there: with several queued, Ctrl+S on the terminal UI steers them all into the turn while Desktop and Web steer only the first.`,
        screen,
      );
    }
    const text = queued[0] ?? '';
    this.write(KEYS.steer);
    this.steered.push(text);
    const settled = await this.settle(`the queued message ${JSON.stringify(text)} to reach the running turn`, (current) =>
      this.sentMessage(screen, current, text) && queuedMessages(current).length === 0 ? true : undefined,
    );
    if ('over' in settled) throw this.failure(`steerQueued() did not see ${JSON.stringify(text)} reach the turn before it ended.`, settled.over);
    this.queued = this.queued.filter((message) => message.text !== text);
  }

  private async expectStillRetrying(attempt: number): Promise<void> {
    let since: number | undefined;
    const outcome = await this.wait(`the CLI to keep saying that it is making attempt ${attempt}`, (screen) => {
      if (!screen.viewport.some((row) => TUI_RETRYING.exec(row)?.[1] === String(attempt))) {
        if (since !== undefined) return 'gone' as const;
        return this.turnOver(screen) ? ('over' as const) : undefined;
      }
      since ??= performance.now();
      return performance.now() - since >= STILL_RETRYING_MS ? ('shown' as const) : undefined;
    });
    if (outcome === 'shown') return;
    throw this.failure(`expectRetrying() wanted the CLI to keep saying that it is making attempt ${attempt}, but ${outcome === 'gone' ? 'the notice went away' : 'the turn ended without it'}.`, await this.read());
  }

  async expectRetrying(attempt: number, options: RetryingOptions = {}): Promise<void> {
    if (options.still === true) return this.expectStillRetrying(attempt);
    const shown = (): boolean => this.retryNotices.some((notice) => TUI_RETRYING.exec(notice)?.[1] === String(attempt));
    const outcome = await this.wait(`the CLI to say it is making attempt ${attempt}`, (screen) => {
      for (const row of screen.viewport) {
        const match = TUI_RETRYING.exec(row);
        if (match && !this.retryNotices.includes(match[0])) this.retryNotices.push(match[0]);
      }
      if (shown()) return 'shown' as const;
      return this.turnOver(screen) ? ('over' as const) : undefined;
    });
    if (outcome === 'over' && !shown()) throw this.failure(`expectRetrying() wanted the CLI to say it is making attempt ${attempt}, but the turn ended after it showed ${this.retryNotices.length === 0 ? 'no retry' : JSON.stringify(this.retryNotices)}.`, await this.read());
  }

  async expectContextUsage(tokens: number, window: number = DEFAULT_WINDOW): Promise<void> {
    let shown: ShownUsage | undefined;
    let problem = 'it shows no context usage';
    let screen: Screen | undefined;
    try {
      await until(`the status line to show ${tokens} tokens of context`, async () => {
        screen = await this.read();
        shown = contextUsage(screen);
        problem = shown === undefined ? 'it shows no context usage' : usageMismatch(shown, tokens, window) ?? '';
        return problem === '' ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch {
      throw this.failure(`expectContextUsage() wanted the status line to show the ${tokens} tokens the model reported, but ${problem} (${describeUsage(shown)}).`, screen ?? (await this.read()));
    }
  }

  async expectQueued(text: string): Promise<void> {
    let queued: string[] = [];
    const settled = await this.settle(`the queue to hold only ${JSON.stringify(text)}`, (current) => {
      queued = queuedMessages(current);
      return queued.length === 1 && queued[0] === text ? current : undefined;
    });
    if ('over' in settled) throw this.failure(`expectQueued() expected only ${JSON.stringify(text)} to wait in the queue, but it holds ${JSON.stringify(queued)}.`, settled.over);
    if (userMessages(settled.found, text) > 0) throw this.failure(`expectQueued() found ${JSON.stringify(text)} waiting in the queue, but the conversation shows it too.`, settled.found);
  }

  approve(options?: ApproveOptions): Promise<void> {
    if (options?.for === 'session') return this.answerApproval('approve()', APPROVE_FOR_SESSION_CHOICE, APPROVED_FOR_SESSION);
    return this.answerApproval('approve()', APPROVE_ONCE_CHOICE, APPROVED);
  }

  reject(): Promise<void> {
    return this.answerApproval('reject()', undefined, REJECTED);
  }

  async rejectWithFeedback(feedback: string): Promise<void> {
    const screen = await this.pendingApproval('rejectWithFeedback()');
    this.write(KEYS.rejectWithFeedback);
    await this.wait('the approval to ask for feedback', (screen) => (screen.viewport.some((row) => row.trim() === FEEDBACK_HINT) ? true : undefined));
    this.keys(feedback);
    await this.wait(`the feedback ${JSON.stringify(feedback)} to appear in the approval`, (screen) =>
      screen.viewport.some((row) => row.includes(FEEDBACK_CHOICE) && squash(row).endsWith(squash(feedback))) ? true : undefined,
    );
    this.write(KEYS.enter);
    const answered = await this.wait('the transcript to record the rejection', (current) =>
      this.appeared(screen, current, (shown) => statusLines(shown, REJECTED)) ? current : undefined,
    );
    const note = rejectionNote(answered);
    if (!note.endsWith(`— "${feedback}"`)) {
      throw this.failure(`rejectWithFeedback() rejected the approval, but the transcript recorded it without the reason ${JSON.stringify(feedback)}: ${note}`, answered);
    }
  }

  async expectApproval(expectation: ApprovalExpectation): Promise<void> {
    const wanted = describeApproval(expectation);
    const settled = await this.settleConversation(`an approval for ${wanted}`, (screen) => (showsQuestion(screen) ? QUESTION_TITLE : approvalPanel(screen)));
    if ('over' in settled) {
      throw this.failure(`expectApproval() found no approval for ${wanted}: the turn ended without asking for one. It shows:\n${latestTurnEntries(settled.over)}`, settled.over);
    }
    if (settled.found === QUESTION_TITLE) throw this.failure(`expectApproval() found no approval for ${wanted}: ${QUESTION_PENDING}.`, await this.read());
    if (settled.found.title === PLAN_REVIEW_TITLE) throw this.failure(`expectApproval() found no approval for ${wanted}: ${PLAN_REVIEW_PENDING}.`, await this.read());
    if (!panelShows(settled.found, expectation, this.workspace)) {
      throw this.failure(
        `expectApproval() found an approval, but it does not show ${wanted}. The approval shows:\n${settled.found.rows.join('\n').trimEnd()}`,
        await this.read(),
      );
    }
    const from = panelSubagent(settled.found);
    if (expectation.from !== undefined && from !== expectation.from) {
      throw this.failure(`expectApproval() found the approval, but ${wrongSubagent(expectation.from, from)}. The approval shows:\n${settled.found.rows.join('\n').trimEnd()}`, await this.read());
    }
    const shown = panelChanges(settled.found);
    const missing = missingChanges(expectation, shown);
    if (missing.length > 0) {
      throw this.failure(`expectApproval() found the approval, but its change does not show ${missing.join(', ')}. The change shows:\n${describeChanges(shown)}`, await this.read());
    }
  }

  async approvePlan(approach?: string): Promise<void> {
    const { screen, choices } = await this.pendingPlanReview('approvePlan()');
    const offered = choices.filter((choice) => choice.label !== PLAN_REJECT && choice.label !== PLAN_REVISE);
    const approaches = offered.filter((choice) => choice.label !== PLAN_APPROVE).map((choice) => JSON.stringify(choice.label));
    const wanted = approach ?? PLAN_APPROVE;
    const choice = offered.find((candidate) => candidate.label === wanted);
    if (choice === undefined) {
      const reason =
        approach === undefined
          ? `the plan review offers the approaches ${approaches.join(', ')}; name the one to approve`
          : approaches.length === 0
            ? `the plan review offers no approaches, only ${JSON.stringify(PLAN_APPROVE)}`
            : `the plan review offers ${approaches.join(', ')}`;
      throw this.failure(`approvePlan() found no approach ${JSON.stringify(wanted)} to approve: ${reason}.`, screen);
    }
    this.write(choice.key);
    const recorded = approach === undefined ? PLAN_APPROVED : `${PLAN_APPROVED}: ${approach}`;
    await this.wait(`the plan review to close and the latest plan to read "${recorded}"`, (current) =>
      !showsPlanReview(current) && latestPlanHeader(current) === recorded ? true : undefined,
    );
  }

  async revisePlan(feedback: string): Promise<void> {
    const { screen, choices } = await this.pendingPlanReview('revisePlan()');
    const revise = choices.find((choice) => choice.label === PLAN_REVISE);
    if (revise === undefined) {
      throw this.failure(`revisePlan() found a plan review without ${JSON.stringify(PLAN_REVISE)}: it offers ${choices.map((choice) => JSON.stringify(choice.label)).join(', ')}.`, screen);
    }
    this.write(revise.key);
    await this.wait('the plan review to ask for feedback', (current) => (current.viewport.some((row) => row.trim() === FEEDBACK_HINT) ? true : undefined));
    this.keys(feedback);
    const choiceRow = `${revise.key}. ${PLAN_REVISE}`;
    await this.wait(`the feedback ${JSON.stringify(feedback)} to appear in the plan review`, (current) =>
      current.viewport.some((row) => row.includes(choiceRow) && squash(row).endsWith(squash(feedback))) ? true : undefined,
    );
    this.write(KEYS.enter);
    await this.wait(`the transcript to record the feedback ${JSON.stringify(feedback)} under "${PLAN_SUGGESTION}"`, (current) =>
      this.appeared(screen, current, (shown) => planSuggestions(shown, feedback)) ? true : undefined,
    );
  }

  async expectPlanReview(text: string, control?: Control<readonly string[]>): Promise<void> {
    await this.pendingPlanReview('expectPlanReview()');
    await observe(`the plan review to show ${JSON.stringify(text)}`, {
      read: async () => {
        const screen = await this.read();
        return showsPlanReview(screen) ? shownPlan(screen) : undefined;
      },
      matches: plan => squash(plan.join(' ')).includes(squash(text)),
      alternative: control && (plan => control.against.every(line => squash(plan.join(' ')).includes(squash(line)))),
      difference: async plan => this.failure(
        `expectPlanReview() found the plan review, but the plan above it does not show ${JSON.stringify(text)}. The plan shows:\n${plan.length === 0 ? '(no plan box on screen)' : plan.join('\n')}`,
        await this.read(),
      ).message,
    });
  }

  async answer(option: string): Promise<void> {
    const { dialog, screen } = await this.singleChoiceQuestion('answer()');
    const offered = dialog.options.slice(0, -1);
    const choice = offered.find((candidate) => candidate.label === option);
    if (choice === undefined) {
      const scrolled = dialog.scrolls ? ' The list scrolls, so the terminal UI shows only some of the options; ask with fewer options.' : '';
      throw this.failure(`answer() found no option ${JSON.stringify(option)}. The question offers: ${offered.map((candidate) => JSON.stringify(candidate.label)).join(', ')}.${scrolled}`, screen);
    }
    this.write(choice.key);
    await this.submitAnswer(option);
  }

  async answerEach(options: readonly string[]): Promise<void> {
    const { dialog, screen } = await this.pendingQuestion('answerEach()');
    if (dialog.questions !== options.length) {
      throw this.failure(`answerEach() got ${options.length} answers, but the model asked ${dialog.questions} questions; give one answer for each question.`, screen);
    }
    let shown = dialog;
    for (const [index, option] of options.entries()) {
      const offered = shown.options.slice(0, -1);
      const choice = shown.singleChoice ? offered.find((candidate) => candidate.label === option) : undefined;
      if (choice === undefined) {
        throw this.failure(`answerEach() found no single choice ${JSON.stringify(option)} at question ${index + 1}. It offers: ${offered.map((candidate) => JSON.stringify(candidate.label)).join(', ')}.`, await this.read());
      }
      this.write(choice.key);
      shown = await this.wait(`the dialog to go on from the question answered with ${JSON.stringify(option)}`, (current) => {
        const now = questionDialog(current);
        if (now === undefined || now.review !== (index === options.length - 1)) return undefined;
        return now.options.some((candidate) => candidate.label === option) ? undefined : now;
      });
    }
    const review = await this.wait('the review to show every answer', (current) =>
      options.every((option) => reviewShows(questionDialog(current), option)) ? current : undefined,
    );
    this.write(KEYS.enter);
    await this.wait('the transcript to record every answer', (current) =>
      options.every((option) => this.appeared(review, current, (now) => collectedAnswers(now, option))) ? true : undefined,
    );
  }

  async answerSeveral(options: readonly string[]): Promise<void> {
    const { dialog, screen } = await this.pendingQuestion('answerSeveral()');
    if (dialog.questions !== 1 || dialog.singleChoice) {
      throw this.failure('answerSeveral() answers one question that lets the user pick several options.', screen);
    }
    const boxes = (shown: QuestionDialog | undefined): readonly { readonly checked: boolean; readonly label: string }[] =>
      (shown?.rows ?? []).flatMap((row) => {
        const box = QUESTION_CHECKBOX.exec(row);
        return box?.[2] === undefined ? [] : [{ checked: box[1] === '✓', label: box[2] }];
      });
    const offered = boxes(dialog).map((box) => box.label);
    const missing = options.find((option) => !offered.includes(option));
    if (missing !== undefined) {
      throw this.failure(`answerSeveral() found no option ${JSON.stringify(missing)}. The question offers: ${offered.map((label) => JSON.stringify(label)).join(', ')}.`, screen);
    }
    for (const option of options) {
      this.write(String(offered.indexOf(option) + 1));
      await this.wait(`the option ${JSON.stringify(option)} to be ticked`, (current) => (boxes(questionDialog(current)).some((box) => box.checked && box.label === option) ? true : undefined));
    }
    this.write(KEYS.right);
    await this.submitAnswer(options.join(', '));
  }

  async answerOther(text: string): Promise<void> {
    const { dialog, screen } = await this.singleChoiceQuestion('answerOther()');
    const other = dialog.options.at(-1);
    if (other === undefined) throw this.failure('answerOther() found no option to type an answer into.', screen);
    this.write(other.key);
    await this.wait('the question to take a typed answer', (current) => (questionDialog(current)?.typing === true ? true : undefined));
    this.keys(text);
    await this.wait(`the typed answer ${JSON.stringify(text)} to appear in the question`, (current) => {
      const typed = questionDialog(current)?.options.find((option) => option.key === other.key);
      return typed !== undefined && squash(typed.label) === squash(`${other.label}:${text}`) ? true : undefined;
    });
    this.write(KEYS.enter);
    await this.submitAnswer(text);
  }

  async dismissQuestion(): Promise<void> {
    const { screen } = await this.pendingQuestion('dismissQuestion()');
    this.write(KEYS.escape);
    await this.wait('the transcript to record that the question was dismissed', (current) =>
      this.appeared(screen, current, dismissedQuestions) ? true : undefined,
    );
  }

  async usePermissionShortcut(mode: 'auto' | 'yolo', decision: 'confirm' | 'cancel'): Promise<void> {
    const before = await this.idleScreen('usePermissionShortcut()');
    this.assertEmptyInput('usePermissionShortcut()', before);
    await this.command(`/${mode}`);
    const picker = await this.wait(`/${mode} to open the permission picker`, permissionPicker);
    const name = PERMISSION_MODE_NAMES[mode];
    if (picker.cursor !== name || picker.current === name || decision === 'cancel') {
      this.write(KEYS.escape);
      const closed = await this.wait('Esc to close the permission picker', (screen) =>
        screen.input === 'editor' && permissionPicker(screen) === undefined ? screen : undefined,
      );
      if (picker.cursor !== name) throw this.failure(`/${mode} preselected ${picker.cursor} instead of ${name}.`, closed);
      if (picker.current === name) throw this.failure(`/${mode} already has ${name} active.`, closed);
      return;
    }
    this.write(KEYS.enter);
    const result = await this.wait(`/${mode} to report the confirmed permission mode`, (now) =>
      this.appeared(before, now, permissionNotices) && this.turnOver(now) ? now : undefined,
    );
    if (!this.appeared(before, result, (shown) => permissionSet(shown, name))) {
      throw this.failure(`/${mode} did not confirm ${name}.`, result);
    }
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const name = PERMISSION_MODE_NAMES[mode];
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure('setPermissionMode() needs an idle product, but a turn is running or an approval is pending.', screen);
    }
    const notices = permissionNotices(screen);
    const set = permissionSet(screen, name);
    await this.command(PERMISSION_COMMAND);
    let picker = await this.wait('the permission mode picker to open', (current) => permissionPicker(current));
    if (picker.current === name) {
      this.write(KEYS.escape);
      await this.wait('the permission mode picker to close', (current) => (current.input === 'editor' && permissionPicker(current) === undefined ? true : undefined));
      throw this.failure(`setPermissionMode() asked for ${name}, but that is already the permission mode.`, await this.read());
    }
    while (picker.cursor !== name) {
      const from = picker.cursor;
      const below = picker.names.indexOf(name) > picker.names.indexOf(from ?? '');
      this.write(below ? KEYS.down : KEYS.up);
      picker = await this.wait('the permission mode picker to move its cursor', (current) => {
        const moved = permissionPicker(current);
        return moved !== undefined && moved.cursor !== from ? moved : undefined;
      });
    }
    this.write(KEYS.enter);
    const answered = await this.wait('the transcript to record the permission mode', (current) =>
      current.input === 'editor' && permissionNotices(current) > notices ? current : undefined,
    );
    if (permissionSet(answered, name) <= set) {
      throw this.failure(`setPermissionMode() chose ${name}, but the transcript did not record "${PERMISSION_SET}${name}".`, answered);
    }
  }

  async switchModel(name: string, options?: SwitchOptions): Promise<void> {
    await this.pickModel('switchModel()', name, KEYS.enter, '.', await this.idleScreen('switchModel()'), options);
  }

  async switchModelForSession(name: string): Promise<void> {
    await this.pickModel('switchModelForSession()', name, KEYS.sessionOnly, ' for this session only.', await this.idleScreen('switchModelForSession()'));
  }

  async switchModelDuringTurn(name: string): Promise<void> {
    const verb = 'switchModelDuringTurn()';
    const screen = await this.read();
    this.assertTurnRunning(verb, screen);
    this.assertEmptyInput(verb, screen);
    await this.pickModel(verb, name, KEYS.enter, FROM_THE_NEXT_TURN, screen);
  }

  private async pickModel(verb: string, name: string, confirm: string, ending: string, screen: Screen, options?: SwitchOptions): Promise<void> {
    await this.command(MODEL_COMMAND);
    let picker = await this.wait('the model picker to open', (current) => modelPicker(current));
    if (picker.current === name || !picker.names.includes(name)) {
      this.write(KEYS.escape);
      await this.wait('the model picker to close', (current) => (current.input === 'editor' && modelPicker(current) === undefined ? true : undefined));
      const problem = picker.current === name ? 'that is already the model' : `the picker offers only ${picker.names.map((offered) => JSON.stringify(offered)).join(', ')}`;
      throw this.failure(`${verb} asked for ${JSON.stringify(name)}, but ${problem}.`, await this.read());
    }
    while (picker.cursor !== name) {
      const from = picker.cursor;
      this.write(picker.names.indexOf(name) > picker.names.indexOf(from ?? '') ? KEYS.down : KEYS.up);
      picker = await this.wait('the model picker to move its cursor', (current) => {
        const moved = modelPicker(current);
        return moved !== undefined && moved.cursor !== from ? moved : undefined;
      });
    }
    this.write(confirm);
    if (options !== undefined) await this.answerSwitch(verb, MODEL_SWITCH_DIALOG, options);
    if (options?.asks.choose === 'cancel') return;
    const notice = await this.switchNotice('the transcript to record the model switch', screen);
    if (!notice.startsWith(`${MODEL_SWITCHED}${name} with thinking `) || !notice.endsWith(ending) || (ending === '.' && notice.includes(' for this session only'))) {
      throw this.failure(`${verb} chose ${JSON.stringify(name)}, but the transcript recorded ${JSON.stringify(notice)}.`, await this.read());
    }
    if (!this.models.includes(name)) this.models = [...this.models, name];
  }

  private async answerSwitch(verb: string, title: string, { asks: { says, choose } }: SwitchOptions): Promise<void> {
    const shown = await this.wait(`the ${JSON.stringify(title)} prompt`, (current) =>
      choiceCursor(current, title) === undefined ? undefined : pickerRegion(current, (line) => line.startsWith(title)),
    );
    const text = shown.filter((line) => line !== '').join(' ');
    const unexpected = text.includes(says)
      ? undefined
      : this.failure(`${verb} expected the ${JSON.stringify(title)} prompt to say ${JSON.stringify(says)}, but it says ${JSON.stringify(text)}.`, await this.read());
    const labels = { compact: COMPACT_AND_SWITCH, continue: text.includes(SWITCH_AS_IS) ? SWITCH_AS_IS : CONFIRM_SWITCH, cancel: CANCEL_SWITCH };
    await this.choose(title, labels[unexpected === undefined ? choose : 'cancel']);
    await this.wait(`the ${JSON.stringify(title)} prompt to close`, (current) => (current.input === 'editor' && choiceCursor(current, title) === undefined ? true : undefined));
    if (unexpected !== undefined) throw unexpected;
  }

  async setSubagentModel(name: string): Promise<void> {
    const screen = await this.idleScreen('setSubagentModel()');
    await this.command(SUBAGENT_MODEL_COMMAND);
    let picker = await this.wait('the subagent model picker to open', (current) => modelPicker(current, SUBAGENT_MODEL_PICKER));
    if (picker.names.indexOf(name) !== picker.names.lastIndexOf(name)) {
      this.write(KEYS.escape);
      throw this.failure(`setSubagentModel() found more than one model named ${JSON.stringify(name)}.`, screen);
    }
    if (picker.current === name || !picker.names.includes(name)) {
      this.write(KEYS.escape);
      await this.wait('the subagent model picker to close', (current) => (current.input === 'editor' && modelPicker(current, SUBAGENT_MODEL_PICKER) === undefined ? true : undefined));
      const problem = picker.current === name ? 'that is already the subagent model' : `the picker offers only ${picker.names.map((offered) => JSON.stringify(offered)).join(', ')}`;
      throw this.failure(`setSubagentModel() asked for ${JSON.stringify(name)}, but ${problem}.`, await this.read());
    }
    while (picker.cursor !== name) {
      const from = picker.cursor;
      this.write(picker.names.indexOf(name) > picker.names.indexOf(from ?? '') ? KEYS.down : KEYS.up);
      picker = await this.wait('the subagent model picker to move its cursor', (current) => {
        const moved = modelPicker(current, SUBAGENT_MODEL_PICKER);
        return moved !== undefined && moved.cursor !== from ? moved : undefined;
      });
    }
    this.write(KEYS.enter);
    const notice = await this.switchNotice('the product to say which model subagents use now', screen);
    if (!notice.startsWith(`${SUBAGENT_MODEL_SET}${name}.`)) {
      throw this.failure(`setSubagentModel() chose ${JSON.stringify(name)}, but the product said ${JSON.stringify(notice)}.`, await this.read());
    }
  }

  async installPlugin(name: string, { asksToAuthorize }: InstallPluginOptions = {}): Promise<void> {
    const verb = 'installPlugin()';
    if (asksToAuthorize !== undefined) throw new Error(`${verb} cannot wait for the authorization page of ${asksToAuthorize}: the terminal UI does not open one after an install.`);
    const { before } = await this.openPlugins(verb);
    const seen: string[] = [];
    let found: PluginsPanel | undefined;
    for (const tab of ['official', 'curated'] as const) {
      this.write(KEYS.nextTab);
      const shown = await this.wait(`the ${tab} tab of the plugins panel to load`, (current) => {
        const now = pluginsPanel(current);
        return now?.tab === tab && !now.loading ? now : undefined;
      });
      if (shown.unavailable !== undefined) {
        await this.closePlugins();
        throw this.failure(`${verb} found the marketplace unavailable: ${shown.unavailable}`, await this.read());
      }
      seen.push(...shown.rows.map((row) => row.name));
      if (shown.rows.some((row) => row.name === name)) {
        found = shown;
        break;
      }
    }
    const row = found?.rows.find((entry) => entry.name === name);
    if (found === undefined || row === undefined || !PLUGIN_INSTALLABLE.test(row.status)) {
      await this.closePlugins();
      if (row === undefined) throw new MissingPlugin(verb, 'marketplace', name, seen, await this.describe());
      throw this.failure(`${verb} found ${JSON.stringify(name)} already installed: ${row.status}.`, await this.read());
    }
    await this.pluginCursorTo(name, found);
    this.write(KEYS.enter);
    const ended = (line: string): boolean => ['Installed ', 'Updated ', 'Migrated ', 'Failed to install ', 'Install cancelled: '].some((prefix) => line.startsWith(`${prefix}${name}`)) || PLUGIN_COMMAND_FAILED.test(line);
    const asked = await this.wait(`${name} to ask for trust or finish installing`, (current) =>
      choiceCursor(current, `${PLUGIN_TRUST}${name}?`) !== undefined ? true : this.appeared(before, current, (shown) => pluginNotices(shown, ended).length) ? false : undefined,
    );
    if (asked) await this.choose(`${PLUGIN_TRUST}${name}?`, PLUGIN_TRUST_CHOICE);
    const outcome = await this.wait(`${name} to finish installing`, (current) =>
      this.appeared(before, current, (shown) => pluginNotices(shown, ended).length) ? { screen: current, notice: pluginNotices(this.since(before, current), ended).at(-1) ?? '' } : undefined,
    );
    if (!outcome.notice.startsWith(`Installed ${name}`) && !outcome.notice.startsWith(`Updated ${name}`)) {
      if (pluginsPanel(outcome.screen) !== undefined) await this.closePlugins();
      throw this.failure(`${verb} saw ${name} fail to install: ${outcome.notice}`, await this.read());
    }
    await this.wait('the message input to come back after the install', (current) => (current.input === 'editor' && pluginsPanel(current) === undefined ? true : undefined));
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    const verb = 'setPluginEnabled()';
    const wanted = enabled ? 'enabled' : 'disabled';
    const { before, panel } = await this.openPlugins(verb);
    const row = panel.rows.find((entry) => entry.name === name);
    if (row === undefined || row.status === wanted) {
      await this.closePlugins();
      if (row === undefined) throw new MissingPlugin(verb, 'installed', name, panel.rows.map((entry) => entry.name), await this.describe());
      throw this.failure(`${verb} asked to turn ${name} ${enabled ? 'on' : 'off'}, but it is already ${enabled ? 'on' : 'off'}.`, await this.read());
    }
    await this.pluginCursorTo(name, panel);
    this.write(KEYS.togglePlugin);
    const failed = await this.wait(`${name} to show as ${wanted}`, (current) => {
      if (this.appeared(before, current, (shown) => pluginNotices(shown, (line) => PLUGIN_COMMAND_FAILED.test(line)).length)) return pluginNotices(this.since(before, current), (line) => PLUGIN_COMMAND_FAILED.test(line)).at(-1);
      const now = pluginsPanel(current);
      return now?.tab === 'installed' && now.rows.find((entry) => entry.name === name)?.status === wanted ? '' : undefined;
    });
    await this.closePlugins();
    if (failed !== '') throw this.failure(`${verb} saw ${name} fail to turn ${enabled ? 'on' : 'off'}: ${failed}`, await this.read());
  }

  async uninstallPlugin(name: string): Promise<void> {
    const verb = 'uninstallPlugin()';
    const { before, panel } = await this.openPlugins(verb);
    if (!panel.rows.some((entry) => entry.name === name)) {
      await this.closePlugins();
      throw new MissingPlugin(verb, 'installed', name, panel.rows.map((entry) => entry.name), await this.describe());
    }
    await this.pluginCursorTo(name, panel);
    this.write(KEYS.removePlugin);
    await this.choose(`Remove ${name} (`, PLUGIN_REMOVE_CHOICE);
    const removed = (line: string): boolean => line.startsWith(PLUGIN_REMOVED) || PLUGIN_COMMAND_FAILED.test(line);
    const notice = await this.wait(`${name} to leave the installed plugins`, (current) => {
      if (!this.appeared(before, current, (shown) => pluginNotices(shown, removed).length)) return undefined;
      const last = pluginNotices(this.since(before, current), removed).at(-1) ?? '';
      if (PLUGIN_COMMAND_FAILED.test(last)) return last;
      const now = pluginsPanel(current);
      return now?.tab === 'installed' && !now.rows.some((entry) => entry.name === name) ? last : undefined;
    });
    await this.closePlugins();
    if (!notice.startsWith(PLUGIN_REMOVED)) throw this.failure(`${verb} saw ${name} fail to uninstall: ${notice}`, await this.read());
  }

  private async openPlugins(verb: string): Promise<{ readonly before: Screen; readonly panel: PluginsPanel }> {
    const before = await this.idleScreen(verb);
    await this.command(PLUGINS_COMMAND);
    const opened = await this.wait('the plugins panel to open', (current) => {
      const panel = pluginsPanel(current);
      if (panel?.tab === 'installed' && !panel.loading) return { panel };
      return this.appeared(before, current, (shown) => pluginNotices(shown, (line) => PLUGIN_COMMAND_FAILED.test(line)).length) ? { failed: pluginNotices(this.since(before, current), (line) => PLUGIN_COMMAND_FAILED.test(line)).at(-1) } : undefined;
    });
    if ('failed' in opened) throw this.failure(`${verb} could not open the plugins panel: ${opened.failed}`, await this.read());
    return { before, panel: opened.panel };
  }

  private async closePlugins(): Promise<void> {
    this.write(KEYS.escape);
    await this.wait('the plugins panel to close', (current) => (current.input === 'editor' && pluginsPanel(current) === undefined ? true : undefined));
  }

  private async pluginCursorTo(name: string, panel: PluginsPanel): Promise<void> {
    const names = panel.rows.map((row) => row.name);
    let cursor = panel.rows.find((row) => row.cursor)?.name;
    while (cursor !== name) {
      const from = cursor;
      this.write(names.indexOf(name) > names.indexOf(from ?? '') ? KEYS.down : KEYS.up);
      cursor = await this.wait('the plugins panel to move its cursor', (current) => {
        const moved = pluginsPanel(current)?.rows.find((row) => row.cursor)?.name;
        return moved !== undefined && moved !== from ? moved : undefined;
      });
    }
  }

  private async choose(title: string, choice: string): Promise<void> {
    let cursor = await this.wait(`the ${JSON.stringify(title)} prompt`, (current) => choiceCursor(current, title));
    for (let moves = 0; cursor !== choice; moves += 1) {
      if (moves === 4) throw this.failure(`The ${JSON.stringify(title)} prompt offers no ${JSON.stringify(choice)}.`, await this.read());
      const from = cursor;
      this.write(KEYS.down);
      cursor = await this.wait(`the ${JSON.stringify(title)} prompt to move its cursor`, (current) => {
        const moved = choiceCursor(current, title);
        return moved !== undefined && moved !== from ? moved : undefined;
      });
    }
    this.write(KEYS.enter);
  }

  async setThinkingEffort(effort: string, options?: SwitchOptions<'continue' | 'cancel'>): Promise<void> {
    const screen = await this.idleScreen('setThinkingEffort()');
    await this.command(EFFORT_COMMAND);
    let picker = await this.wait('the thinking effort picker to open', (current) => effortPicker(current));
    if (picker.active === effort || !picker.efforts.includes(effort)) {
      this.write(KEYS.escape);
      await this.wait('the thinking effort picker to close', (current) => (current.input === 'editor' && effortPicker(current) === undefined ? true : undefined));
      const problem = picker.active === effort ? 'that is already the thinking effort' : `the model offers only ${picker.efforts.map((offered) => JSON.stringify(offered)).join(', ')}`;
      throw this.failure(`setThinkingEffort() asked for ${JSON.stringify(effort)}, but ${problem}.`, await this.read());
    }
    while (picker.active !== effort) {
      const from = picker.active;
      this.write(picker.efforts.indexOf(effort) > picker.efforts.indexOf(from) ? KEYS.right : KEYS.left);
      picker = await this.wait('the thinking effort picker to move its selection', (current) => {
        const moved = effortPicker(current);
        return moved !== undefined && moved.active !== from ? moved : undefined;
      });
    }
    this.write(KEYS.enter);
    if (options !== undefined) await this.answerSwitch('setThinkingEffort()', EFFORT_SWITCH_DIALOG, options);
    if (options?.asks.choose === 'cancel') return;
    const notice = await this.switchNotice('the transcript to record the thinking effort', screen);
    if (!notice.startsWith(`${EFFORT_SET}${effort}.`)) {
      throw this.failure(`setThinkingEffort() chose ${JSON.stringify(effort)}, but the transcript recorded ${JSON.stringify(notice)}.`, await this.read());
    }
  }

  async setSwarmMode(state: SwarmModeState): Promise<void> {
    const verb = 'setSwarmMode()';
    const before = await this.idleScreen(verb);
    this.assertEmptyInput(verb, before);
    await this.command(`${SWARM_COMMAND} ${state}`);
    const marked = (shown: Screen): number => shown.transcript.filter((row) => row.trimEnd().endsWith(SWARM_MARKERS[state])).length;
    const unchanged = `Swarm mode is already ${state}`;
    const answered = (screen: Screen) => {
      if (this.appeared(before, screen, (shown) => statusLines(shown, unchanged))) return { problem: unchanged, screen };
      const failure = lastCommandFailure(screen, before);
      if (failure !== undefined) return { problem: failure, screen };
      return this.turnOver(screen) && this.appeared(before, screen, marked) ? { problem: undefined, screen } : undefined;
    };
    const label = `the transcript to record ${JSON.stringify(SWARM_MARKERS[state])}`;
    let outcome = await this.wait(`${label}, or the CLI to ask before turning Swarm mode on`, (screen) =>
      choiceCursor(screen, SWARM_START) === undefined ? answered(screen) : ('asked' as const),
    );
    if (outcome === 'asked') {
      await this.choose(SWARM_START, SWARM_KEEP_MODE);
      outcome = await this.wait(label, answered);
    }
    if (outcome.problem !== undefined) throw this.failure(`${verb} asked to turn Swarm mode ${state}, but the CLI answered: ${outcome.problem}.`, outcome.screen);
  }

  async startGoal(objective: string): Promise<void> {
    const before = await this.read();
    if (!this.turnOver(before)) throw this.failure('startGoal() needs an idle product: the CLI starts a goal only when no turn runs, no message is queued and no approval is pending.', before);
    this.assertEmptyInput('startGoal()', before);
    const current = goalState(before);
    if (current !== 'none') throw this.failure(`startGoal() needs a session without a goal, but the footer shows a goal that is ${current}.`, before);
    const failures = commandFailures(before);
    this.prompted = true;
    this.turn = { since: before };
    this.queued = [];
    this.recalled = undefined;
    await this.command(`${GOAL_COMMAND} ${objective}`);
    const outcome = await this.wait(`the goal ${JSON.stringify(objective)} to start, or the CLI to ask before starting it`, (screen) => {
      if (commandFailures(screen) > failures) return { kind: 'failed' as const, screen };
      const choices = goalStartChoices(screen);
      if (choices !== undefined) return { kind: 'asked' as const, choices };
      return this.sentMessage(before, screen, objective) ? { kind: 'started' as const } : undefined;
    });
    if (outcome.kind === 'failed') throw this.failure(`startGoal() saw the CLI refuse to start the goal ${JSON.stringify(objective)}.`, outcome.screen);
    if (outcome.kind === 'started') return;
    let choices = outcome.choices;
    const keep = choices.labels.find((label) => GOAL_KEEP_MODE.includes(label));
    if (keep === undefined) throw this.failure(`startGoal() found no choice that starts the goal in the current permission mode; the CLI offers ${choices.labels.map((label) => JSON.stringify(label)).join(', ')}.`, await this.read());
    while (choices.cursor !== keep) {
      const from = choices.cursor;
      this.write(choices.labels.indexOf(keep) > choices.labels.indexOf(from ?? '') ? KEYS.down : KEYS.up);
      choices = await this.wait('the goal start prompt to move its cursor', (screen) => {
        const moved = goalStartChoices(screen);
        return moved !== undefined && moved.cursor !== from ? moved : undefined;
      });
    }
    this.write(KEYS.enter);
    await this.wait(`the user message ${JSON.stringify(objective)} to appear in the transcript`, (screen) => (this.sentMessage(before, screen, objective) ? true : undefined));
  }

  async controlGoal(action: GoalAction): Promise<void> {
    const before = await this.read();
    const current = goalState(before);
    if (current === 'none') throw this.failure(`controlGoal() found no goal to ${action}: the footer shows none.`, before);
    this.assertEmptyInput('controlGoal()', before);
    if (action === 'resume') {
      if (this.turnOver(before)) {
        this.prompted = true;
        this.turn = { since: before };
        this.queued = [];
        this.recalled = undefined;
      }
    }
    const failures = goalCommandFailures(before);
    await this.command(`${GOAL_COMMAND} ${action}`);
    const line = action === 'pause' ? GOAL_PAUSED : action === 'resume' ? GOAL_RESUMED : GOAL_CANCELLED;
    const evidence = `the transcript to record ${JSON.stringify(line)}`;
    const outcome = await this.wait(evidence, (screen) => {
      if (goalCommandFailures(screen) > failures) return screen;
      return this.appeared(before, screen, (shown) => statusLines(shown, line)) ? 'done' : undefined;
    });
    if (outcome !== 'done') throw this.failure(`controlGoal() saw the CLI fail to ${action} the goal.`, outcome);
  }

  async expectGoal(state: GoalState): Promise<void> {
    const settled = await this.settle(`the footer to show ${goalPhrase(state)}`, (screen) => (goalState(screen) === state ? true : undefined));
    if ('over' in settled) {
      throw this.failure(`expectGoal() expected ${goalPhrase(state)}, but the footer shows ${goalPhrase(goalState(settled.over))}.`, settled.over);
    }
  }

  async expectModes(modes: readonly SessionMode[]): Promise<void> {
    const shown = (screen: Screen): readonly SessionMode[] | undefined => footerModes(screen, this.models);
    const settled = await this.settle(`the footer to show ${modesPhrase(modes)}`, (screen) => (shown(screen)?.join() === modes.join() ? true : undefined));
    if ('over' in settled) {
      throw this.failure(`expectModes() expected ${modesPhrase(modes)}, but the footer shows ${modesPhrase(shown(settled.over))}.`, settled.over);
    }
  }

  async setPlanMode(state: PlanModeState): Promise<void> {
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure('setPlanMode() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    this.assertEmptyInput('setPlanMode()', screen);
    if (state === 'on' && !showsPlanMode(screen)) this.write(KEYS.togglePlanMode);
    else await this.command(`${PLAN_COMMAND} ${state}`);
    const answered = await this.wait('the transcript to record the plan mode', (current) =>
      current.input === 'editor' && this.appeared(screen, current, planNotices) ? current : undefined,
    );
    if (this.appeared(screen, answered, (shown) => rowsReading(shown, PLAN_SET[state]))) return;
    if (this.appeared(screen, answered, (shown) => rowsReading(shown, `${PLAN_ALREADY}${state}`))) {
      throw this.failure(`setPlanMode() asked to turn plan mode ${state}, but plan mode is already ${state}.`, answered);
    }
    throw this.failure(`setPlanMode() asked to turn plan mode ${state}, but the transcript did not record "${PLAN_SET[state]}".`, answered);
  }

  async signIn(ending: SignInEnding = 'signed-in'): Promise<void> {
    const account = this.signInAccount('signIn()');
    const before = await this.idleScreen('signIn()');
    this.assertEmptyInput('signIn()', before);
    const earlier = account.signIns().length;
    await this.command(LOGIN_COMMAND);
    await this.wait(`the platform picker to offer ${JSON.stringify(CODING_PLAN_PLATFORM)} first`, (screen) =>
      screen.viewport.some((row) => row.trim() === `${PICKER_CURSOR}${CODING_PLAN_PLATFORM}`) ? true : undefined,
    );
    this.write(KEYS.enter);
    const login = await this.wait('the sign-in box to show the verification code the account issued', (screen) => {
      if (this.appeared(before, screen, (shown) => commandNoteCount(shown, ALREADY_LOGGED_IN))) return 'already' as const;
      const issued = account.signIns()[earlier];
      if (issued === undefined) return undefined;
      return screen.viewport.some((row) => row.includes(VERIFICATION_CODE) && row.includes(issued.userCode)) ? issued : undefined;
    });
    if (login === 'already') throw this.failure(`signIn() found someone signed in already: the CLI answered ${JSON.stringify(ALREADY_LOGGED_IN)} instead of starting a sign-in`, await this.read());
    if (this.browser !== undefined) {
      const { problem } = await this.wait(`the CLI to open ${login.verificationUrl} in the browser`, () => this.browser?.outcomeOf(login.verificationUrl));
      if (problem !== undefined) throw this.failure(`signIn() saw the CLI start a sign-in, but the stand-in browser did not open ${login.verificationUrl}. ${problem}`, await this.read());
    }
    if (ending === 'cancelled') {
      await this.wait(`the CLI to show ${JSON.stringify(LOGIN_CANCEL_HINT)}`, (screen) => (screen.viewport.some((row) => row.includes(LOGIN_CANCEL_HINT)) ? true : undefined));
      await this.pressInterrupt();
    } else {
      await loadSignInPage(login.verificationUrl);
    }
    const outcome = await this.wait('the CLI to report how the sign-in ended', (screen) => {
      if (this.appeared(before, screen, (shown) => rowsReading(shown, LOGGED_IN))) return 'signed-in' as const;
      return LOGIN_FAILURES.find((failure) => this.appeared(before, screen, (shown) => rowsReading(shown, failure)));
    });
    if (ending === 'cancelled') {
      if (outcome !== LOGIN_CANCELLED) throw this.failure(`signIn() expected the sign-in to be cancelled, but the CLI reported ${JSON.stringify(outcome)}.`, await this.read());
      await this.wait('the CLI to return to the editor after cancelling the sign-in', (screen) => (screen.input === 'editor' ? true : undefined));
      const state = account.signIns()[earlier]?.state;
      if (state !== 'pending') throw this.failure(`signIn() expected the cancelled sign-in to stay pending without visiting the verification page, but the account recorded ${String(state)}.`, await this.read());
      return;
    }
    if (outcome !== 'signed-in') {
      const screen = await this.wait('the CLI to say why the sign-in failed', (current) => {
        const detail = commandNotes(current).findLast((row) => LOGIN_FAILURE_DETAIL.test(row));
        return detail === undefined || current.input !== 'editor' ? undefined : { current, detail };
      });
      if (ending === 'declined') {
        const state = account.signIns()[earlier]?.state;
        if (outcome === LOGIN_CANCELLED && screen.detail.startsWith('Error: Login cancelled: ') && state === 'denied') return;
        throw this.failure(`signIn() expected the sign-in to be declined, but the CLI reported ${JSON.stringify(outcome)} with ${screen.detail} and the account recorded ${String(state)}.`, screen.current);
      }
      throw this.failure(`signIn() saw the CLI report that the sign-in did not finish: ${screen.detail}`, screen.current);
    }
    if (ending === 'declined') throw this.failure(`signIn() expected the sign-in to be declined, but the CLI reported ${JSON.stringify(LOGGED_IN)}.`, await this.read());
    await this.wait(`the CLI to finish the sign-in and show ${account.modelDisplayName} as the session model`, (screen) =>
      screen.input === 'editor' && screen.viewport.some((line) => namesSessionModel(line, [account.modelDisplayName])) ? true : undefined,
    );
  }

  async signOut(): Promise<void> {
    this.signInAccount('signOut()');
    const before = await this.idleScreen('signOut()');
    this.assertEmptyInput('signOut()', before);
    await this.command(LOGOUT_COMMAND);
    const asked = await this.wait('the CLI to ask which account to log out of, or say there is none', (screen) => {
      if (this.appeared(before, screen, (shown) => commandNoteCount(shown, NOTHING_TO_LOG_OUT))) return 'nobody' as const;
      if (!screen.viewport.some((row) => row.trim() === LOGOUT_PICKER)) return undefined;
      return screen.viewport.some((row) => row.trim().startsWith(`${PICKER_CURSOR}${CODING_PLAN_ACCOUNT}`)) ? ('picker' as const) : undefined;
    });
    if (asked === 'nobody') throw this.failure(`signOut() found nobody signed in: the CLI answered ${JSON.stringify(NOTHING_TO_LOG_OUT)}`, await this.read());
    this.write(KEYS.enter);
    await this.wait(`the CLI to report ${JSON.stringify(LOGGED_OUT)}`, (screen) =>
      screen.input === 'editor' && this.appeared(before, screen, (shown) => commandNoteCount(shown, LOGGED_OUT)) ? true : undefined,
    );
  }

  async logOutOfProvider(name: string): Promise<void> {
    const before = await this.idleScreen('logOutOfProvider()');
    this.assertEmptyInput('logOutOfProvider()', before);
    const offered = (screen: Screen): readonly string[] | undefined => pickerRegion(screen, (line) => line === LOGOUT_PICKER);
    const pointer = (screen: Screen): string | undefined => offered(screen)?.find((line) => line.startsWith(PICKER_CURSOR));
    const names = (line: string | undefined): boolean => line !== undefined && line.replace(PICKER_CURSOR, '').split(/ {2,}| ← /)[0] === name;
    await this.command(LOGOUT_COMMAND);
    let screen = await this.wait('the CLI to ask which provider to log out of', (current) => (pointer(current) === undefined ? undefined : current));
    if (!(offered(screen) ?? []).some(names)) {
      this.write(KEYS.escape);
      await this.wait('the list of providers to close', (current) => (current.input === 'editor' && offered(current) === undefined ? true : undefined));
      throw this.failure(`logOutOfProvider() found no provider ${JSON.stringify(name)}. The CLI offers:\n${(offered(screen) ?? []).join('\n')}`, screen);
    }
    const from = (offered(screen) ?? []).findIndex((line) => line.startsWith(PICKER_CURSOR));
    const key = (offered(screen) ?? []).findIndex(names) > from ? KEYS.down : KEYS.up;
    while (!names(pointer(screen))) {
      const left = pointer(screen);
      this.write(key);
      screen = await this.wait('the list of providers to move its cursor', (current) => (pointer(current) !== undefined && pointer(current) !== left ? current : undefined));
    }
    this.write(KEYS.enter);
    const done = `Logged out from ${name}.`;
    await this.wait(`the CLI to report ${JSON.stringify(done)}`, (current) =>
      current.input === 'editor' && this.appeared(before, current, (shown) => commandNoteCount(shown, done)) ? true : undefined,
    );
  }

  private signInAccount(verb: string): KimiAccount {
    if (this.account === undefined) throw new Error(`${verb} needs the fake Kimi account; give the scenario the kimiAccount option.`);
    return this.account;
  }

  async btw(question: string, reply: string): Promise<void> {
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure('btw() needs an idle product, but a turn is running, a message is queued or an approval is pending.', screen);
    }
    await this.askSideQuestion('btw()', question, reply, screen);
  }

  async btwDuringTurn(question: string, reply: string): Promise<void> {
    const screen = await this.read();
    this.assertTurnRunning('btwDuringTurn()', screen);
    await this.askSideQuestion('btwDuringTurn()', question, reply, screen);
  }

  private async askSideQuestion(verb: string, question: string, reply: string, screen: Screen): Promise<void> {
    this.assertEmptyInput(verb, screen);
    await this.command(`${BTW_COMMAND} ${question}`);
    let outcome: SideOutcome;
    try {
      outcome = await this.wait<SideOutcome>(`the side panel to show ${JSON.stringify(reply)} or a failure after ${JSON.stringify(question)}`, (current) => {
        if (this.appeared(screen, current, (shown) => statusLines(shown, BTW_START_FAILED))) return { opened: false };
        const body = sidePanel(current);
        const answer = body === undefined ? undefined : sideAnswer(body, question);
        if (body === undefined || answer === undefined) return undefined;
        const answered = answer.includes(squash(reply));
        return answered || sideFailure(body) !== undefined ? { opened: true, shown: body.join('\n').trimEnd(), answered } : undefined;
      });
    } catch (error) {
      if (sidePanel(await this.read()) !== undefined) await this.closeSidePanel();
      throw error;
    }
    if (!outcome.opened) throw this.failure(`${verb} typed /btw, but the terminal UI could not start the side question.`, await this.read());
    await this.closeSidePanel();
    if (!outcome.answered) {
      throw this.failure(
        `${verb} asked ${JSON.stringify(question)}, but the side answer ended without ${JSON.stringify(reply)}. The side panel showed:\n${outcome.shown}`,
        await this.read(),
      );
    }
  }

  async stop(evidence?: DriverEvidence): Promise<void> {
    const screen = await this.read();
    if (showsQuestion(screen)) {
      throw this.failure(
        `stop() cannot stop the turn: ${QUESTION_PENDING}. Esc and Ctrl+C on the terminal UI's question dismiss it, so a user there has no way to stop the turn without answering.`,
        screen,
      );
    }
    if (showsApproval(screen)) {
      throw this.failure(
        'stop() cannot stop a turn while an approval is pending on the terminal UI: Esc, Ctrl+C and Ctrl+D on the approval panel reject it, so a user there has no way to stop the turn without answering. Answer it with approve() or reject() first.',
        screen,
      );
    }
    if (this.turnOver(screen)) throw this.failure('stop() needs a running turn, but the product is idle.', screen);
    this.write(KEYS.escape);
    if (evidence) evidence.input = 'escape';
    await this.waitForStop('stop()', screen);
    if (evidence) evidence.observed = 'stopped';
  }

  private async waitForStop(verb: string, screen: Screen): Promise<void> {
    const settled = await this.settle('the turn to stop', (current) =>
      this.appeared(screen, current, (shown) => statusLines(shown, TURN_STOPPED)) && !showsActivity(current) && endsWithStopNotice(current) ? true : undefined,
    );
    if ('over' in settled) {
      throw this.failure(`${verb} did not interrupt the turn: it ended on its own before the stop took effect.`, settled.over);
    }
  }

  async expectStopped(): Promise<void> {
    const settled = await this.settle('the stop notice of the latest turn', (screen) => (endsWithStopNotice(screen) ? true : undefined));
    if ('over' in settled) {
      throw this.failure(
        `expectStopped() found the latest turn ended without being stopped: its last entry is not ${JSON.stringify(TURN_STOPPED)}. The turn shows:\n${latestTurnEntries(settled.over)}`,
        settled.over,
      );
    }
  }

  async waitIdle(): Promise<void> {
    const settled = await this.settle('the turn to end', (screen) => (showsApproval(screen) || showsQuestion(screen) ? screen : undefined));
    if ('over' in settled) return;
    if (showsQuestion(settled.found)) throw this.failure(`waitIdle() found the turn waiting: ${QUESTION_PENDING}.`, settled.found);
    if (showsPlanReview(settled.found)) throw this.failure(`waitIdle() found the turn waiting: ${PLAN_REVIEW_PENDING}.`, settled.found);
    throw this.failure('waitIdle() found a pending approval; answer it with approve() or reject() first.', settled.found);
  }

  async expectTool(expectation: ToolExpectation): Promise<void> {
    if (this.fullscreen) {
      await this.expectGroupedTool(expectation);
      return;
    }
    const wanted = describeTool(expectation);
    const settled = await this.settleConversation(`the tool ${wanted}`, (screen) => {
      if (expectation.status === 'running' && this.turnOver(screen)) return undefined;
      if (showsTool(screen, expectation, this.steered)) return 'card' as const;
      if (showsApproval(screen)) return expectation.status === 'running' ? ('approval' as const) : undefined;
      return expectation.name === 'Read' && showsReadGroup(screen) ? ('group' as const) : undefined;
    });
    if ('found' in settled && settled.found === 'approval') {
      throw this.failure(`expectTool() cannot find a running command while an approval is pending; answer it with approve() or reject() first.`, await this.read());
    }
    const missing = 'over' in settled ? settled.over : settled.found === 'group' && expectation.name === 'Read' ? await this.missingGroupedRead(expectation, wanted) : undefined;
    if (missing !== undefined) {
      const unnamed =
        expectation.name === 'AskUserQuestion' && dismissedQuestions(missing) > 0
          ? '\nThe terminal UI shows a dismissed question only as dismissed, without the question, so expectTool() cannot find it there.'
          : '';
      throw this.failure(`expectTool() did not find ${wanted}. The turn ended and it shows:\n${latestTurnEntries(missing)}${unnamed}`, missing);
    }
  }

  async expectReply(text: string, evidence?: DriverEvidence): Promise<void> {
    if (this.fullscreen) {
      await this.inExpandedView((view) => this.checkReply(text, view, evidence));
      return;
    }
    await this.checkReply(text, PLAIN_VIEW, evidence);
  }

  private async checkReply(text: string, view: ReadingView, evidence?: DriverEvidence): Promise<void> {
    const { isGroup } = view;
    const whole = async (shown: Screen): Promise<Screen> => (this.turnOver(shown) ? view.whole(shown, (page) => showsTurnStart(page, [])) : shown);
    const replied = (screen: Screen): Screen | undefined => (showsReply(screen, text, isGroup) ? screen : undefined);
    const settled = await this.settleConversation(`the reply ${JSON.stringify(text)}`, replied, async (shown) => replied(await whole(shown)));
    const shown = 'over' in settled ? settled.over : settled.found;
    const screen = await whole(shown);
    if (!showsReply(screen, text, isGroup)) {
      if (evidence) evidence.observed = 'reply-missing';
      throw this.failure(`expectReply() did not find ${JSON.stringify(text)} in an assistant reply. The turn ended and it shows:\n${latestTurnEntries(screen)}`, shown);
    }
    const times = replyCount(screen, text, isGroup);
    if (evidence && times > 0) evidence.observed = times > 1 ? 'reply-repeated' : 'reply-found';
    if (times > 1) {
      throw this.failure(
        `expectReply() found ${JSON.stringify(text)} ${times} times in the replies of the latest turn; it must appear exactly once.\n${latestTurnEntries(screen)}`,
        shown,
      );
    }
  }

  async expectError(text: string): Promise<void> {
    const settled = await this.settleConversation(`a failure that mentions ${JSON.stringify(text)}`, (screen) =>
      failuresOf(screen).some((failure) => squash(failure).includes(squash(text))) ? true : undefined,
    );
    if ('found' in settled) return;
    const failures = failuresOf(settled.over);
    if (failures.length === 0) {
      const shown = rowsAfterLatestUserMessage(settled.over).join('\n').trimEnd();
      throw this.failure(`expectError() found no failure: the latest turn ended without one. After the latest user message it shows:\n${shown}`, settled.over);
    }
    throw this.failure(`expectError() found the latest turn failed, but not with ${JSON.stringify(text)}; it failed with:\n${failures.join('\n')}`, settled.over);
  }

  async expectAbsent(text: string): Promise<void> {
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure(
        'expectAbsent() needs an idle product, but a turn is running, a message is queued or an approval is pending: until the turn ends, text that has not appeared may still appear. Call waitIdle() first.',
        screen,
      );
    }
    const count = async (view: ReadingView): Promise<void> => {
      const whole = await view.whole(await this.read(), (page) => showsTurnStart(page, []));
      const times = replyCount(whole, text, view.isGroup);
      if (times > 0) {
        throw this.failure(`expectAbsent() found ${JSON.stringify(text)} ${times} time(s) in the replies of the latest turn.\n${latestTurnEntries(whole)}`, screen);
      }
    };
    if (this.fullscreen) {
      await this.inExpandedView(count);
      return;
    }
    await count(PLAIN_VIEW);
  }

  async close(): Promise<void> {
    if (!this.left) await this.leave('The scenario');
  }

  async quitDuringTurn(): Promise<void> {
    await this.requireRunning('the user quit it');
    const screen = await this.read();
    if (showsQuestion(screen) || showsApproval(screen)) {
      throw this.failure(
        'restartDuringTurn() cannot quit the terminal UI while an approval or a question is pending: Ctrl+D there answers it instead of arming the exit, and /exit waits for an idle product. Answer it first.',
        screen,
      );
    }
    this.write(KEYS.quit);
    await until('the terminal UI to ask for Ctrl+D again', async () => ((await this.read()).text.includes(QUIT_AGAIN) ? true : undefined), { timeoutMs: TIMEOUTS.wait });
    this.write(KEYS.quit);
    await this.waitForExit('Ctrl+D was pressed twice');
  }

  private async requireRunning(before: string): Promise<void> {
    const code = this.exitCode();
    if (code === undefined) return;
    const reason = code === 'unreported' ? MISSING_EXIT_MARKER : `The CLI exited before ${before}.`;
    throw new Error(`${reason}\n${await this.describe()}`);
  }

  private async pressInterrupt(): Promise<void> {
    const { selected } = this;
    if (selected !== undefined) {
      this.write(KEYS.left);
      await this.wait('the input box to drop its selection, which Ctrl+C would copy to the system clipboard', async () =>
        (await this.highlighted(selected.y, selected.from, selected.to) ?? '') === '' ? true : undefined,
      );
      this.selected = undefined;
    }
    this.write(KEYS.interrupt);
  }

  private async idleToLeave(who: string): Promise<void> {
    await this.requireRunning(`${who} closed it`);
    const screen = await this.read();
    if (!this.turnOver(screen)) {
      throw this.failure(`${who} left while a turn was running or an approval was pending; end the turn with waitIdle() first.`, screen);
    }
  }

  private async leave(who: string): Promise<void> {
    await this.idleToLeave(who);
    await this.pressInterrupt();
    this.write(paste('/exit'));
    this.write(KEYS.enter);
    await this.waitForExit('/exit');
  }

  private async waitForExit(action: string): Promise<void> {
    try {
      await until(`the CLI to exit after ${action}`, () => this.exitCode() !== undefined, { timeoutMs: TIMEOUTS.wait });
      await until('the pseudo-terminal to close', () => this.released, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`The CLI did not exit cleanly after ${action}.\n${await this.describe()}`, { cause });
    }
    const code = this.exitCode();
    if (code === 'unreported') throw new Error(`${MISSING_EXIT_MARKER} The test requested exit by ${action}.\n${await this.describe()}`);
    if (code !== 0) throw new Error(`The CLI exited with status ${String(code)}.\n${await this.describe()}`);
    this.resumeCommand = printedResumeCommand(await this.read());
    this.left = true;
  }

  async kill(): Promise<void> {
    if (this.released) return;
    if (!this.closed) killTerminal(this.pty);
    try {
      await until('the pseudo-terminal to close', () => this.released, { timeoutMs: TIMEOUTS.wait });
    } catch {
      this.notes = `${this.notes}The pseudo-terminal did not close after it was killed.\n`;
    }
  }

  processId(): number | undefined {
    return this.closed ? undefined : this.pty.pid;
  }

  networkViolations(): Promise<readonly string[]> {
    return readNetworkViolations(this.networkLog, 'The CLI in a pseudo-terminal');
  }

  async frame(): Promise<Frame> {
    const { viewport } = await this.read();
    const rows = viewport.map((row) => row.trimEnd());
    return { kind: 'text', text: rows.slice(0, rows.findLastIndex((row) => row !== '') + 1).join('\n') };
  }

  mark(label: string): Promise<void> {
    this.cast?.mark(label);
    return Promise.resolve();
  }

  async recordings(): Promise<readonly Recording[]> {
    const { cast } = this;
    if (cast === undefined) return [];
    await cast.save(this.castFile);
    return [{ name: basename(this.castFile), path: this.castFile, contentType: REPLAY_TYPES.cast, startedAt: cast.startedAt }];
  }

  async diagnostics(): Promise<readonly Diagnostic[]> {
    const screen = await this.read();
    return [
      { name: 'tui-screen', body: screen.text },
      ...(this.startup ? [{ name: 'tui-startup', body: await this.startup.describe() }] : []),
      { name: 'tui-output', body: JSON.stringify(this.output.slice(-RAW_OUTPUT_TAIL)).replaceAll('\\n', '\\n\n') },
      {
        name: 'tui-session',
        body: [
          `exit status: ${this.exitDescription()}`,
          `recent input: ${JSON.stringify(this.inputs)}`,
          `driver notes:\n${this.notes === '' ? '(none)' : this.notes}`,
        ].join('\n'),
      },
    ];
  }

  private async expectGroupedTool(expectation: ToolExpectation): Promise<void> {
    const wanted = describeTool(expectation);
    await this.inExpandedView(async (view) => {
      const shows = (screen: Screen): boolean => showsGroupedTool(screen, expectation, this.steered, view.isGroup) || showsTool(screen, expectation, this.steered);
      const steered = expectation.name === 'TaskOutput' ? this.steered : [];
      const wholeTurn = (shown: Screen): Promise<Screen> => view.whole(shown, (page) => showsTurnStart(page, steered));
      const settled = await this.settleConversation(
        `the tool ${wanted}`,
        (screen) => {
          if (expectation.status === 'running' && this.turnOver(screen)) return undefined;
          if (shows(screen)) return 'card' as const;
          return showsApproval(screen) && expectation.status === 'running' ? ('approval' as const) : undefined;
        },
        expectation.status === 'running' ? undefined : async (shown) => (shows(await wholeTurn(shown)) ? ('card' as const) : undefined),
      );
      if ('found' in settled && settled.found === 'approval') {
        throw this.failure(`expectTool() cannot find a running command while an approval is pending; answer it with approve() or reject() first.`, await this.read());
      }
      if ('found' in settled) return;
      const whole = expectation.status === 'running' ? settled.over : await wholeTurn(settled.over);
      if (expectation.status !== 'running' && shows(whole)) return;
      const unnamed =
        expectation.name === 'AskUserQuestion' && dismissedQuestions(whole) > 0
          ? '\nThe terminal UI shows a dismissed question only as dismissed, without the question, so expectTool() cannot find it there.'
          : '';
      throw this.failure(`expectTool() did not find ${wanted}. The turn ended and it shows:\n${latestTurnEntries(whole)}${unnamed}`, settled.over);
    });
  }

  private async inExpandedView<T>(use: (view: ReadingView) => Promise<T>): Promise<T> {
    const collapsed = await this.read();
    const settledBefore = this.turnOver(collapsed);
    const marked = new Set(markedHeads(collapsed));
    let markedWhole = false;
    let unfolded = false;
    const view: ReadingView = {
      isGroup: expandedGroup(marked),
      whole: async (shown, reached) => {
        if (reached(shown) && settledBefore) return shown;
        if (!markedWhole) {
          await this.toggleDetails('the tool calls to fold for a look at the whole transcript', shown, view.isGroup);
          unfolded = false;
          for (const head of markedHeads(await this.readAcrossPages(await this.read(), reached))) marked.add(head);
          markedWhole = true;
          await this.toggleDetails('the folded tool calls to unfold again', await this.read());
          unfolded = true;
        }
        return this.readAcrossPages(await this.read(), reached);
      },
    };
    await this.toggleDetails('the folded tool calls to unfold', collapsed);
    unfolded = true;
    const folded = async (): Promise<void> => {
      if (unfolded) await this.toggleDetails('the tool calls to fold again', await this.read(), view.isGroup);
    };
    let result: T;
    try {
      result = await use(view);
    } catch (error) {
      try {
        await folded();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'The action failed and tool details could not be folded again.', { cause: cleanup });
      }
      throw error;
    }
    await folded();
    return result;
  }

  private async toggleDetails(label: string, shown: Screen, folding?: IsGroup): Promise<void> {
    const idle = this.turnOver(shown);
    if (folding && !idle && blocksOf(shown).some(folding)) {
      this.write(KEYS.toggleDetails);
      await this.wait(label, screen => toolGroupsFolded(screen, folding) ? true : undefined);
      return;
    }
    await this.pressAndSettle(KEYS.toggleDetails, label, shown, (screen) => rowsAfterLatestUserMessage(screen).join('\n'), idle);
  }

  private renderProgress(): number {
    return process.platform === 'win32' ? this.received : this.frames;
  }

  private async pressAndSettle(key: string, label: string, shown: Screen, rowsOf: (screen: Screen) => string, idle: boolean): Promise<Screen | undefined> {
    if (idle && composerText(shown) === '') return this.pressBeforeBarrier(key, label, shown, rowsOf);
    const before = rowsOf(shown);
    const beforePress = this.renderProgress();
    this.write(key);
    let quiet: string | undefined;
    const outcome = await this.wait(label, (screen) => {
      const rows = rowsOf(screen);
      if (rows !== before) return { screen };
      if (this.renderProgress() <= beforePress) return undefined;
      if (quiet === rows) return { unchanged: true } as const;
      quiet = rows;
      return undefined;
    });
    return 'screen' in outcome ? outcome.screen : undefined;
  }

  private async pressBeforeBarrier(key: string, label: string, shown: Screen, rowsOf: (screen: Screen) => string): Promise<Screen | undefined> {
    const before = rowsOf(shown);
    this.write(key);
    this.write(INPUT_BARRIER);
    const asked = (screen: Screen): boolean => showsApproval(screen) || showsQuestion(screen);
    const typed = await this.wait(`${label}: the input box to show the typed ${JSON.stringify(INPUT_BARRIER)} after the key`, (screen) =>
      asked(screen) ? 'asked' : composerText(screen) === INPUT_BARRIER ? 'typed' : undefined,
    );
    if (typed === 'typed') this.write(KEYS.backspace);
    const emptied = typed === 'asked' ? undefined : await this.wait(`${label}: the input box to empty again`, (screen) => (asked(screen) || composerText(screen) === '' ? screen : undefined));
    const answered = emptied !== undefined && !asked(emptied) ? emptied : await this.passDialog(label);
    return rowsOf(answered) === before ? undefined : answered;
  }

  private async passDialog(label: string): Promise<Screen> {
    this.barrierLeft = true;
    const first = await this.wait(`${label}: the dialog that opened meanwhile to point at a choice`, dialogChoice);
    this.write(KEYS.down);
    await this.wait(`${label}: the dialog that opened meanwhile to point at another choice after the key`, (screen) => {
      const choice = dialogChoice(screen);
      return choice !== undefined && choice !== first ? true : undefined;
    });
    this.write(KEYS.up);
    return this.wait(`${label}: the dialog that opened meanwhile to point at ${JSON.stringify(first)} again`, (screen) => (dialogChoice(screen) === first ? screen : undefined));
  }

  async shownConversation(said: Said, main: readonly ModelRequest[], stoppedBeforeRequest?: readonly boolean[]): Promise<ShownConversation> {
    let pages = 0;
    let sawPrompt = false;
    const capture = (page: Screen) => withForegrounds(page, (x, y) => this.terminal.getBufferCell(x, y));
    const screen = capture(await this.read());
    const enough = (page: Screen): boolean => {
      if (showsConversationStart(page)) return true;
      // A long reply can fill every page in the usual sample with unmarked continuation lines.
      sawPrompt ||= showsTurnStart(page, []);
      return (pages += 1) > PAGES_COMPARED && sawPrompt;
    };
    const read = this.fullscreen ? await this.readAcrossPages(screen, enough, capture) : screen;
    const entries = shownEntries(read, said, main, this.prompted ? stoppedBeforeRequest : undefined);
    if (!showsConversationStart(read)) return { entries: entries.slice(1), whole: false };
    return { entries, whole: entries.filter(({ from }) => from === 'user').length < TURNS_SHOWN_AFTER_RESUME };
  }

  private async readAcrossPages(bottom: Screen, reached: (page: Screen) => boolean, capture?: (page: Screen) => Screen): Promise<Screen> {
    if (reached(bottom)) return bottom;
    const pages = [bottom];
    const backAtEnd = async (): Promise<void> => {
      this.write(KEYS.scrollToBottom);
      await this.wait('the transcript to scroll back to its end', (screen) => (screen.viewport.some((row) => row.includes(JUMP_TO_BOTTOM)) ? undefined : true));
    };
    try {
      for (let top = pages[0] ?? bottom; !reached(top); top = pages[0] ?? bottom) {
        if (pages.length > MAX_SCROLLED_PAGES) throw this.failure(`The transcript did not reach what the check needs within ${MAX_SCROLLED_PAGES} pages.`, bottom);
        const page = await this.pressAndSettle(KEYS.pageUp, 'the transcript to scroll up a page', top, (screen) => screen.transcript.join('\n'), true);
        if (page === undefined) break;
        pages.unshift(capture ? capture(page) : page);
      }
    } catch (error) {
      await backAtEnd().catch(() => undefined);
      throw error;
    }
    await backAtEnd();
    return { ...bottom, ...joinedTranscript(pages) };
  }

  private async missingGroupedRead(expectation: TargetedToolExpectation, wanted: string): Promise<Screen | undefined> {
    this.write(KEYS.toggleDetails);
    try {
      await this.wait('the grouped reads to list their files', (screen) => (groupedReads(screen).length > 0 ? true : undefined));
      const settled = await this.settleConversation(`the tool ${wanted} among the grouped reads`, (screen) =>
        showsGroupedRead(screen, expectation) ? true : undefined,
      );
      return 'over' in settled ? settled.over : undefined;
    } finally {
      this.write(KEYS.toggleDetails);
      await this.wait('the grouped reads to fold again', (screen) => (groupedReads(screen).length === 0 ? true : undefined));
    }
  }

  private async answerApproval(verb: string, choice: string | undefined, recorded: string): Promise<void> {
    const screen = await this.pendingApproval(verb);
    if (choice === undefined) {
      this.write(KEYS.escape);
    } else {
      await this.pointAtApprovalChoice(verb, choice, screen);
      this.write(KEYS.enter);
    }
    await this.wait(`the transcript to record "${recorded.trim()}"`, (current) =>
      this.appeared(screen, current, (shown) => statusLines(shown, recorded)) ? true : undefined,
    );
  }

  private async pointAtApprovalChoice(verb: string, choice: string, screen: Screen): Promise<void> {
    const rows = approvalChoices(screen);
    const target = rows.findIndex((row) => row.label === choice);
    if (target < 0) throw this.failure(`${verb} found no ${JSON.stringify(choice)} among the choices of the approval: ${rows.map((row) => JSON.stringify(row.label)).join(', ')}.`, screen);
    let at = rows.findIndex((row) => row.selected);
    while (at !== target) {
      const next = at + (target > at ? 1 : -1);
      this.write(target > at ? KEYS.down : KEYS.up);
      await this.wait(`the approval to point at ${JSON.stringify(rows[next]?.label)}`, (current) => (approvalChoices(current)[next]?.selected === true ? true : undefined));
      at = next;
    }
  }

  private async pendingApproval(verb: string): Promise<Screen> {
    const settled = await this.settleConversation('an approval request', (screen) => (showsApproval(screen) || showsQuestion(screen) ? screen : undefined));
    if ('over' in settled) throw this.failure(`${verb} found no approval: the turn ended without asking for one.`, settled.over);
    if (showsQuestion(settled.found)) throw this.failure(`${verb} found no approval: ${QUESTION_PENDING}.`, settled.found);
    if (showsPlanReview(settled.found)) throw this.failure(`${verb} found no approval: ${PLAN_REVIEW_PENDING}.`, settled.found);
    return settled.found;
  }

  private async pendingPlanReview(verb: string): Promise<PendingPlanReview> {
    const settled = await this.settleConversation('a plan review', (screen) => (showsApproval(screen) || showsQuestion(screen) ? screen : undefined));
    if ('over' in settled) throw this.failure(`${verb} found no plan review: the turn ended without asking for one.`, settled.over);
    if (showsQuestion(settled.found)) throw this.failure(`${verb} found no plan review: ${QUESTION_PENDING}.`, settled.found);
    if (!showsPlanReview(settled.found)) throw this.failure(`${verb} found no plan review: ${APPROVAL_PENDING}.`, settled.found);
    return { screen: settled.found, choices: planChoices(settled.found) };
  }

  private async pendingQuestion(verb: string): Promise<PendingQuestion> {
    const settled = await this.settleConversation('a question', (screen): PendingQuestion | 'approval' | undefined => {
      const dialog = questionDialog(screen);
      if (dialog?.focused === true) return { dialog, screen };
      return showsApproval(screen) ? 'approval' : undefined;
    });
    if ('over' in settled) throw this.failure(`${verb} found no question: the turn ended without asking one.`, settled.over);
    if (settled.found === 'approval') throw this.failure(`${verb} found no question: ${APPROVAL_PENDING}.`, await this.read());
    return settled.found;
  }

  private async singleChoiceQuestion(verb: string): Promise<PendingQuestion> {
    const pending = await this.pendingQuestion(verb);
    const { dialog, screen } = pending;
    if (dialog.questions !== 1) {
      throw this.failure(`${verb} answers one question at a time, but the model asked ${dialog.questions} at once; dismiss them with dismissQuestion().`, screen);
    }
    if (!dialog.singleChoice) {
      throw this.failure(`${verb} answers a question that takes one choice, but this one lets the user pick several.`, screen);
    }
    return pending;
  }

  private async submitAnswer(answer: string): Promise<void> {
    const screen = await this.wait(`the question to show ${JSON.stringify(answer)} for review`, (current) =>
      reviewShows(questionDialog(current), answer) ? current : undefined,
    );
    this.write(KEYS.enter);
    await this.wait(`the transcript to record the answer ${JSON.stringify(answer)}`, (current) =>
      this.appeared(screen, current, (shown) => collectedAnswers(shown, answer)) ? true : undefined,
    );
  }

  private async idleScreen(verb: string): Promise<Screen> {
    const screen = await this.read();
    if (!this.turnOver(screen)) throw this.failure(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.`, screen);
    return screen;
  }

  private async closeSidePanel(): Promise<void> {
    this.write(KEYS.escape);
    await this.wait('the side panel to close and the input box to come back', (current) =>
      sidePanel(current) === undefined && current.input === 'editor' ? true : undefined,
    );
  }

  private switchNotice(label: string, before: Screen): Promise<string> {
    return this.wait(label, (current) =>
      current.input === 'editor' && this.appeared(before, current, (shown) => switchNotices(shown).length) ? switchNotices(this.since(before, current)).at(-1) : undefined,
    );
  }

  private assertTurnRunning(verb: string, screen: Screen): void {
    if (showsQuestion(screen)) throw this.failure(`${verb} cannot send a message: ${QUESTION_PENDING}.`, screen);
    if (showsApproval(screen)) {
      throw this.failure(`${verb} cannot send a message while an approval is pending; answer it with approve() or reject() first.`, screen);
    }
    if (this.turnOver(screen)) throw this.failure(`${verb} needs a running turn, but the product is idle.`, screen);
  }

  private turnOver(screen: Screen): boolean {
    this.trackQueued(screen);
    if (screen.input !== 'editor' || showsActivity(screen) || queuedMessages(screen).length > 0 || scheduledCompaction(screen) !== undefined) return false;
    if (this.queued.length > 0) return false;
    if (this.turn === undefined) return true;
    const { since } = this.turn;
    return (
      screen.status.some((line) => line.startsWith(TURN_COMPLETED)) ||
      this.appeared(since, screen, (shown) => statusLines(shown, TURN_STOPPED)) ||
      this.appeared(since, screen, (shown) => statusLines(shown, TURN_FAILED)) ||
      promptBlockedSince(since.transcript, screen.transcript) ||
      GOAL_TURN_CANCELLED.some((line) => this.appeared(since, screen, (shown) => statusLines(shown, line)))
    );
  }

  private trackQueued(screen: Screen): void {
    this.queued = this.queued.filter((message) => !this.sentMessage(message.since, screen, message.text));
  }

  private unsentQueued(screen: Screen): string[] {
    this.trackQueued(screen);
    return this.queued.map((message) => message.text);
  }

  private since(before: Screen, now: Screen): Screen {
    return this.fullscreen ? { ...now, transcript: rowsSince(scrolledTranscript(before), scrolledTranscript(now)) } : now;
  }

  private appeared(before: Screen, now: Screen, count: (screen: Screen) => number): boolean {
    if (!this.fullscreen) return count(now) > count(before);
    return count(this.since(before, now)) > count({ ...before, transcript: [] });
  }

  private sentMessage(before: Screen, now: Screen, text: string): boolean {
    if (this.appeared(before, now, (shown) => userMessages(shown, text))) return true;
    if (!this.fullscreen) return false;
    return pinnedProvesSent(pinnedMessage(now), latestUserMessage(before), text);
  }

  private settle<T>(label: string, evidence: (screen: Screen) => T | undefined): Promise<Settled<T>> {
    let quiet: string | undefined;
    return this.wait<Settled<T>>(label, (screen) => {
      const found = evidence(screen);
      if (found !== undefined) return { found };
      if (!this.turnOver(screen)) {
        quiet = undefined;
        return undefined;
      }
      if (quiet === screen.text) return { over: screen };
      quiet = screen.text;
      return undefined;
    });
  }

  private async settleConversation<T>(label: string, evidence: (screen: Screen) => T | undefined, search?: (shown: Screen) => Promise<T | undefined>): Promise<Settled<T>> {
    for (;;) {
      const settled = await this.settle(label, evidence);
      if ('found' in settled) return settled;
      const work = backgroundWork(settled.over);
      if (work === undefined) return settled;
      const found = await search?.(settled.over);
      if (found !== undefined) return { found };
      await this.wait(`${label} while ${work}`, (screen) => (!this.turnOver(screen) || backgroundWork(screen) !== work ? true : undefined));
    }
  }

  private async wait<T>(label: string, check: (screen: Screen) => T | undefined): Promise<T> {
    let outcome: { readonly value: T } | { readonly halted: string };
    try {
      outcome = await until(
        label,
        async () => {
          const screen = await this.read();
          const code = this.exitCode();
          if (code === 'unreported') return { halted: MISSING_EXIT_MARKER };
          const value = check(screen);
          if (value !== undefined) return { value };
          if (screen.height >= SCROLLBACK_LINES + ROWS) {
            return { halted: `The transcript outgrew the ${SCROLLBACK_LINES} lines the virtual terminal keeps, so evidence counted from the screen is no longer reliable.` };
          }
          return code === undefined ? undefined : { halted: 'The CLI exited.' };
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${reason}\n${await this.describe()}`, { cause });
    }
    if ('halted' in outcome) throw new Error(`${outcome.halted} The test was waiting for ${label}.\n${await this.describe()}`);
    return outcome.value;
  }

  private viewportWithoutSuggestion(): readonly string[] {
    const viewport = this.terminal.getViewport();
    const box = composerBox({ viewport });
    if (box?.rows.length !== 1 || (box.rows[0] ?? '') === '') return viewport;
    const { fgMode, bold } = this.terminal.getCell(box.left + 1, box.top);
    if (fgMode === 0 || bold) return viewport;
    return viewport.with(box.top, sliceColumns(viewport[box.top] ?? '', 0, box.left));
  }

  private async readViewport(): Promise<readonly string[]> {
    await this.terminal.flush();
    const viewport = this.viewportWithoutSuggestion();
    return this.fullscreen ? viewport.map((row) => withoutScrollbar(row, TERMINAL_SIZES[this.size].columns)) : viewport;
  }

  private async read(): Promise<Screen> {
    const screen = await this.readScreen();
    if (!this.barrierLeft || screen.input !== 'editor') return screen;
    this.barrierLeft = false;
    if (composerText(screen) !== INPUT_BARRIER) return screen;
    this.write(KEYS.backspace);
    const after = await until(
      `the input box to drop the ${JSON.stringify(INPUT_BARRIER)} the driver typed before a dialog opened`,
      async () => {
        const current = await this.readScreen();
        return current.input !== 'editor' || composerText(current) === '' ? current : undefined;
      },
      { timeoutMs: TIMEOUTS.server },
    );
    this.barrierLeft = after.input !== 'editor';
    return after;
  }

  private async readScreen(): Promise<Screen> {
    await this.terminal.flush();
    const rows = this.terminal.getScrollBuffer();
    const viewport = this.viewportWithoutSuggestion();
    if (!this.fullscreen) return screenOf(rows, viewport);
    const { columns } = TERMINAL_SIZES[this.size];
    return screenOf(rows.map((row) => withoutScrollbar(row, columns)), viewport.map((row) => withoutScrollbar(row, columns)));
  }

  private async readPainted(): Promise<Screen> {
    const first = await this.read();
    if (first.input !== 'none' || this.exitCode() !== undefined) return first;
    let previous: string | undefined;
    let quiet = false;
    return this.wait('the terminal to finish painting the screen', (current) => {
      if (current.input !== 'none') return current;
      const blank = current.viewport.every((line) => line.trim() === '');
      if (!blank && quiet && current.text === previous) return current;
      quiet = !blank && current.text === previous;
      previous = current.text;
      return undefined;
    });
  }

  private assertKeyboard(): void {
    if (!this.kitty) return;
    if (this.keyboardProblem !== undefined) throw new Error(this.keyboardProblem);
    if ((this.keyboardFlags & KITTY_DISAMBIGUATE) === 0 || this.modifyOtherKeys) {
      const fallback = this.modifyOtherKeys ? ' and fell back to modifyOtherKeys' : '';
      throw new Error(`The CLI did not use the Kitty keyboard protocol in a terminal that offers it (flags ${this.keyboardFlags})${fallback}.`);
    }
  }

  private followNotifications(text: string): void {
    const scanned = this.bellTail + text;
    for (const match of scanned.matchAll(WINDOW_TITLE)) this.windowTitle = match[1];
    const plain = scanned.replaceAll(CONTROL_STRING, '');
    for (const match of plain.matchAll(FOCUS_REPORTING)) this.reportsFocus = match[1] === 'h';
    for (const match of plain.matchAll(MOUSE_REPORTING)) this.reportsMouse = match[1] === 'h';
    const open = plain.search(OPEN_CONTROL_STRING);
    const done = open < 0 ? plain : plain.slice(0, open);
    this.bells += done.split('\x07').length - 1;
    this.bellTail = open < 0 ? '' : plain.slice(open);
  }

  private followKeyboard(text: string): void {
    const scanned = this.keyboardTail + text;
    let consumed = 0;
    for (const match of scanned.matchAll(KITTY_KEYBOARD)) {
      consumed = match.index + match[0].length;
      const [, kind, first = '', second = ''] = match;
      const value = first === '' ? undefined : Number(first);
      if (kind === '?') {
        if (this.exitCode() === undefined && !this.closed) this.pty.write(`\x1b[?${this.keyboardFlags}u`);
      } else if (kind === '>') {
        this.keyboardStack.push(this.keyboardFlags);
        this.keyboardFlags = value ?? 0;
      } else if (kind === '<') {
        for (let count = value ?? 1; count > 0; count -= 1) {
          const popped = this.keyboardStack.pop();
          if (popped === undefined) this.keyboardProblem ??= 'The CLI popped more Kitty keyboard levels than it had pushed.';
          this.keyboardFlags = popped ?? 0;
        }
      } else {
        const mode = second === '' ? 1 : Number(second);
        const flags = value ?? 0;
        this.keyboardFlags = mode === 1 ? flags : mode === 2 ? this.keyboardFlags | flags : this.keyboardFlags & ~flags;
      }
      if ((this.keyboardFlags & ~KITTY_EMULATED_FLAGS) !== 0) {
        this.keyboardProblem ??= `The CLI asked for Kitty keyboard flags ${this.keyboardFlags}; the driver emulates only flags 1, 2 and 4.`;
      }
    }
    for (const match of scanned.matchAll(MODIFY_OTHER_KEYS)) {
      consumed = Math.max(consumed, match.index + match[0].length);
      this.modifyOtherKeys = match[1] !== undefined && match[1] !== '' && match[1] !== '0';
    }
    const pending = scanned.lastIndexOf('\x1b');
    this.keyboardTail = pending >= consumed && scanned.length - pending < KITTY_SEQUENCE_LONGEST ? scanned.slice(pending) : '';
  }

  private encode(input: string): string {
    if (!this.kitty) return input;
    if (this.keyboardProblem !== undefined) throw new Error(this.keyboardProblem);
    const release = KITTY_LEGACY_RELEASES[input];
    if (release !== undefined) return (this.keyboardFlags & KITTY_EVENT_TYPES) === 0 ? input : `${input}${release}`;
    const key = KITTY_KEYS[input];
    if (key === undefined || (this.keyboardFlags & KITTY_DISAMBIGUATE) === 0) return input;
    const press = key.modifiers === 1 ? `\x1b[${key.code}u` : `\x1b[${key.code};${key.modifiers}u`;
    return (this.keyboardFlags & KITTY_EVENT_TYPES) === 0 ? press : `${press}\x1b[${key.code};${key.modifiers}:3u`;
  }

  private followRetries(text: string): void {
    const scanned = this.retryTail + text.replace(VT_CONTROL, '');
    for (const match of scanned.matchAll(TUI_RETRYING_ALL)) if (this.retryNotices.at(-1) !== match[0]) this.retryNotices.push(match[0]);
    this.retryTail = scanned.slice(-RETRY_TAIL);
  }

  private countFrames(text: string): void {
    const scanned = this.frameTail + text;
    this.frames += scanned.split(FRAME_END).length - 1;
    this.frameTail = scanned.slice(-(FRAME_END.length - 1));
  }

  private countFullRedraws(text: string): void {
    const scanned = this.redrawTail + text;
    this.fullRedraws += scanned.split(FULL_REDRAW).length - 1;
    this.redrawTail = scanned.slice(-(FULL_REDRAW.length - 1));
  }

  private show(text: string): void {
    const arrived = this.unshown + text;
    const begin = arrived.lastIndexOf(BEGIN_FRAME);
    const framed =
      begin > arrived.lastIndexOf(END_FRAME) ? begin : Math.min(arrived.length - unfinishedBeginning(arrived), unrepaintedClear(arrived));
    const whole = this.exitCode() === undefined ? framed : arrived.length;
    const shown = arrived.slice(0, whole);
    const scanned = this.clearTail + shown;
    this.screenClears += scanned.split(CLEAR_SCREEN).length - 1;
    this.clearTail = scanned.slice(-(CLEAR_SCREEN.length - 1));
    this.terminal.write(shown);
    this.unshown = arrived.slice(whole);
  }

  private write(input: string): void {
    this.inputs.push(input.slice(-200));
    if (this.inputs.length > RECENT_INPUTS) this.inputs.shift();
    const encoded = this.encode(input);
    this.cast?.input(encoded);
    this.pty.write(encoded);
  }

  private exitCode(): number | 'unreported' | undefined {
    if (this.exitStatus === undefined) return this.ptyExit;
    const code = this.exitStatus.exec(this.output)?.[1];
    if (code !== undefined) return Number(code);
    return this.released ? 'unreported' : undefined;
  }

  private exitDescription(): string {
    const code = this.exitCode();
    if (code === 'unreported') return `unknown (launcher exit ${this.ptyExit}, missing CLI exit marker)`;
    if (this.closed && !this.released) return 'terminal closed, final output pending';
    if (code === undefined) return 'still running';
    return this.exitStatus === undefined ? String(code) : `${code} (launcher exit ${this.ptyExit ?? 'pending'})`;
  }

  private failure(message: string, screen: Screen): Error {
    return new Error(`${message}\nScreen:\n${screen.viewport.join('\n').trimEnd()}`);
  }

  private async describe(): Promise<string> {
    const screen = await this.read();
    const unsent = this.unsentQueued(screen);
    return [
      `Screen:\n${screen.viewport.join('\n').trimEnd()}`,
      `Recent input: ${JSON.stringify(this.inputs)}`,
      `Exit status: ${this.exitDescription()}`,
      ...(unsent.length === 0 ? [] : [`Queued but not yet in the transcript as a user message: ${JSON.stringify(unsent)}`]),
    ].join('\n');
  }
}

interface StandInClipboard {
  readonly file: string;
  env(path: string): Readonly<Record<string, string>>;
}

const CLIPBOARD_READERS: Readonly<Partial<Record<NodeJS.Platform, { readonly command: string; readonly script: (file: string) => string; readonly env: Readonly<Record<string, string>> }>>> = {
  linux: {
    command: 'wl-paste',
    script: (file) =>
      [
        '#!/bin/sh',
        `clip=${quote(file)}`,
        '[ -s "$clip" ] || exit 1',
        'case "$*" in',
        "  *--list-types*) printf 'text/uri-list\\n' ;;",
        '  *text/uri-list*) cat "$clip" ;;',
        '  *) exit 1 ;;',
        'esac',
        '',
      ].join('\n'),
    env: { WAYLAND_DISPLAY: 'e2e-stand-in' },
  },
  darwin: {
    command: 'osascript',
    script: (file) =>
      ['#!/bin/sh', `clip=${quote(file)}`, 'case "$*" in', '  *NSPasteboard*) [ -s "$clip" ] && cat "$clip"; exit 0 ;;', 'esac', 'exec /usr/bin/osascript "$@"', ''].join('\n'),
    env: {},
  },
};

async function standInClipboard(root: string): Promise<StandInClipboard | undefined> {
  const reader = CLIPBOARD_READERS[process.platform];
  if (reader === undefined) return undefined;
  const bin = join(root, 'clipboard-bin');
  const file = join(root, 'clipboard.txt');
  await mkdir(bin, { recursive: true });
  await writeFile(file, '');
  await writeFile(join(bin, reader.command), reader.script(file), { mode: 0o755 });
  const { spawn } = await loadNodePty();
  await new Promise<void>((resolve) => {
    spawn(join(bin, reader.command), ['NSPasteboard'], { cwd: root }).onExit(() => resolve());
  });
  return { file, env: (path) => ({ ...reader.env, PATH: [bin, path].join(delimiter) }) };
}

export async function startTui({ home, reopen, variant, workspaceTrust, kimiAccount, mcpAuthorization, terminalLagMs, configuredModel, kimiCliMigration, secondTerminal, windowsConsole, windowsClipboard, args: given = [] }: SurfaceLaunch): Promise<SurfaceDriver<'tui'>> {
  const command = kimiCliCommand();
  if (!existsSync(command.entry)) {
    throw new Error(`The CLI entry ${command.entry} does not exist; build the CLI before running against its bundle.`);
  }
  const launch = secondTerminal === undefined ? (reopen?.launch ?? 1) : 'second-terminal';
  const networkLog = join(home.root, `tui-network-${launch}.log`);
  const launcher = join(home.root, `tui-launch-${launch}.sh`);
  const preloads = [...(command.imports ?? []), NETWORK_GUARD_PRELOAD.href, STALL_PRELOAD.href].flatMap((specifier) => ['--import', specifier]);
  const cliArgs = reopen === undefined ? given : reopenArgs(reopen);
  const args = [...preloads, command.entry, ...cliArgs];
  const { spawn } = await loadNodePty();
  const size = reopen?.state.size ?? 'normal';
  const env = productEnv(home, kimiAccount, {
    TERM: TERMINAL_NAME,
    TERM_PROGRAM: undefined,
    LC_TERMINAL: undefined,
    TMUX: undefined,
    TERMUX_VERSION: undefined,
    KIMI_CODE_TUI_FULL_SCREEN: variant === 'regular' ? '0' : undefined,
    KIMI_CODE_EXPERIMENTAL_TUI_DOM: variant === 'dom' ? '1' : undefined,
    ...(workspaceTrust === undefined ? {} : { KIMI_CODE_TRUST_WORKSPACE: undefined }),
  });
  const clipboard = await standInClipboard(home.root);
  if (clipboard !== undefined) Object.assign(env, clipboard.env(env['PATH'] ?? ''));
  const browser = kimiAccount === undefined && mcpAuthorization === undefined ? undefined : await standInBrowser(home.root);
  if (browser !== undefined) Object.assign(env, browser.env(env));
  const options = {
    name: TERMINAL_NAME,
    cols: TERMINAL_SIZES[size].columns,
    rows: TERMINAL_SIZES[size].rows,
    cwd: home.workspace,
    env: { ...env, ...command.env, ...networkGuardEnv(networkLog, offlineStubs()), ...stallWatchEnv(home.root, 'terminal') },
  };
  const cast = recordMode() === 'off' ? undefined : new CastRecorder({ cols: options.cols, rows: options.rows, type: TERMINAL_NAME });
  let exitMarker: string | undefined;
  let startup: WindowsStartup | undefined;
  let pty: IPty;
  if (process.platform === 'win32') {
    if (windowsConsole || windowsClipboard) {
      exitMarker = `WIN_EXIT_${randomUUID()}=`;
      const typed = windowsConsole ? typedCommand(process.env['E2E_TYPED_COMMAND'], preloads.filter((part) => part !== '--import'), options.env['NODE_OPTIONS']) : undefined;
      const probe = await windowsLauncher(home, typed === undefined ? args : cliArgs, exitMarker, { image: windowsClipboard, readsConsole: windowsConsole === true, typed });
      startup = probe.startup;
      pty = spawn('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', probe.file], options);
    } else {
      pty = spawn(process.execPath, args, options);
    }
  } else {
    exitMarker = `E2E_CLI_EXIT_${randomUUID()}=`;
    await writeFile(launcher, [[process.execPath, ...args].map(quote).join(' '), `printf '\\n${exitMarker}%s\\n' "$?"`, 'stty -a', ''].join('\n'));
    pty = spawn('/bin/sh', [launcher], options);
  }
  const flagged = modelFlag(cliArgs);
  const models = [...(reopen?.state.models ?? []), ...(flagged === undefined ? [] : [flagged]), ...(configuredModel === undefined ? [] : [configuredModel])];
  const driver = new TuiDriver(pty, networkLog, exitMarker, { workspace: home.workspace, lastPrompt: reopen?.lastPrompt, size, kitty: variant === 'kitty-keyboard', fullscreen: variant !== 'regular', floatingMenu: variant === 'dom', models, clipboard: clipboard?.file, account: kimiAccount, browser, terminalLagMs, cast, castFile: join(home.root, secondTerminal ? SECOND_TERMINAL_CAST : `tui-${launch}.cast`) }, startup);
  try {
    await driver.ready(reopen === undefined ? workspaceTrust : undefined, typeof reopen?.relaunch === 'object' ? reopen.relaunch : undefined, reopen === undefined ? kimiCliMigration : undefined);
  } catch (error) {
    const diagnostics = await driver.diagnostics();
    await driver.kill();
    const timeline = diagnostics.find(item => item.name === 'tui-startup');
    const message = timeline && 'body' in timeline ? `${error instanceof Error ? error.message : String(error)}\n${timeline.body}` : undefined;
    throw new StartupFailure(error, diagnostics, message, await driver.recordings());
  }
  return driver;
}
