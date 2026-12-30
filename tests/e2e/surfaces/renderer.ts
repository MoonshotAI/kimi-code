import { existsSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';

import { usingClipboard } from './clipboard';
import { dropFile } from './drop-file';
import { Notices, type NoticeWindows } from './notices';
import type { PageObserver } from './page-observer';
import { TIMEOUTS, until, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS } from '@moonshot-ai/testkit/model';
import type { FrameLocator, Locator, Page } from '@playwright/test';

import { describeUsage, figureMatches, usageMismatch, type ShownUsage } from '../support/context-usage';
import { mostlyColored } from '../support/pasted-image';
import { clockTime, sentAtMatches, showsClockTime } from '../support/sent-time';
import type { FirstSendObserver } from '../support/first-send';
import type { DriverEvidence } from '../support/record-data';
import {
  APPROVAL_PENDING,
  APPROVAL_SUBAGENT,
  PLAN_REVIEW_PENDING,
  describeApproval,
  describeTodos,
  describeTool,
  firstPromptOf,
  namesFile,
  PERMISSION_MODE_NAMES,
  QUESTION_PENDING,
  UnexpectedTranscriptText,
  waitOutcome,
  wantedOutput,
  changedLinesOf,
  describeChanges,
  missingChanges,
  wrongSubagent,
  type ApprovalExpectation,
  type Control,
  type ChangedLines,
  type SessionBadge,
  type SessionListView,
  type SubagentConversation,
  type SubagentExpectation,
  type SwarmMemberStatus,
  type SwarmModeState,
  type UiExtensionsState,
  type TakeOverAnswer,
  type TaskExpectation,
  type TaskPanelExpectation,
  type WaitExpectation,
  type WaitOutcome,
  type TaskStatus,
  type TerminalCloseAnswer,
  type PageDialogAnswerer, type SitePermissionSetting,
  type TodoItem,
  type ApprovalToolName,
  type ApproveOptions,
  type DriverActionsOn,
  type KimiAccount,
  type KimiSignIn,
  type SignInEnding,
  type PermissionMode,
  type GoalAction,
  type GoalControl,
  type GoalState,
  type InstallPluginOptions,
  type PictureColor,
  type PlanModeState,
  type WorktreeRecovery,
  type DialogPicture,
  type ProjectFileRow,
  type ProjectRole,
  type ProjectSettings,
  type ProjectDeletion,
  type RoleChange,
  type ProjectWorktreeRow,
  type ScriptReview,
  type InterfaceLanguage,
  type ThreadAnswerPlace,
  type ThreadExpectation,
  type ThreadStatus,
  type ToolExpectation,
  type ToolName,
  type ToolStatus,
  type CustomProvider,
  type ProviderEdit,
  type FeedbackOptions,
  type FileChange,
  type ChangesBaseAnswer,
  type ChangesCommentLines,
  type ChangesCommentPlace,
  type ClickBeforeTyping,
  type ChangesFreshness,
  type ChangesScope,
  type ChangesWidth,
  type GitChanges,
  type GitFileStatus,
  type ReplyFeedback,
  type ReplyFeedbackReason,
  type ReplyRating,
  type TurnChanges,
} from '../support/verbs';
import { mismatch, observe, ObservedMismatch, sameRows } from './observation';
import { MissingPlugin, PLUGIN_ROW, PLUGIN_ROW_NAME, readPlugins, type PluginView } from './plugin-list';
import { press, reach } from './reach';
import { terminalPrompt, waitForTerminalEcho } from './terminal-echo';
import { visibleTexts } from './visible-text';
import { type SessionRowReading, type SessionTarget, waitForSessionBadge, waitForSessionTitles, waitForSidebarSessions } from './session-list';

const REJECTION_NOTICE = 'was not run because the user rejected the approval request';
const TOOL_LABELS: Readonly<Record<Exclude<ToolName, 'AskUserQuestion'>, string>> = { Read: 'Read', Edit: 'Edit', Write: 'Write', Bash: 'Run', TaskOutput: 'Read Task Output' };
const WAIT_SHOWS: { readonly [O in WaitOutcome]: RegExp } = {
  finished: /^output_status: completed\b/,
  interrupted: /^output_status: interrupted\b/,
  'timed out': /^output_status: timed_out\b/,
};
const OUTPUT_PANEL = 'Output';
const PANEL_BODY = 'xpath=ancestor::*[2]/following-sibling::*[1]';
const INTERRUPT = /^(?:Interrupt|Press Esc again to interrupt)$/;
const SHOWN = ':not([inert], [inert] *)';
const MENTION_NAME = '.mention-name';
const MENTION_FOLDER = '.mention-meta';
const MENTION_SEARCHING = '.mention-searching';
const LIST = '[role="list"]';
const MEDIA_RAIL = 'Media rail';
const REPLY_LIST = `${LIST}:not([aria-label="${MEDIA_RAIL}"])`;
const LOAD_EARLIER = 'Load earlier messages';
const LOADING_EARLIER = 'Loading earlier messages…';
const LATEST_MESSAGES = 'Jump to latest message';
const SCROLLER = '.chat-scroll';
const WHEEL_GUTTER_PX = 6;
const REVEAL_MS = 5_000;
const WHEEL_HEIGHT = 0.25;
const WHEEL_UP_STEP = 3;
const WHEEL_DOWN_STEP = 0.8;
const ROW = '[role="listitem"]';
const STATE = '[role="status"]';
const MENU_BUTTON = 'button[aria-haspopup="menu"]';
const TO_BACKGROUND = 'To background';
const SESSION_ID = 'data-session-id';
const SESSION_TITLE = '.t';
const SESSION_UNTITLED = 'untitled';
const UNREAD_MARK = 'session-unread';
const SESSION_BUSY = 'Loading';
const PROJECT_ID = 'data-ws-id';
const REMOVE_PROJECT = 'Remove project';
const NEW_PROJECT = 'New Project';
const NEW_PROJECT_DIALOG = 'New project';
const ADD_FOLDERS = 'Click to add folders you can read and write';
const ADD_PROJECT_DIALOG = 'Add project';
const PROJECT_PATH = 'Path or folder search';
const ADD_ONE_FOLDER = 'Add folder (1)';
const LOADING_FOLDERS = 'Loading directories…';
const SESSION_BADGE_LABELS = { approval: 'Approve', question: 'Answer' } as const;
const OPEN_SESSION = /\/sessions\/([^/?#]+)/;
const FORK_SESSION = 'Fork session';
const FORK_FROM_HERE = 'Fork from here';
const DELETE_SESSION = 'Delete session';
const PERMANENTLY_DELETE = 'Permanently delete';
const DETAIL_PANEL = 'Detail panel';
const PROJECT_LINE = '.act, .pm, .u-forward';
export const OUTSIDE_THREADS = ':not([data-thread-view] *)';
const THREAD_STATUS: Readonly<Record<string, ThreadStatus>> = {
  'Waiting on you': 'waiting on you',
  Working: 'working',
  Idle: 'idle',
  Done: 'done',
  'Couldn’t finish': 'failed',
  Stopped: 'stopped',
  Interrupted: 'interrupted',
  'Waiting to start': 'queued',
};
const STOP_TASK = 'stop';
const RENDERER_TASK_STATUS: { readonly [S in TaskStatus]: string } = { running: 'running', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const TASKS_PILL = /^(?:Bash|Background tasks)\b/;
const TASK_NAMES = '.tp-name';
const TASK_OUTPUT = '.bp-output-inner';
const TASK_OUTPUT_PLACEHOLDER = '.bp-empty';
const SUBAGENT_PILL = /^Background Agent\b/;
const SUBAGENT_CARDS = '.sg-card';
const OPEN_SUBAGENT = 'Open';
const SUBAGENT_PROMPT = '.agent-prompt, .agent-meta';
const SUBAGENT_CARD_TITLE = '.ag-title';
const BACKGROUND_WORK = / \d+ running$/;
const TODO_PILL = /^Progress \d+\/\d+$/;
const TODO_TITLES = '.dock-work-panel.panel-todos .tc-name';
const RUNNING_COUNT = /(\d+)\s*$/;
const BACKGROUND_NOTICE = /From background \((?:Agent|Bash)\)/;
const SETTINGS = 'Settings';
const DISCLOSURE = 'button[aria-expanded]';
const FOLDED = 'button[aria-expanded="false"]';
const MARKDOWN = 'p, h1, h2, h3, h4, h5, h6, ul, ol, pre, blockquote, table';
const BLOCK = `${ROW}${SHOWN}:not(:has(${LIST}))`;
const SILENT_ANNOUNCER = '[aria-live]:empty:not([aria-label])';
const REPLY = `:not(:has(${DISCLOSURE})):not(:has(${STATE}:not(${SILENT_ANNOUNCER}))):has(${MARKDOWN})`;
const SIDE_CHAT_REPLY = `:is(${MARKDOWN})${SHOWN}:not([role="combobox"] *)`;
const ON_A_CARD = `${SHOWN}:not(:is(${MARKDOWN}), :is(${MARKDOWN}) *)`;
const DESCRIBED_LINES = 80;
const NEW_SESSION = 'New Session';
const ENVIRONMENT = /^Environment:/;
const WORKTREE_SETTINGS = 'Worktrees';
const WORKTREE_ROW = '.manage-row';
const CREATED_WORKTREES = 'Created Worktrees';
const DELETE_WORKTREE = 'Delete Worktree';
const WORKTREES_LOADING = 'Loading Worktrees…';
const WORKTREES_LOAD_FAILED = 'Couldn’t load Worktrees.';
const WORKTREES_REFRESH = 'Refresh';
const WORKTREE_FAILED = 'Worktree creation failed';
const USE_LOCAL = 'Use Local Mode';
const WORKTREE_DRAFT = 'Environment: Worktree';
const WORKTREE_PENDING_TURN = /^(?:Creating Worktree|Worktree created|Switched to Local Mode)$/;
const NO_UNCOMMITTED_FILES = /There are no uncommitted (?:files|or unpushed changes)\./;
const UNRECOVERABLE = 'cannot be recovered after deletion.';
const ALSO_DELETE_BRANCH = /^Also delete (?:the )?local branch/;
const DELETION_FAILED = 'Deletion failed';
const ARCHIVED_SETTINGS = 'Archived';
const AGENT_SETTINGS = 'Agent & Sessions';
const GLOBAL_INSTRUCTIONS = 'Global AGENTS.md';
const SUBAGENT_MODELS = 'Available models';
const EXTENSIONS_ENTRY = 'Extensions';
const MARKETPLACE_TAB = 'Marketplace';
const INSTALLED_TAB = 'Installed';
const PLUGINS_TAB = 'Plugins';
const MCP_TAB = 'MCP';
const EXTENSIONS_PAGE = 'section.ext-page';
const INSTALL_PLUGIN = 'Install';
const PLUGIN_ENABLED = 'Enabled';
const PLUGIN_MORE_ACTIONS = 'More actions';
const UNINSTALL_PLUGIN = 'Uninstall';
const UNINSTALL_PLUGIN_MENU_ITEM = 'Uninstall plugin';
const UNINSTALL_PLUGIN_CONFIRM = 'Uninstall plugin';
const PLUGIN_ROW_MAIN = 'button.ext-item__main';
const PLUGIN_DETAILS = 'section.plugin-details';
const PLUGIN_CAPABILITY_GROUP = 'section.plugin-capabilities__group';
const PLUGIN_APP = 'li.ext-item';
const PLUGIN_APP_NAME = '.ext-item__name';
const CONNECT_PLUGIN_APP = 'Authorize';
const PLUGIN_APP_CONNECTED = 'Authorized';
const MCP_AUTH_CARD = '.mcp-auth-card';
const MCP_AUTH_URL = '.mcp-auth-url';
const OPEN_MCP_AUTHORIZATION = 'Open authorization page';
const MCP_AUTH_ENDINGS = ['No valid authorization link for', 'was cancelled.', 'did not finish.', 'expired.', 'could not connect to'];
const TURN_FILES = '.turn-files';
const ACTIVITY_RUN = '.activity-run';
const ACTIVITY_SUMMARY = '.ar-sum';
const SUMMARY_CLAUSES: Readonly<Partial<Record<Exclude<ToolName, 'AskUserQuestion'>, RegExp>>> = { Bash: /^Ran (\d+) commands?(?: \((\d+) failed\))?$/, Read: /^Read (\d+) files?(?: \((\d+) failed\))?$/, Edit: /^Made (\d+) edits?(?: \((\d+) failed\))?$/ };
const TURN_FILES_TITLE = '.tf-title';
const TURN_FILE = 'button.tf-file';
const TURN_FILE_STATS = '.tf-add, .tf-del';
const TURN_DIFF_TAB = 'Turn Diff';
const CHANGES_TAB = 'Changes';
const CHANGES_SHORTCUT = 'Control+Shift+G';
const CHANGES_COUNT = '.chdr-fc';
const CHANGES_FILE = '.cfc[data-path]';
const CHANGES_STATUS = '.cfc-stg';
const CHANGES_EXPAND = 'Expand';
const CHANGES_ADDED = '.cdl-row.is-add .cdl-code, .cdl-code.is-add';
const CHANGES_REMOVED = '.cdl-row.is-del .cdl-code, .cdl-code.is-del';
const CHANGES_CLEAN = 'Working tree clean';
const CHANGES_TOTALS = '.chdr-tot';
const CHANGES_SCOPE_BUTTON = '.chdr-scope';
const CHANGES_SCOPES: { readonly [S in ChangesScope]: string } = { uncommitted: 'Uncommitted', staged: 'Staged', unstaged: 'Unstaged', branch: 'Branch' };
const CHANGES_CONTEXT = '.cdl-row.is-context .cdl-code, .cdl-code.is-context.cdl-left';
const CHANGES_SPLIT_ROW = '.cdl-srow';
const CHANGES_UNIFIED_ROW = '.cdl-row';
const CHANGES_ROW = '.cdl-row, .cdl-srow';
const CHANGES_GAP = /^\d+ unchanged lines?$/;
const CHANGES_REFRESH = 'Refresh';
const CHANGES_REFRESHING = '.ctb-spin';
const CHANGES_REFRESHED = 'Changes refreshed';
const CHANGES_LIST = '.cp-list';
const CHANGES_NOTICE = '.cp-empty';
const CHANGES_LOADING = 'Loading diff…';
const CHANGES_CARD_GAP = 12;
const JUMP_TO_FILE = 'Jump to file';
const JUMP_LIST = '#changes-jump-list';
const CHANGES_OUTDATED = 'Could not update. These changes may be out of date.';
const COMMENT_ON_LINE = /^Comment on (?:deleted )?line \d+$/;
const COMMENT_BOX = '.ccb';
const COMMENT_RANGE = /(?:Lines|Old lines) \S+/;
const ADD_COMMENT = /^Comment/;
const COMMENT_PILL = '[data-quote-comment]';
const NUDGE_PX = 6;
const CHANGES_BASE_BUTTON = '.chdr-base';
const CHANGES_BASE_SEARCH = 'Search branches or type a ref';
const OPEN_FILE_IN_TAB = 'Open in a tab';
const COMMENTED_CODE = ':is(.cdl-row, .cdl-srow):has(+ .ccb) .cdl-code:not(.cdl-left)';
const COMMENT_LINE_GONE = 'This line is no longer in the diff. Your comment is kept.';
const CHANGES_TREE = 'File tree';
const CHANGES_BODY = '.cp-body';
const CHANGES_VIEW = '.cp';
const CHANGES_COMPACT_BELOW = 520;
const CHANGES_WIDE_FROM = 1000;
const FULL_WINDOW_FROM = 1440;
const COLLAPSE_SIDEBAR = 'Collapse sidebar';
const EXPAND_SIDEBAR = 'Expand sidebar';
const SESSION_SIDEBAR = 'aside.side';
const CHANGES_TREE_OVERLAY = '.cp-tree-frame.is-overlay';
const CHANGES_OPTIONS = 'Display options';
const CHANGES_OPTIONS_MENU = '.ctb-display-menu';
const CHANGES_LAYOUTS = /^Auto by width/;
const PICK_COMMIT = 'Commit…';
const COMMIT_CARD = '.ccm';
const COPY_COMMIT_SHA = 'Copy SHA';
const SHOW_FILE_TREE = 'Show file tree';
const WORD_WRAP = 'Word wrap';
const DETAIL_PANEL_DIVIDER = 'Resize preview panel width';
const EXPAND_DETAIL_PANEL = 'Expand panel';
const COLLAPSE_DETAIL_PANEL = 'Restore panel';
const GIT_BADGES: { readonly [S in GitFileStatus]: string } = { added: 'A', modified: 'M', deleted: 'D' };
const ARCHIVED_TITLE = 'Archived Sessions';
const ARCHIVED_ROW = '.archive-row';
const ARCHIVED_NAME = '.archive-name';
const ARCHIVED_LOADING = 'Loading all archived sessions…';
const RESTORE = 'Restore';
const SEARCH = /^Search\b/;
const SEARCH_DIALOG = 'Search sessions and projects';
const SEARCH_INPUT = 'Search';
const SEARCH_RESULT_TITLE = '.sd-title';
const COMPACT_COMMAND = '/compact';
const COMPACTED = /^Context compacted/;
const COMPACTING = 'Compacting context…';
const COMPACTION_ALREADY_RUNNING = 'Compaction is already running — wait for it to finish';
const COMPACTION_SCHEDULED = 'Will compact context after this turn';
const COMPACTION_FAILED = 'Context compaction failed';
const RELOAD_COMMAND = '/reload';
const RELOAD_LABEL = 'reload';
const SESSION_RELOADED = 'Session reloaded.';
const REQUEST_FAILED = /^(?:Request failed|Operation failed|Cannot connect|Response timed out)/;
const CLOSE_NOTICE = 'Close';
const SKILL_COMMAND = '/skill:';
const APPROVAL_TITLES: Readonly<Record<string, ApprovalToolName>> = { 'Run command?': 'Bash', 'Apply changes?': 'Edit', 'Write file?': 'Write' };
const COMMAND_PROMPT = '$ ';
const FEEDBACK_BOX = 'Explain why you are rejecting…';
const PLAN_REVIEW_TITLE = 'Ready to build with this plan?';
const APPROVE_PLAN = 'Approve plan';
const REVISE_PLAN = 'Revise';
const REJECT_AND_EXIT = 'Reject and Exit';
const PLAN_APPROACH_LABEL = '.popt-label';
const MANUALLY_STOPPED = 'Manually stopped';
const STOP_MARK_QUIET_MS = 200;
const CONTINUE = 'Continue';
const QUEUE_WAITING = /\d+ waiting to send$/;
const RETRYING = /Retrying \((\d+)\/\d+\)/;
const MESSAGE_TIME = '.msg-time';
const DEFAULT_WINDOW = FAKE_PROVIDER_DEFAULTS.maxContextSize;
const QUEUE_REMOVE = 'Remove';
const QUEUE_COUNT = /(\d+) waiting to send$/;
const LONGEST_TYPED_MESSAGE = 300;
const COMPACTION_FIGURES = /^(\S+) → (\S+) tokens$/;
const CONTEXT_USAGE = /Used (\S+) (?:\/ (\S+) tokens|· \S+ left of (\S+)) \((\d+)%\)$/;
const STEER_RECEIPT = '.u-steer-receipt';
const COMMITTED_BUBBLE = '[data-turn-id]:not([data-turn-id=""], [data-turn-id^="msg_opt_"])';
const RUNNING_STEER_TIP = 'Messages sent while running now steer into the current turn by default.';
const QUESTION_MAIN = /^(?:Submit|Next question)$/;
const QUESTION_STEPS = /^(?:Next question|Back)$/;
const NEXT_QUESTION = 'Next question';
const SUBMIT = 'Submit';
const SEND = 'Send ↵';
const UNDO_MESSAGE = 'Undo message';
const UNDO_DIALOG = 'Undo';
const CONFIRM = 'Confirm';
const DISMISS = 'Dismiss';
const OTHER_ANSWER = 'Other';
const ASKED = 'Collected your answers';
const UNANSWERED = ' —— No answer';
const THINKING_ROW = 'Thinking';
const THINKING_ON = 'Thinking';
const PROVIDER_SWITCH = 'Provider';
const PROVIDER_FLYOUT = '[role="menu"] [role="menu"]';
const MODEL_SUFFIX = ' · ';
const CLOSE_SETTINGS = 'Close (Esc)';
const BROWSER_SETTINGS = 'Browser';
const AGENT_BROWSER_CONTROL = 'Let agents control the built-in browser';
const TERMINAL_PANEL = 'Terminal';
const OPEN_TERMINAL = 'Open terminal';
const NEW_TERMINAL = 'New terminal';
const CLOSE_TERMINAL = 'Close terminal';
const CLOSE_RUNNING_TERMINALS = 'Close running terminals?';
const TERMINAL_CLOSE_CHOICES: { readonly [A in TerminalCloseAnswer]: string } = { cancel: 'Cancel', terminate: 'Terminate and close' };
const ADD_TO_CHAT = 'Add to chat';
const COMMENT = 'Comment';
const SWITCH_PROJECT = 'Switch project';
const BROWSER_OVERLAY = 'app://renderer/browser-overlay.html';
const BROWSER_REGION = 'Browser';
const SITE_INFORMATION = 'Site information';
const DELETE_SITE_DATA = 'Delete site data';
const DELETE_SITE_DATA_QUESTION = 'Delete cookies and local data for';
const AGENT_MARK = /^Agent /;
const ABOUT_SETTINGS = 'About';
const TERMINAL_SCREEN_READER = 'Terminal screen reader support';
const TERMINAL_SCREEN = '.terminal-host:visible';
const PLAN_PLACEHOLDER = 'What should the agent plan for?';
const ADD_MENU = 'Add';
const PLAN_ITEM = /^Plan/;
const ADD_FILES = /^Files\b/;
const ATTACHMENT_REMOVE = /^Remove /;
const PLAN_PILL = 'Plan';
const SWARM_ITEM = /^Swarm/;
const SWARM_PILL = 'Swarm';
const SWARM_OFF = 'Turn off Swarm';
const SWARM_CARD = '.sw-content';
const SWARM_TITLE = '.sw-title';
const SWARM_COUNT = '.sw-count';
const SWARM_MEMBER_STATE = '.sw-row .sw-state';
const SWARM_WAITING = 'Waiting for subagents…';
const SWARM_MEMBER_LABELS: { readonly [S in SwarmMemberStatus]: string } = { running: 'Running', finished: 'Finished' };
const PLUGIN_DEV_ITEM = /^Plugin Dev\b/;
const PLUGIN_PAGE_ENTRY = '[data-plugin-page]';
const PLUGIN_PAGE = 'main.plugin-page-view';
const PLUGIN_FRAME = `${PLUGIN_PAGE} iframe, iframe[data-plugin-host-frame]`;
const PLUGIN_PERMISSIONS = 'Grant plugin permissions';
const AUTHORIZE_PLUGIN = 'Authorize & install';
const UI_EXTENSIONS = 'UI extensions';
const LAB_SETTINGS = 'Lab';
const DESKTOP_PAGE = 'app://';
const DEBUG_PILL = '.dbg-pill';
const DEBUG_MENU = '.dbg-menu';
const GOAL_ITEM = /^Goal\b/;
const GOAL_PLACEHOLDER = 'What should the agent achieve?';
const GOAL_START_DIALOG = 'Start goal?';
const GOAL_PILL = /^Goal (?:Active|Paused|Blocked|Complete)$/;
const GOAL_PILL_NAMES: { readonly [S in Exclude<GoalState, 'none'>]: string } = { active: 'Goal Active', paused: 'Goal Paused', blocked: 'Goal Blocked' };
const GOAL_PANEL = '.dock-work-panel.panel-goal';
const GOAL_CONTROLS: { readonly [A in GoalAction]: string } = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };
const GOAL_CANCEL_DIALOG = 'Cancel';
const GOAL_CANCEL_YES = 'Yes';
const EXIT_MODE = 'Exit mode';
const CLOSE_DOCK_PANEL = 'Close panel';
const BTW_COMMAND = '/btw';
const SIDE_CHAT = /^Side Chat(?: \d+)?$/;
const CLOSE_TAB = 'Close tab';
const CLOSE_SIDE_CHAT_DIALOG = 'Close side chat?';
const CLOSE_SIDE_CHAT = 'Close side chat';
const SESSION_OPTIONS = 'Options';
const PIN = 'Pin';
const UNPIN = 'Unpin';
const PINNED_SECTION = /^(?:Collapse|Expand) pinned$/;
const UI_PREFERENCES_SYNCED = '[data-ui-preferences="synced"]';
const OUTSIDE_SIDEBARS = ':not(aside *, [role="complementary"] *)';
const PROVIDERS_SETTINGS = 'Model Providers';
const CUSTOM_PROVIDERS = 'Custom providers';
const ADD_PROVIDER = 'Add provider';
const CUSTOM_PROVIDER = 'Custom';
const PROVIDER_SOURCE = 'Source';
const PROVIDER_FORM = '.pf';
const PROVIDER_ROW = '.pp-row';
const PROVIDER_ROW_NAME = '.pp-id';
const CUSTOM_PROTOCOL = 'openai';
const PROVIDER_NAME_BOX = 'My OpenAI';
const PROVIDER_KEY_BOX = 'sk-…';
const PROVIDER_URL_BOX = 'https://api.example.com/v1';
const MODEL_ID_BOX = 'kimi-k3';
const MODEL_CONTEXT_BOX = '1048576';
const MODEL_NAME_BOX = 'Optional';
const ADD_MODEL = 'Add model';
const SAVE_PROVIDER = 'Save';
const DELETE_PROVIDER = 'Delete provider';
const DELETE_PROVIDER_YES = 'Delete';
const PICK_MODEL_DIALOG = 'Choose a model';
const SIGN_IN_REQUIRED_DIALOG = 'Sign in required';
const SESSION_IN_USE_DIALOG = 'Session in use';
const SESSION_STILL_IN_USE_DIALOG = 'Session still in use';
const STOP_TASKS_DIALOG = 'Stop background tasks and take over?';
const TAKE_OVER = 'Take over';
const STOP_TASKS_AND_TAKE_OVER = 'Stop tasks and take over';
const TAKE_OVER_HERE = 'Take over here';
const TAKEOVER_FAILED = /^(?:Takeover didn't complete|Takeover cancelled to protect data|Takeover request timed out)/;
const READ_ONLY = 'Read-only';
const SESSION_UPDATED = 'Session updated';
const WORKSPACE_REQUIRED_DIALOG = 'Choose a workspace first';
const CANNOT_CONNECT = 'Cannot connect';
const NO_SERVICE = 'No response from the Kimi Code service.';
const NOT_SIGNED_IN = 'Not signed in';
const SIGN_IN_DIALOG = 'Sign in to Kimi Code';
const FEEDBACK_COMMAND = '/feedback';
const FEEDBACK_LABEL = 'feedback';
const FEEDBACK_DIALOG = 'Send feedback';
const FEEDBACK_DESCRIPTION = 'Description';
const FEEDBACK_CONVERSATION = 'Submit this conversation';
const FEEDBACK_DIAGNOSTICS = 'Submit diagnostics (logs and crash reports)';
const ADD_FEEDBACK_MEDIA = 'Add media';
const SUBMIT_FEEDBACK = 'Submit';
const FEEDBACK_SUBMITTED = 'Feedback submitted';
const FEEDBACK_RECEIPT = /Feedback submitted · ID \d+/g;
const RATE_UP = 'Good response';
const RATE_DOWN = 'Poor response';
const UNDO_RATE_UP = 'Remove like';
const UNDO_RATE_DOWN = 'Remove dislike';
const RATING_BUTTON = /^(?:Good response|Poor response|Remove like|Remove dislike)$/;
const REPLY_FEEDBACK_DIALOG = 'What could be better?';
const REPLY_FEEDBACK_DETAILS = 'Additional details';
const REPLY_FEEDBACK_CONVERSATION = 'Also submit this conversation';
const REPLY_FEEDBACK_FAILED = 'Couldn’t submit feedback, please try again';
const RATING_FAILED = /Couldn’t (?:save|remove) your rating|The feedback service denied access/;
const REPLY_FEEDBACK_REASONS: Readonly<Record<ReplyFeedbackReason, string>> = {
  incorrect: 'Incorrect or incomplete',
  missed_instructions: "Didn't follow instructions",
  off_topic: 'Off-topic or out of scope',
  lost_context: 'Lost context',
  slow: 'Slow or stuck',
  other: 'Other',
};
const CANCEL = 'Cancel';

export type MenuPage = () => Promise<Page>;

export const WELCOME_DIALOG = 'Welcome to Kimi Code';
const MODEL_UNAVAILABLE_DIALOG = 'Session model unavailable';
const CHANGE_MODEL = 'Change model';
const WIZARD_CONTINUE = 'Continue';
const ACCOUNT_SIGN_IN_CARD = /^(?:Sign in with Kimi|Kimi Code)\b/;
const SIGN_IN_FAILURES = ['Sign-in cancelled', 'Device code expired', 'Sign-in failed', 'Lost connection'];
const SIGN_IN_RETRY = 'Retry';
const SIGN_IN_CLOSE = 'Close';
const SIGN_IN_ITEM = 'Sign in';
const SIGN_OUT_ITEM = 'Sign out';
const SIGN_OUT_DIALOG = 'Sign out';

export interface RendererBrowser {
  readonly opened: () => readonly string[];
  readonly title: (url: string) => Promise<string>;
  readonly approve: (url: string) => Promise<void>;
  readonly close: (url: string) => Promise<void>;
}

function mcpAuthorizationAsked(server: string): string {
  return `Authorize ${server} in your browser.`;
}

function mcpConnected(server: string): string {
  return `Connected to ${server}.`;
}

function authorizationPageTitle(server: string): string {
  return `Authorize ${server}`;
}

export interface RendererSignIn {
  readonly account: KimiAccount;
  readonly opened: () => readonly string[];
  readonly visit: (url: string) => Promise<void>;
  readonly leave: (url: string) => Promise<void>;
}

function opensVerification(url: string, login: KimiSignIn): boolean {
  try {
    const opened = new URL(url);
    const expected = new URL(login.verificationUrl);
    return opened.origin === expected.origin && opened.pathname === expected.pathname && opened.searchParams.get('user_code') === login.userCode;
  } catch {
    return false;
  }
}

type CardHandle = NonNullable<Awaited<ReturnType<Locator['elementHandle']>>>;

type Ask = 'approval' | 'question' | 'plan';

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ApprovalCardWaitError extends Error {
  readonly #original?: WeakRef<Page>;
  readonly #answering?: WeakRef<Page>;

  constructor(original: Page, answering: Page, cause: unknown) {
    super(`The original tab did not clear the answered approval: ${reasonOf(cause)}`, { cause });
    if (original.isClosed() && !answering.isClosed()) {
      this.#original = new WeakRef(original);
      this.#answering = new WeakRef(answering);
    }
  }

  lostOriginal(original: Page, answering: Page): boolean {
    return this.#original?.deref() === original && this.#answering?.deref() === answering;
  }
}

export async function withToolDiagnostics<T>(stuck: readonly string[], observation: Promise<T>): Promise<T> {
  try {
    return await observation;
  } catch (error) {
    const latest = stuck.at(-1);
    if (latest === undefined || !(error instanceof Error && error.cause instanceof WaitTimeoutError)) throw error;
    const [operation, ...log] = latest.replaceAll(/\u001b\[[0-9;]*m/g, '').split('\n');
    const hint = log.find((line) => /element is not |intercepts pointer events/.test(line))?.trim().replace(/^- /, '');
    const headline = `Tool wait timed out. Failed interactions: ${stuck.length}. Last failure: ${operation}${hint ? ' (' + hint + ')' : ''}`;
    throw new Error([headline, log.join('\n').slice(0, 1000), error.message].join('\n'), { cause: error });
  }
}

function containing(text: string): RegExp {
  return new RegExp(text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
}

function exactly(text: string): RegExp {
  return new RegExp(String.raw`^\s*${containing(text).source}\s*$`);
}

function wholly(text: string): RegExp {
  return new RegExp(`^\\s*${containing(text).source}\\s*$`);
}

function quoted(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function coveredControls(controls: Locator): Promise<string[]> {
  return controls.evaluateAll((items) =>
    items
      .filter((item) => {
        const box = item.getBoundingClientRect();
        return !item.contains(item.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })
      .map((item) => item.getAttribute('aria-label') ?? item.textContent?.trim() ?? ''));
}

function startingWith(text: string): RegExp {
  return new RegExp(`^${containing(text).source}`);
}

function effortLabel(effort: string): string {
  return `${effort.charAt(0).toUpperCase()}${effort.slice(1)}`;
}

function squashed(text: string | null): string {
  return (text ?? '').replaceAll(/\s+/g, ' ').trim();
}

function cardShows(lines: readonly string[], { name, target }: ApprovalExpectation, workspace: string): boolean {
  const titles = lines.flatMap((line) => {
    const tool = APPROVAL_TITLES[line];
    return tool === undefined ? [] : [tool];
  });
  if (titles.length !== 1 || titles[0] !== name) return false;
  if (name === 'Bash') return lines.includes(`${COMMAND_PROMPT}${target}`);
  return lines.some((line) => namesFile(line, target, workspace));
}

function cardSubagent(lines: readonly string[]): string | undefined {
  return lines.find((line) => line.startsWith(APPROVAL_SUBAGENT))?.slice(APPROVAL_SUBAGENT.length);
}

function cardChanges(lines: readonly string[]): ChangedLines {
  const changed = (sign: string): string[] => lines.flatMap((line, index) => (line === sign && index + 1 < lines.length ? [lines[index + 1] ?? ''] : []));
  return { added: changed('+'), removed: changed('-') };
}

interface TurnCardReading {
  readonly title: string;
  readonly files: readonly string[];
}

interface GitListReading {
  readonly count: string;
  readonly files: readonly string[];
  readonly clean: boolean;
}

function changeStats(change: FileChange): string {
  const { added, removed } = changedLinesOf(change);
  return `${added.length > 0 ? `+${added.length}` : ''}${removed.length > 0 ? `−${removed.length}` : ''}`;
}

function wantedTurnCard(files: TurnChanges): TurnCardReading | null {
  const entries = Object.entries(files);
  if (entries.length === 0) return null;
  return {
    title: entries.length === 1 ? '1 file changed' : `${entries.length} files changed`,
    files: entries.map(([path, change]) => `${path} ${changeStats(change)}`).toSorted(),
  };
}

function describeTurnCard(reading: TurnCardReading | null): string {
  return reading === null ? 'no file change card' : `a card titled ${JSON.stringify(reading.title)} listing ${JSON.stringify(reading.files)}`;
}

function wantedGitList(files: GitChanges): GitListReading {
  const entries = Object.entries(files);
  return {
    count: entries.length === 1 ? '1 file' : `${entries.length} files`,
    files: entries.map(([path, change]) => `${GIT_BADGES[change.status]} ${path}`).toSorted(),
    clean: entries.length === 0,
  };
}

function describeGitList(reading: GitListReading): string {
  return reading.clean ? `${JSON.stringify(reading.count)} and ${JSON.stringify(CHANGES_CLEAN)}` : `${JSON.stringify(reading.count)} listing ${JSON.stringify(reading.files)}`;
}

function endingInPath(path: string): RegExp {
  return new RegExp(`(?:^|[\\\\/])${path.split('/').map((part) => containing(part).source).join(String.raw`[\\/]`)}$`);
}

export async function diffChanges(scope: Locator): Promise<ChangedLines | undefined> {
  return scope.locator(`[data-panel-content]${SHOWN}:not(.dim) .hl-row`).evaluateAll(rows => {
    const added: string[] = [];
    const removed: string[] = [];
    for (const row of rows) {
      const sign = row.querySelector('.hl-sign')?.textContent;
      const text = row.querySelector('.hl-text')?.textContent;
      if (typeof sign !== 'string' || typeof text !== 'string') return undefined;
      if (sign === '+') added.push(text);
      if (sign === '-') removed.push(text);
    }
    return added.length || removed.length ? { added, removed } : undefined;
  });
}

async function cardChangesShown(card: Locator): Promise<ChangedLines> {
  return { added: await card.locator(CHANGES_ADDED).allTextContents(), removed: await card.locator(CHANGES_REMOVED).allTextContents() };
}

function occurrences(texts: readonly string[], text: string): number {
  return texts.reduce((sum, shown) => sum + squashed(shown).split(squashed(text)).length - 1, 0);
}

interface RowSighting {
  readonly position: number;
  readonly size: number;
  readonly top: number;
}

interface ConversationView {
  readonly count: number;
  readonly first?: RowSighting;
  readonly last?: RowSighting;
  readonly earlier: 'none' | 'button' | 'loading';
}

export function allRatingRowsVisible(view: ConversationView | undefined): boolean {
  return view?.earlier === 'none' && view.first?.position === 1 && view.first.size === view.count &&
    view.last?.position === view.count && view.last.size === view.count;
}

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function attributesOf(rows: Locator, name: string): Promise<(string | null)[]> {
  return rows.evaluateAll((elements, attribute) => elements.map((element) => element.getAttribute(attribute)), name);
}

function sightingsOf(rows: Locator): Promise<(RowSighting | null)[]> {
  return rows.evaluateAll((elements) =>
    elements.map((element) => {
      const position = Number(element.getAttribute('aria-posinset'));
      const size = Number(element.getAttribute('aria-setsize'));
      if (!Number.isInteger(position) || position < 1 || !Number.isInteger(size) || element.getClientRects().length === 0) return null;
      return { position, size, top: Math.round(element.getBoundingClientRect().y) };
    }),
  );
}

function missingPositions(read: ReadonlyMap<number, readonly string[]>, size: number): number[] {
  return Array.from({ length: size }, (_, index) => index + 1).filter((position) => !read.has(position));
}

export async function readSidebar(sidebar: Locator): Promise<SessionRowReading[] | undefined> {
  const read = await sidebar.evaluateAll(
    (sidebars, selectors) => {
      if (sidebars.length === 0) return undefined;
      return sidebars.flatMap((element) =>
        [...element.querySelectorAll(`[${selectors.id}]:not([data-project-id])`)].map((row) => ({
          id: row.getAttribute(selectors.id) ?? '',
          ...(row.classList.contains('on') ? { active: true } : {}),
          title: row.querySelector(selectors.title)?.classList.contains(selectors.untitled) === true
            ? ''
            : (row.querySelector(selectors.title)?.textContent ?? '').trim(),
        })),
      );
    },
    { id: SESSION_ID, title: SESSION_TITLE, untitled: SESSION_UNTITLED },
  );
  if (read === undefined) return undefined;
  const byId = new Map<string, SessionRowReading>();
  for (const row of read) {
    const copy = byId.get(row.id);
    if (!row.id || (copy && copy.title !== row.title)) return undefined;
    if (!copy || row.active) byId.set(row.id, row);
  }
  return [...byId.values()];
}

function describeRows(rows: readonly SessionRowReading[], current: string | undefined): string {
  if (rows.length === 0) return 'no sessions';
  return rows.map((row) => `${JSON.stringify(row.title)}${row.id === current ? ' (open)' : ''}`).join(', ');
}

interface BackgroundReports {
  readonly session: string | undefined;
  readonly running: number;
  readonly notices: number;
  readonly unreported: number;
}

export class RendererSurface implements Omit<DriverActionsOn<'desktop' | 'web'>, 'stopServer' | 'startServer'> {
  dialogPictures: DialogPicture[] | undefined;
  private readonly page: Page;
  private readonly workspace: string;
  private readonly menus: MenuPage;
  private readonly otherTabs = new Set<RendererSurface>();
  private recalled: string | undefined;
  private steered: string[] = [];
  private retriesFrom = 0;
  private inUse: { readonly text: string; readonly before: number } | undefined;
  private terminalReadable = false;
  private reports: BackgroundReports | undefined;
  private continuation: {
    readonly session: string | undefined;
    readonly prompt: string;
    readonly replies: readonly string[];
    readonly stops: number;
  } | undefined;
  private readonly kimi: RendererSignIn | undefined;
  private readonly opener: RendererBrowser | undefined;

  constructor(
    page: Page,
    workspace: string,
    menus: MenuPage,
    kimi: RendererSignIn | undefined,
    browser: RendererBrowser | undefined,
    private readonly originalTab?: RendererSurface,
    private readonly noticeWindows: NoticeWindows = () => Promise.resolve([]),
    private readonly workingLabels: () => readonly string[] = () => [],
    private readonly picture?: PageObserver,
  ) {
    this.page = page;
    this.workspace = workspace;
    this.menus = menus;
    this.kimi = kimi;
    this.opener = browser;
    if (originalTab) {
      originalTab.otherTabs.add(this);
      page.once('close', () => originalTab.otherTabs.delete(this));
    }
  }

  private get browser(): RendererBrowser {
    if (this.opener === undefined) throw new Error('This window opens no pages in a browser of its own: only the main window of Desktop or Web authorizes MCP servers.');
    return this.opener;
  }

  async signIn(ending: SignInEnding = 'signed-in'): Promise<void> {
    const signIn = this.kimi;
    if (signIn === undefined) throw new Error('signIn() needs the fake Kimi account; give the scenario the kimiAccount option.');
    const wizard = this.page.getByRole('dialog', { name: WELCOME_DIALOG });
    const dialog = this.page.getByRole('dialog', { name: SIGN_IN_DIALOG });
    const issued = signIn.account.signIns().length;
    let flow: Locator;
    if (await wizard.isVisible()) {
      if (ending === 'cancelled') throw new Error(`signIn('cancelled') is only supported from the sign-in dialog; use kimiAccount: true to skip the welcome wizard.\n${await this.describe()}`);
      flow = wizard;
      if (!(await this.signInRetry(flow).isVisible())) {
        await this.press('signIn()', `the ${WIZARD_CONTINUE} button`, wizard.getByRole('button', { name: WIZARD_CONTINUE, exact: true }));
      }
    } else if (await dialog.isVisible()) {
      flow = dialog;
    } else {
      if (!(await this.idle())) {
        throw new Error(`signIn() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
      }
      if ((await this.userMenuState(signIn.account)) === 'signed-in') {
        throw new Error(`signIn() found ${signIn.account.nickname} signed in already: the user menu offers no ${SIGN_IN_ITEM}.\n${await this.describe()}`);
      }
      await this.press('signIn()', 'the user menu', this.userMenu(NOT_SIGNED_IN));
      await this.press('signIn()', `the ${SIGN_IN_ITEM} menu item`, this.page.getByRole('menuitem', { name: SIGN_IN_ITEM, exact: true }));
      flow = dialog;
    }
    if (await this.signInRetry(flow).isVisible()) {
      await this.press('signIn()', `the ${SIGN_IN_RETRY} button`, this.signInRetry(flow));
    } else {
      const card = flow.getByRole('button', { name: ACCOUNT_SIGN_IN_CARD }).first();
      await this.wait('a Kimi sign-in card to become available', async () => ((await card.isVisible()) && (await card.isEnabled()) ? true : undefined));
      await this.press('signIn()', 'the Kimi sign-in card', card);
    }
    const login = await this.wait('the product to start a sign-in with the account', () => Promise.resolve(signIn.account.signIns()[issued]));
    await this.wait(`the product to open the verification page for ${login.userCode} in the browser`, () =>
      Promise.resolve(signIn.opened().some((url) => opensVerification(url, login)) ? true : undefined),
    );
    if (ending === 'cancelled') {
      await this.press('signIn()', 'the sign-in dialog close button', dialog.getByRole('button', { name: SIGN_IN_CLOSE, exact: true }));
      await this.wait('the sign-in dialog to close', async () => ((await dialog.isVisible()) ? undefined : true));
      const menu = await this.userMenuState(signIn.account);
      const state = signIn.account.signIns()[issued]?.state;
      if (menu !== 'signed-out' || state !== 'pending') {
        throw new Error(`signIn() expected the cancelled sign-in to leave the user menu showing ${NOT_SIGNED_IN} and the account pending without visiting the verification page, but the menu was ${menu} and the account recorded ${String(state)}.\n${await this.describe()}`);
      }
      return;
    }
    await signIn.visit(login.verificationUrl);
    await this.wait(`the verification page for ${login.userCode} to reach the account`, () => Promise.resolve(signIn.account.signIns()[issued]?.state === 'pending' ? undefined : true));
    await signIn.leave(login.verificationUrl);
    await this.page.bringToFront();
    const outcome = await this.wait('the sign-in to finish', async () => {
      if (!(await flow.isVisible())) return 'finished';
      for (const failure of SIGN_IN_FAILURES) if (await flow.getByText(failure, { exact: true }).isVisible()) return failure;
      return undefined;
    });
    if (ending === 'declined') {
      const state = signIn.account.signIns()[issued]?.state;
      if (outcome !== 'Sign-in cancelled' || state !== 'denied') {
        throw new Error(`signIn() expected the sign-in to be declined, but the product showed ${outcome === 'finished' ? 'a completed sign-in' : JSON.stringify(outcome)} and the account recorded ${String(state)}.\n${await this.describe()}`);
      }
      await this.wait(`the sign-in flow to offer ${SIGN_IN_RETRY}`, async () => ((await this.signInRetry(flow).isVisible()) ? true : undefined));
      return;
    }
    if (outcome !== 'finished') throw new Error(`signIn() saw the product report that the sign-in did not finish: ${outcome}.\n${await this.describe()}`);
    await this.wait(`the user menu to show ${signIn.account.nickname}`, async () => ((await this.userMenuState(signIn.account)) === 'signed-in' ? true : undefined));
  }

  async signOut(): Promise<void> {
    const signIn = this.kimi;
    if (signIn === undefined) throw new Error('signOut() needs the fake Kimi account; give the scenario the kimiAccount option.');
    if (!(await this.idle())) {
      throw new Error(`signOut() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    if ((await this.userMenuState(signIn.account)) === 'signed-out') {
      throw new Error(`signOut() found nobody signed in: the user menu shows ${NOT_SIGNED_IN} and offers ${SIGN_IN_ITEM} instead of ${SIGN_OUT_ITEM}.\n${await this.describe()}`);
    }
    await this.press('signOut()', 'the user menu', this.userMenu(signIn.account.nickname));
    await this.press('signOut()', `the ${SIGN_OUT_ITEM} menu item`, this.page.getByRole('menuitem', { name: SIGN_OUT_ITEM, exact: true }));
    const confirm = this.page.getByRole('dialog', { name: SIGN_OUT_DIALOG, exact: true });
    await this.press('signOut()', CONFIRM, confirm.getByRole('button', { name: CONFIRM, exact: true }));
    await this.wait(`the user menu to show ${NOT_SIGNED_IN}`, async () => ((await this.userMenuState(signIn.account)) === 'signed-out' ? true : undefined));
  }

  private signInRetry(flow: Locator): Locator {
    return flow.getByRole('button', { name: SIGN_IN_RETRY, exact: true });
  }

  private userMenu(name: string): Locator {
    return this.page.locator(MENU_BUTTON).filter({ hasText: name });
  }

  private userMenuState(account: KimiAccount): Promise<'signed-in' | 'signed-out'> {
    return this.wait('the user menu to show who is signed in', async () => {
      if (await this.userMenu(NOT_SIGNED_IN).isVisible()) return 'signed-out';
      if (await this.userMenu(account.nickname).isVisible()) return 'signed-in';
      return undefined;
    });
  }

  async quoteReply(word: string, text: string): Promise<void> {
    const verb = 'quoteReply()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.`);
    await this.assertEmptyInput(verb);
    const target = this.replies().getByText(word, { exact: true });
    if ((await target.count()) !== 1) throw new Error(`${verb} needs one matching reply paragraph.`);
    await (await reach(target)).dblclick({ position: { x: 5, y: 8 }, timeout: TIMEOUTS.wait });
    await this.press(verb, ADD_TO_CHAT, this.page.getByRole('menuitem', { name: ADD_TO_CHAT, exact: true }));
    await this.expectComposer(word);
    const before = await this.conversationSize();
    await this.focusComposer(verb);
    await this.page.keyboard.press('End');
    await this.page.keyboard.type(text);
    await this.enter(`${word} ${text}`, before);
    this.steered = [];
  }

  async commentOnReply(word: string, comment: string): Promise<void> {
    const verb = 'commentOnReply()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.`);
    await this.assertEmptyInput(verb);
    const target = this.replies().getByText(word, { exact: true });
    if ((await target.count()) !== 1) throw new Error(`${verb} needs one matching reply paragraph.`);
    await target.dblclick({ position: { x: 5, y: 8 }, timeout: TIMEOUTS.wait });
    await this.press(verb, COMMENT, this.page.getByRole('menuitem', { name: COMMENT, exact: true }));
    const box = this.page.getByRole('dialog', { name: COMMENT, exact: true });
    await this.press(verb, 'the comment box', box.getByRole('textbox'));
    await this.page.keyboard.type(comment);
    await this.press(verb, ADD_TO_CHAT, box.getByRole('button', { name: startingWith(ADD_TO_CHAT) }));
    await this.wait(`the message input to quote ${JSON.stringify(word)}`, async () => ((await this.composer().locator('.quote-pill').filter({ hasText: word }).count()) === 1 ? true : undefined));
    const before = await this.conversationSize();
    await this.focusComposer(verb);
    await this.pressSend();
    await this.wait(`the message that quotes ${JSON.stringify(word)} to appear in the conversation`, async () =>
      (await this.conversationSize()) > before && (await this.userRows().last().locator('.quote-pill').filter({ hasText: word }).isVisible()) && (await this.composerText()) === '' ? true : undefined,
    );
    this.steered = [];
  }

  async cancelBusySend(): Promise<void> {
    const held = this.inUse;
    if (!held) throw new Error('cancelBusySend() needs sendWhileInUse() first.');
    const ask = this.page.getByRole('dialog', { name: SESSION_IN_USE_DIALOG, exact: true });
    await this.press('cancelBusySend()', CANCEL, ask.getByRole('button', { name: CANCEL, exact: true }));
    await ask.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
    await this.expectComposer(held.text);
    this.inUse = undefined;
  }

  private async pastePlainText(verb: string, text: string, copiedId?: string): Promise<void> {
    await this.press(verb, 'Search', this.sidebar().getByRole('button', { name: SEARCH }));
    const dialog = this.page.getByRole('dialog', { name: SEARCH_DIALOG, exact: true });
    const input = dialog.getByPlaceholder(SEARCH_INPUT, { exact: true });
    await this.fill(verb, 'the plain-text search field', input, text);
    if (copiedId) {
      await input.press('End');
      await input.press('ControlOrMeta+v');
    }
    if (await input.inputValue() !== text + (copiedId ?? '')) throw new Error(`${verb} could not prepare the expected plain text.`);
    await input.selectText();
    await input.press('ControlOrMeta+x');
    if (await input.inputValue() !== '') throw new Error(`${verb} did not cut the selected text.`);
    await input.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
    await this.focusComposer(verb);
    await this.page.keyboard.press('ControlOrMeta+v');
    await this.wait('the paste to reach the message input', async () => (await this.composerText()) !== '' || undefined);
  }

  async editPastedText(original: string, edited: string, preview: string): Promise<void> {
    const verb = 'editPastedText()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.`);
    await this.assertEmptyInput(verb);
    await usingClipboard(() => this.pastePlainText(verb, original));
    const block = this.composer().locator('.pasted-text-pill');
    if (!(await block.isVisible())) throw new Error(`${verb} needs an expandable pasted text block.`);
    await this.press(verb, 'the pasted text block', block);
    await this.press(verb, 'View text', this.page.getByRole('button', { name: 'View text', exact: true }));
    const dialog = this.page.getByRole('dialog', { name: 'Pasted text', exact: true });
    const input = dialog.getByRole('textbox');
    if ((await input.inputValue({ timeout: TIMEOUTS.wait })) !== original) throw new Error(`${verb} opened different text from the clipboard.`);
    await input.fill(edited);
    await this.press(verb, 'Save', dialog.getByRole('button', { name: 'Save', exact: true }));
    await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
    const label = block.locator('.quote-pill-name');
    await this.wait('the saved text in the preview', async () => (await label.innerText({ timeout: TIMEOUTS.wait })).startsWith(preview) || undefined);
    await this.focusComposer(verb);
    await this.pressSend();
    await this.wait('the edited pasted text in the conversation', async () =>
      (await this.userRows().locator('.pasted-text-pill').filter({ hasText: preview }).isVisible()) && (await this.composerText()) === '' || undefined);
    this.steered = [];
  }

  async pasteSessionLink(title: string, text: string): Promise<void> {
    const verb = 'pasteSessionLink()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.`);
    await this.assertEmptyInput(verb);
    const target = await this.closedSession(verb, title);
    await usingClipboard(async () => {
      const menu = await this.sessionMenu(verb, target.id);
      await this.checkSessionTarget(verb, target);
      await this.press(verb, 'Copy session ID', menu.getByRole('menuitem', { name: 'Copy session ID', exact: true }));
      await menu.getByRole('menuitem', { name: 'Copied', exact: true }).waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
      await menu.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
      await this.pastePlainText(verb, 'kimi-code://sessions/', target.id);
    });
    await this.composer().locator('.mention-session').getByText(title, { exact: true }).waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    await this.focusComposer(verb);
    await this.page.keyboard.press('End');
    await this.page.keyboard.type(` ${text}`);
    await this.pressSend();
    await this.wait('the session link and comment in the same sent message', async () =>
      (await this.userRows().filter({ hasText: text }).locator('.mention-session').getByText(title, { exact: true }).isVisible()) || undefined);
    this.steered = [];
  }

  async followSessionLink(title: string): Promise<void> {
    const verb = 'followSessionLink()';
    const target = await this.closedSession(verb, title);
    const link = this.userRows().locator('.mention-session').filter({ hasText: title });
    if ((await link.count()) !== 1) throw new Error(`${verb} needs one link to the requested session.`);
    await this.checkSessionTarget(verb, target);
    await this.press(verb, 'the session in the sent message', link);
    await this.showOpenedSession(verb, title, target.id);
  }

  async send(text: string, first?: FirstSendObserver): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`send() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('send()');
    const before = await this.conversationSize();
    await this.typeMessage('send()', text);
    first?.readyToSend();
    this.retriesFrom = this.workingLabels().length;
    const sentFrom = Date.now();
    await this.enter(text, before, first);
    await this.expectSentTime(text, before, sentFrom);
    this.steered = [];
  }

  private async expectSentTime(text: string, before: number, from: number): Promise<void> {
    const label = this.userMessages(before + 1, text).last().locator(MESSAGE_TIME);
    let shown = '';
    try {
      await until(`the message ${JSON.stringify(text)} to show when it was sent`, async () => {
        shown = squashed((await label.allTextContents()).at(0) ?? '');
        return shown === '' ? undefined : true;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`send() found ${JSON.stringify(text)} sent, but the message shows no time it was sent.\n${await this.describe()}`, { cause });
    }
    if (!showsClockTime(shown)) return;
    if (!sentAtMatches(shown, from, Date.now())) {
      throw new Error(`send() found ${JSON.stringify(text)} marked as sent at ${shown}, but it was sent at ${clockTime(from)} on this computer's clock.\n${await this.describe()}`);
    }
  }

  async submit(text: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`submit() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const held = await this.composerText();
    if (held !== text) throw new Error(`submit() expected the message input to hold ${JSON.stringify(text)}, but it holds ${JSON.stringify(held)}.\n${await this.describe()}`);
    const before = await this.conversationSize();
    await this.focusComposer('submit()');
    await this.enter(text, before);
    this.steered = [];
  }

  async expectComposer(text: string): Promise<void> {
    let held = '';
    const settled = await this.settle(
      `the message input to hold ${JSON.stringify(text)}`,
      async () => {
        held = await this.composerText();
        return held === text;
      },
      [this.composer()],
    );
    if (settled === 'over') {
      throw new Error(`expectComposer() expected the message input to hold ${JSON.stringify(text)}, but it holds ${JSON.stringify(held)}.\n${await this.describe()}`);
    }
  }

  async recallPrevious(): Promise<void> {
    const before = await this.composerText();
    if (before !== '' && before !== this.recalled) {
      throw new Error(
        `recallPrevious() needs an empty message input, or one holding the prompt it recalled last; it holds ${JSON.stringify(before)}, and the up key there moves the cursor instead of walking the history.\n${await this.describe()}`,
      );
    }
    await this.focusComposer('recallPrevious()');
    await this.page.keyboard.press('ArrowUp');
    let unchanged = false;
    try {
      this.recalled = await until(
        'an earlier prompt to appear in the message input',
        async () => {
          unchanged = false;
          const now = await this.composerText();
          unchanged = now === before;
          return now !== '' && now !== before ? now : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || !unchanged || cause.cause !== undefined || (await this.composerText()) !== before) throw cause;
      throw new ObservedMismatch(`recallPrevious() found no earlier prompt: the message input did not change.\n${await this.describe()}`, { cause });
    }
  }

  async undo(prompt?: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`undo() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('undo()');
    const rows = this.userRows();
    if ((await rows.count()) === 0) throw new Error(`undo() found no user message to withdraw.\n${await this.describe()}`);
    const size = await this.conversationSize();
    const target = prompt === undefined ? rows.last() : this.userMessages(1, prompt);
    if (prompt !== undefined && (await target.count()) !== 1) {
      throw new Error(`undo() needs the message ${JSON.stringify(prompt)} in the conversation once, but found it ${await target.count()} times.\n${await this.describe()}`);
    }
    await (await reach(target)).hover({ timeout: TIMEOUTS.wait });
    await this.press('undo()', UNDO_MESSAGE, target.getByRole('button', { name: UNDO_MESSAGE, exact: true }));
    await this.press('undo()', CONFIRM, this.page.getByRole('dialog', { name: UNDO_DIALOG, exact: true }).getByRole('button', { name: CONFIRM, exact: true }));
    await this.wait('the withdrawn message to leave the conversation and come back to the message input', async () =>
      (await this.composerText()) !== '' && (await this.conversationSize()) < size ? true : undefined,
    );
    this.recalled = undefined;
  }

  private async typeMessage(verb: string, text: string): Promise<void> {
    await this.press(verb, 'the message input', this.composer());
    for (const [index, line] of text.split('\n').entries()) {
      if (index > 0) await this.page.keyboard.press('Shift+Enter');
      await this.page.keyboard.type(line);
    }
  }

  private async pressSend(first?: FirstSendObserver): Promise<void> {
    const send = this.page.getByRole('button', { name: SEND, exact: true, disabled: false });
    await this.wait('the Send button to become enabled', async () => (await send.isVisible()) || undefined);
    first?.pressingEnter(this.page);
    await this.page.keyboard.press('Enter');
    this.recalled = undefined;
  }

  private async enter(text: string, before: number, first?: FirstSendObserver): Promise<void> {
    const worktree = before === 0 && await this.page.getByRole('button', { name: WORKTREE_DRAFT, exact: true }).isVisible();
    await this.pressSend(first);
    const position = await this.wait(`the user message ${JSON.stringify(text)} to appear in the conversation`, () => this.messageAfter(before, text));
    first?.sawMessage();
    await this.wait(`the product to finish sending ${JSON.stringify(text)}`, async () => ((await this.sending()) ? undefined : true));
    if (worktree) await this.waitForWorktreeSetup(position);
  }

  private async sending(): Promise<boolean> {
    return (await this.page.getByRole('button', { name: SEND, exact: true }).getByRole('status').count()) > 0;
  }

  private async waitForWorktreeSetup(position: number, expected = 'Worktree created'): Promise<void> {
    const block = this.rowAt(position).locator('[data-worktree-create-block]');
    const checkout = block.locator('[data-step="create"][data-state="done"]');
    const outcome = block.getByRole('status').filter({ hasNotText: /^Creating Worktree$/ });
    let phase = 'Git to create the checkout';
    let status: string;
    try {
      await checkout.or(outcome).first().waitFor({ state: 'visible', timeout: TIMEOUTS.server });
      phase = 'the session to switch to the new checkout';
      status = (await outcome.innerText({ timeout: TIMEOUTS.server })).trim();
    } catch (cause) {
      throw new Error(`Waiting for ${phase} failed: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    if (status !== expected) {
      throw new Error(`Expected ${expected} from worktree setup, saw ${status}\n${await this.describe()}`);
    }
  }

  private async focusComposer(verb: string): Promise<void> {
    if ((await this.composer().and(this.page.locator(':focus')).count()) === 0) await this.press(verb, 'the message input', this.composer());
  }

  private async composerText(): Promise<string> {
    return (await this.composer().getByRole('paragraph').allTextContents()).join('\n').trimEnd();
  }

  private async assertEmptyInput(verb: string): Promise<void> {
    const held = await this.composerText();
    if (held !== '') throw new Error(`${verb} needs an empty message input, but it holds ${JSON.stringify(held)}; send it with submit() first.\n${await this.describe()}`);
  }

  async queue(text: string, evidence?: DriverEvidence): Promise<void> {
    await this.assertTurnRunning('queue()');
    await this.assertEmptyInput('queue()');
    if ((await this.queuedMessage(text).count()) > 0) {
      throw new Error(`queue() found ${JSON.stringify(text)} already in the queue; queue each message once.\n${await this.describe()}`);
    }
    await this.press('queue()', 'the message input', this.composer());
    if (text.length > LONGEST_TYPED_MESSAGE) await this.page.keyboard.insertText(text);
    else await this.page.keyboard.type(text);
    await this.page.keyboard.press('ControlOrMeta+Enter');
    if (evidence) evidence.input = 'queue-key';
    if ((await this.settle(`the message ${JSON.stringify(text)} to wait in the queue`, async () => (await this.queuedMessage(text).and(this.page.locator(':not([aria-busy="true"] *)')).count()) > 0)) === 'over') {
      throw new Error(`queue() did not see ${JSON.stringify(text)} in the queue before the turn ended.\n${await this.describe()}`);
    }
    await this.expectQueueCount('queue()');
    if (evidence) evidence.observed = 'queued';
  }

  private async expectQueueCount(verb: string): Promise<void> {
    let count: { readonly shown: number; readonly queued: number } | undefined;
    try {
      await until('the queue to count the messages it holds', async () => {
        count = await this.queueCount();
        return count !== undefined && count.shown === count.queued ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      const shown = count === undefined ? 'shows no count' : `says ${count.shown} waiting to send while it holds ${count.queued}`;
      throw new Error(`${verb} found the queue ${shown}.\n${await this.describe()}`, { cause });
    }
  }

  async queueSkill(name: string, args?: string, entry: 'picked' | 'typed' = 'picked', file?: string): Promise<void> {
    await this.assertTurnRunning('queueSkill()');
    await this.assertEmptyInput('queueSkill()');
    const picked = args === undefined ? name : `${name} ${args}`;
    const typed = entry === 'typed' ? `${SKILL_COMMAND}${picked}` : picked;
    if ((await this.queuedMessage(typed).count()) > 0) {
      throw new Error(`queueSkill() found ${JSON.stringify(typed)} already in the queue; queue each skill use once.\n${await this.describe()}`);
    }
    if (entry === 'typed') {
      await this.press('queueSkill()', 'the message input', this.composer());
      await this.page.keyboard.type(typed);
    } else {
      await this.pickCommand('queueSkill()', `${SKILL_COMMAND}${name}`, name);
      await this.wait(`the message input to hold the skill ${JSON.stringify(name)}`, async () => ((await this.composerText()) === name ? true : undefined));
      if (args !== undefined) await this.page.keyboard.type(args);
    }
    await this.wait(`the message input to hold ${JSON.stringify(typed)}`, async () => ((await this.composerText()) === typed ? true : undefined));
    if (file !== undefined) await this.page.keyboard.type(' ');
    const shown = file === undefined ? typed : await this.attachInline('queueSkill()', file, typed);
    if (file === undefined) {
      await this.page.keyboard.press('ControlOrMeta+Enter');
    } else {
      await this.focusComposer('queueSkill()');
      await this.wait(`the queue key to take ${JSON.stringify(shown)} once ${JSON.stringify(file)} has uploaded`, async () => {
        if ((await this.composerText()) !== shown) return true;
        await this.page.keyboard.press('ControlOrMeta+Enter');
        return undefined;
      });
    }
    if ((await this.settle(`the skill ${JSON.stringify(shown)} to wait in the queue`, async () => (await this.queuedMessage(shown).and(this.page.locator(':not([aria-busy="true"] *)')).count()) > 0)) === 'over') {
      throw new Error(`queueSkill() did not see ${JSON.stringify(shown)} in the queue before the turn ended.\n${await this.describe()}`);
    }
  }

  private async attachInline(verb: string, path: string, before: string): Promise<string> {
    const file = join(this.workspace, path);
    if (!existsSync(file)) throw new Error(`${verb} found no file ${JSON.stringify(path)} in the workspace to pick.\n${await this.describe()}`);
    const name = basename(path);
    const composerArea = this.composerArea();
    await this.press(verb, ADD_MENU, composerArea.getByRole('button', { name: ADD_MENU, exact: true }));
    const chooser = this.page.waitForEvent('filechooser', { timeout: TIMEOUTS.wait });
    await this.press(verb, 'Files in the Add menu', composerArea.getByRole('menuitem', { name: ADD_FILES }));
    await (await chooser).setFiles(file);
    const inline = this.composer().locator(`[data-attachment-name=${quoted(name)}]`);
    return this.wait(`the message input to show ${JSON.stringify(name)} after ${JSON.stringify(before)}`, async () => {
      const held = await this.composerText();
      return (await inline.count()) > 0 && held.startsWith(before) && held.endsWith(name) ? held : undefined;
    });
  }

  async sendSkillWithGoalArmed(name: string, args?: string): Promise<void> {
    await this.assertTurnRunning('sendSkillWithGoalArmed()');
    await this.assertEmptyInput('sendSkillWithGoalArmed()');
    const current = await this.goalPillName();
    if (current !== undefined) throw new Error(`sendSkillWithGoalArmed() needs a session without a goal, but it shows ${JSON.stringify(current)}.\n${await this.describe()}`);
    await this.chooseGoalMode('sendSkillWithGoalArmed()');
    await this.focusComposer('sendSkillWithGoalArmed()');
    const typed = args === undefined ? `${SKILL_COMMAND}${name}` : `${SKILL_COMMAND}${name} ${args}`;
    await this.page.keyboard.type(typed);
    await this.wait(`the message input to hold ${JSON.stringify(typed)}`, async () => ((await this.composerText()) === typed ? true : undefined));
    await this.page.keyboard.press('Enter');
    await this.wait(`the product to take ${JSON.stringify(typed)} out of the message input`, async () => ((await this.composerText()) === '' ? true : undefined));
  }

  async queueRefused(command: string, notice: string): Promise<void> {
    await this.assertTurnRunning('queueRefused()');
    await this.assertEmptyInput('queueRefused()');
    if (await this.queueShown()) throw new Error(`queueRefused() needs an empty queue to tell that nothing joined it.\n${await this.describe()}`);
    await this.press('queueRefused()', 'the message input', this.composer());
    await this.page.keyboard.type(command);
    await this.wait(`the message input to hold ${JSON.stringify(command)}`, async () => ((await this.composerText()) === command ? true : undefined));
    await this.page.keyboard.press('ControlOrMeta+Enter');
    const shown = this.notices(notice);
    const outcome = await this.settle(
      `the product to answer the queue key on ${JSON.stringify(command)}`,
      async () => (await shown.count()) > 0 || (await this.queueShown()) || (await this.composerText()) !== command,
    );
    if (await this.queueShown()) throw new Error(`queueRefused() expected ${JSON.stringify(command)} to stay out of the queue, but the product queued it.\n${await this.describe()}`);
    const held = await this.composerText();
    if (held !== command) throw new Error(`queueRefused() expected ${JSON.stringify(command)} to stay in the message input, but it holds ${JSON.stringify(held)}.\n${await this.describe()}`);
    if (outcome === 'over' || (await shown.count()) !== 1) {
      throw new Error(`queueRefused() expected one notice showing ${JSON.stringify(notice)}; the notices on screen are ${JSON.stringify(await this.notices().allTextContents())}.\n${await this.describe()}`);
    }
  }

  async steer(text: string): Promise<void> {
    await this.assertTurnRunning('steer()');
    await this.assertEmptyInput('steer()');
    if (await this.queueShown()) {
      throw new Error(
        `steer() needs an empty queue: with messages queued, Ctrl+S on the terminal UI steers the whole queue into the turn along with this message, while Desktop and Web steer only this one. Let the queue run first.\n${await this.describe()}`,
      );
    }
    const latest = await this.latestUserPosition();
    await this.press('steer()', 'the message input', this.composer());
    await this.page.keyboard.type(text);
    await this.page.keyboard.press('Enter');
    await this.waitForSteer('steer()', latest, text);
  }

  async steerOffline(text: string, attachment?: string): Promise<void> {
    const verb = 'steerOffline()';
    await this.assertTurnRunning(verb);
    await this.assertEmptyInput(verb);
    const latest = await this.latestUserPosition();
    const failures = this.notices(CANNOT_CONNECT).filter({ hasText: NO_SERVICE });
    await this.closeNotices(`the ${JSON.stringify(CANNOT_CONNECT)} notices left from earlier`, failures);
    if (attachment !== undefined && (await this.pickAttachment(verb, attachment)) === 'inline') {
      throw new Error(`${verb} picked ${JSON.stringify(attachment)}, but the product put it into the message text instead of the ${MEDIA_RAIL}.\n${await this.describe()}`);
    }
    await this.typeMessage(verb, text);
    await this.page.context().setOffline(true);
    try {
      await this.page.keyboard.press('Enter');
      await this.wait(`a ${JSON.stringify(CANNOT_CONNECT)} notice about ${JSON.stringify(text)}`, async () => ((await failures.count()) > 0 ? true : undefined));
      await this.wait(`${JSON.stringify(text)} to leave the conversation and come back to the message input`, async () =>
        (await this.userMessages(latest + 1, text).count()) === 0 && (await this.composerText()) === text ? true : undefined,
      );
      if (attachment !== undefined) {
        const railed = this.railedAttachment(basename(attachment));
        await this.wait(`${JSON.stringify(attachment)} to come back to the ${MEDIA_RAIL}`, async () => ((await railed.count()) === 1 ? true : undefined));
      }
    } finally {
      await this.page.context().setOffline(false);
    }
  }

  async expectComposerLayout(): Promise<void> {
    const workbar = this.page.locator(`.dock-workbar${SHOWN}`).first();
    if (!(await workbar.isVisible())) {
      throw new Error(`expectComposerLayout() found no work pills above the message input; start a background task first.\n${await this.describe()}`);
    }
    const card = this.page.locator(`.composer-card${SHOWN}`).first();
    const tip = this.page
      .getByRole('status')
      .and(this.page.locator(SHOWN))
      .filter({ hasText: RUNNING_STEER_TIP })
      .first();
    let previous = '';
    const { problem } = await this.wait('the message input below the work pills to settle', async (): Promise<{ readonly problem: string | null } | undefined> => {
      const workbarBox = await workbar.boundingBox();
      const cardBox = await card.boundingBox();
      if (workbarBox === null || cardBox === null) return undefined;
      const tipShown = await tip.isVisible();
      if (tipShown) await (await reach(tip)).hover({ trial: true });
      const tipBox = tipShown ? await tip.boundingBox() : null;
      const reading = JSON.stringify({ workbarBox, cardBox, tipBox });
      if (reading !== previous) {
        previous = reading;
        return undefined;
      }
      if (tipBox === null) {
        const gap = cardBox.y - (workbarBox.y + workbarBox.height);
        const problem =
          Math.abs(gap - 4) < 1
            ? null
            : `expectComposerLayout() expected a 4px gap from the work pills to the message input without the steer tip, got ${gap}px (${reading}).`;
        return { problem };
      }
      const leftDiff = tipBox.x - cardBox.x;
      const widthDiff = tipBox.width - cardBox.width;
      const rightDiff = tipBox.x + tipBox.width - (cardBox.x + cardBox.width);
      const topGap = tipBox.y - (workbarBox.y + workbarBox.height);
      const bottomGap = cardBox.y - (tipBox.y + tipBox.height);
      if (Math.abs(leftDiff) >= 1 || Math.abs(widthDiff) >= 1 || Math.abs(rightDiff) >= 1) {
        return {
          problem: `expectComposerLayout() expected the steer tip to match the message input width, got leftDiff=${leftDiff}px, widthDiff=${widthDiff}px, rightDiff=${rightDiff}px (${reading}).`,
        };
      }
      const problem =
        Math.abs(topGap - 8) < 1 && Math.abs(bottomGap - 8) < 1
          ? null
          : `expectComposerLayout() expected 8px gaps above and below the steer tip, got topGap=${topGap}px, bottomGap=${bottomGap}px (${reading}).`;
      return { problem };
    });
    if (problem !== null) throw new Error(problem);
  }

  async expectTurnChanges(files: TurnChanges, control?: Control<TurnChanges>): Promise<void> {
    const verb = 'expectTurnChanges()';
    const wanted = wantedTurnCard(files);
    const alternative = control && wantedTurnCard(control.against);
    await observe<TurnCardReading | null>(`the newest file change card to show ${describeTurnCard(wanted)}`, {
      read: () => this.turnCardReading(),
      matches: card => JSON.stringify(card) === JSON.stringify(wanted),
      alternative: control && (card => JSON.stringify(card) === JSON.stringify(alternative)),
      difference: async card => `${verb} wanted ${describeTurnCard(wanted)}, but the conversation shows ${describeTurnCard(card)}.\n${await this.describe()}`,
    });
    if (wanted === null) return;
    const card = this.conversation().locator(TURN_FILES).last();
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: TURN_DIFF_TAB, exact: true });
    try {
      for (const [path, change] of Object.entries(files)) {
        await this.press(verb, path, card.getByRole('button', { name: path, exact: true }));
        await this.expectDiff(verb, `the Turn Diff of ${JSON.stringify(path)}`, panel, path, change, control?.against[path], false);
      }
    } finally {
      if ((await tab.count()) > 0) await this.press(verb, CLOSE_TAB, this.panelTabClose(tab.first()));
    }
  }

  async expectGitChanges(files: GitChanges, control?: Control<GitChanges>): Promise<void> {
    const verb = 'expectGitChanges()';
    const panel = await this.openChanges(verb);
    await this.waitForChanges(verb, panel);
    const wanted = wantedGitList(files);
    const alternative = control && wantedGitList(control.against);
    await observe(`the Changes view to show ${describeGitList(wanted)}`, {
      read: () => this.gitListReading(panel),
      matches: list => JSON.stringify(list) === JSON.stringify(wanted),
      alternative: control && (list => JSON.stringify(list) === JSON.stringify(alternative)),
      waitForRefresh: true,
      difference: async list => `${verb} wanted the Changes view to show ${describeGitList(wanted)}, but it shows ${describeGitList(list)}.\n${await this.describe()}`,
    });
    for (const [path, change] of Object.entries(files)) {
      const card = panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(path)}]`);
      await card.scrollIntoViewIfNeeded({ timeout: TIMEOUTS.wait });
      const expand = card.getByRole('button', { name: `${CHANGES_EXPAND} ${path.split('/').at(-1) ?? path}`, exact: true, expanded: false });
      if ((await expand.count()) > 0) await this.press(verb, CHANGES_EXPAND, expand);
      await this.expectDiff(verb, `the Changes diff of ${JSON.stringify(path)}`, card, path, change, control?.against[path], true, cardChangesShown);
    }
    if (!wanted.clean) {
      const lines = Object.values(files).map(changedLinesOf);
      const total = (side: keyof ChangedLines): number => lines.reduce((sum, change) => sum + change[side].length, 0);
      const totals = `+${total('added')} −${total('removed')}`;
      await this.wait(`the Changes view to count ${totals} in all`, async () =>
        squashed((await panel.locator(CHANGES_TOTALS).locator('span').allTextContents()).join(' ')) === squashed(totals) ? true : undefined);
    }
  }

  async selectChangesScope(scope: ChangesScope): Promise<void> {
    const verb = 'selectChangesScope()';
    const panel = await this.openChanges(verb);
    const name = CHANGES_SCOPES[scope];
    const button = panel.locator(CHANGES_SCOPE_BUTTON);
    await this.press(verb, 'the scope button', button);
    await this.press(verb, name, this.page.getByRole('menuitemradio', { name: startingWith(name) }));
    await this.wait(`the Changes view to switch to ${name}`, async () => (squashed((await button.textContent()) ?? '').startsWith(name) ? true : undefined));
  }

  async expectUnchangedLines(path: string, lines: readonly string[]): Promise<void> {
    const verb = 'expectUnchangedLines()';
    const panel = await this.openChanges(verb);
    const context = panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(path)}]`).locator(CHANGES_CONTEXT);
    let shown: string[] = [];
    try {
      await until(
        `the diff of ${JSON.stringify(path)} to show ${lines.length} unchanged lines`,
        async () => {
          shown = await context.allTextContents();
          return JSON.stringify(shown) === JSON.stringify(lines) ? true : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      throw new Error(`${verb} wanted ${JSON.stringify(path)} to show ${lines.length} unchanged lines, but it shows ${shown.length}: missing ${JSON.stringify(lines.filter((line) => !shown.includes(line)))}, unexpected ${JSON.stringify(shown.filter((line) => !lines.includes(line)))}.\n${await this.describe()}`, { cause });
    }
  }

  async expandUnchangedLines(path: string, lines: readonly string[]): Promise<void> {
    const verb = 'expandUnchangedLines()';
    const panel = await this.openChanges(verb);
    const card = panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(path)}]`);
    const label = lines.length === 1 ? '1 unchanged line' : `${lines.length} unchanged lines`;
    const context = async (): Promise<string[]> => card.locator(CHANGES_CONTEXT).allTextContents();
    const button = card.getByRole('button', { name: label, exact: true });
    const gaps = async (): Promise<string[]> => (await card.getByRole('button', { name: CHANGES_GAP }).allTextContents()).map(squashed);
    const before = await gaps();
    await this.press(verb, JSON.stringify(label), button);
    let shown: string[] = [];
    try {
      await until(
        `the diff of ${JSON.stringify(path)} to show its ${label}`,
        async () => {
          shown = await context();
          return (await button.count()) === 0 && lines.every((line) => shown.includes(line)) ? true : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      const missing = lines.filter((line) => !shown.includes(line));
      throw new Error(`${verb} pressed ${JSON.stringify(label)} in ${JSON.stringify(path)}, but it still hides ${JSON.stringify(missing)}.\n${await this.describe()}`, { cause });
    }
    const others = before.filter((gap) => gap !== label);
    const left = await gaps();
    if (JSON.stringify(left) !== JSON.stringify(others)) {
      throw new Error(`${verb} pressed ${JSON.stringify(label)} in ${JSON.stringify(path)}, and the other folded parts changed from ${JSON.stringify(others)} to ${JSON.stringify(left)}.\n${await this.describe()}`);
    }
  }

  async startChangesComment(path: string, lines: ChangesCommentLines, text: string): Promise<void> {
    const verb = 'startChangesComment()';
    const panel = await this.openChanges(verb);
    const line = typeof lines === 'string' ? lines : lines.from;
    const row = this.changesRow(panel, path, line);
    const box = panel.locator(COMMENT_BOX);
    try {
      await row.hover({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} found no line ${JSON.stringify(line)} in the diff of ${JSON.stringify(path)}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    const button = row.getByRole('button', { name: COMMENT_ON_LINE }).last();
    if (typeof lines === 'string') await this.press(verb, `the comment button on ${JSON.stringify(line)}`, button);
    else await this.dragCommentButton(verb, button, this.changesRow(panel, path, lines.to), lines.to);
    await this.wait('the comment box to open', async () => ((await box.getByRole('textbox').isVisible()) ? true : undefined));
    await box.getByRole('textbox').pressSequentially(text, { timeout: TIMEOUTS.wait });
  }

  private async dragCommentButton(verb: string, button: Locator, last: Locator, to: string): Promise<void> {
    const [from, end] = [await button.boundingBox(), (await last.count()) === 0 ? null : await last.boundingBox()];
    if (from === null || end === null) throw new Error(`${verb} found no line ${JSON.stringify(to)} on the screen to drag the comment button to.\n${await this.describe()}`);
    await this.page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(from.x + from.width / 2, end.y + end.height / 2, { steps: 8 });
    await this.page.mouse.up();
    await this.wait('the comment box to name a range of lines', async () => ((await this.page.locator(COMMENT_BOX).getByText(COMMENT_RANGE).count()) > 0 ? true : undefined));
  }

  async sendChangesComment(message: string, before?: ClickBeforeTyping): Promise<void> {
    const verb = 'sendChangesComment()';
    const panel = await this.openChanges(verb);
    const box = panel.locator(COMMENT_BOX);
    if ((await box.count()) === 0) throw new Error(`${verb} found no comment to send in the Changes view.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    await this.press(verb, 'the button that attaches the comment', box.getByRole('button', { name: ADD_COMMENT }));
    await this.wait('the message input to hold the comment', async () => ((await this.composerText()) !== '' && (await box.count()) === 0 ? true : undefined));
    const messages = await this.conversationSize();
    const held = await this.composerText();
    await this.wait('the cursor to follow the comment into the message input', async () => ((await this.composer().and(this.page.locator(':focus')).count()) > 0 ? true : undefined));
    const pill = this.composer().locator(COMMENT_PILL);
    const [input, label] = [await this.composer().boundingBox(), await pill.boundingBox()];
    if (input === null || label === null) throw new Error(`${verb} found no comment in the message input.\n${await this.describe()}`);
    if (label.x < input.x - 0.5 || label.x + label.width > input.x + input.width + 0.5) throw new Error(`${verb} found the comment ${label.width} px wide in a message input of ${input.width} px, so part of it is cut off.\n${await this.describe()}`);
    if (before === 'click the input') await this.composer().click({ timeout: TIMEOUTS.wait });
    else if (before === 'nudge the comment') {
      const [x, y] = [label.x + label.width / 2, label.y + label.height / 2];
      await this.page.mouse.move(x, y);
      await this.page.mouse.down();
      await this.page.mouse.move(x + NUDGE_PX, y, { steps: NUDGE_PX });
      await this.page.mouse.up();
    } else if (before !== undefined) await pill.click({ clickCount: before === 'click the comment' ? 1 : 3, timeout: TIMEOUTS.wait });
    await this.page.keyboard.type(message);
    if (!(await this.composerText()).includes(held)) throw new Error(`${verb} typed the message, and the comment left the message input.\n${await this.describe()}`);
    if (!(await this.composerText()).endsWith(message)) throw new Error(`${verb} typed ${JSON.stringify(message)}, but it is not at the end of the message input.\n${await this.describe()}`);
    await this.pressSend();
    await this.wait('the comment and its message to appear in the conversation', async () => ((await this.conversationSize()) > messages ? true : undefined));
    this.steered = [];
  }

  async compareChangesWith(ref: string, answer: ChangesBaseAnswer): Promise<void> {
    const verb = 'compareChangesWith()';
    const panel = await this.openChanges(verb);
    const button = panel.locator(CHANGES_BASE_BUTTON);
    if ((await button.count()) === 0) throw new Error(`${verb} needs the branch scope: the Changes view shows no base to change.\n${await this.describe()}`);
    const base = async (): Promise<string> => squashed((await button.textContent()) ?? '');
    const before = await base();
    await this.press(verb, 'the base button', button);
    const search = this.page.getByPlaceholder(CHANGES_BASE_SEARCH, { exact: true });
    await search.fill(ref, { timeout: TIMEOUTS.wait });
    await search.press('Enter');
    const problem = this.page.getByRole('status').getByText(`No branch, tag or commit named “${ref}”.`, { exact: true });
    const said = await this.wait(`the Changes view to answer whether ${JSON.stringify(ref)} exists`, async () => {
      if ((await problem.count()) > 0) return 'not found' as const;
      return (await search.count()) === 0 ? ('found' as const) : undefined;
    });
    if (said !== answer) throw new Error(`${verb} wanted ${JSON.stringify(ref)} to be ${answer}, but the Changes view says it is ${said}.\n${await this.describe()}`);
    if (answer === 'not found') {
      const kept = await search.inputValue();
      if (kept !== ref) throw new Error(`${verb} wanted the menu to keep ${JSON.stringify(ref)}, but it holds ${JSON.stringify(kept)}.\n${await this.describe()}`);
      await search.press('Escape');
      await search.press('Escape');
      await this.wait('the base menu to close', async () => ((await search.count()) === 0 ? true : undefined));
    }
    const wanted = answer === 'found' ? ref : before;
    await this.wait(`the Changes view to compare with ${wanted}`, async () => ((await base()).endsWith(wanted) ? true : undefined));
  }

  async expectChangesKeptAcrossTabs(path: string): Promise<void> {
    const verb = 'expectChangesKeptAcrossTabs()';
    const panel = await this.openChanges(verb);
    const card = panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(path)}]`);
    if ((await card.count()) === 0) throw new Error(`${verb} found no ${JSON.stringify(path)} in the Changes view.\n${await this.describe()}`);
    const name = path.split('/').at(-1) ?? path;
    const tree = panel.getByRole('complementary', { name: CHANGES_TREE, exact: true });
    const filter = tree.getByRole('textbox');
    const box = panel.locator(COMMENT_BOX).getByRole('textbox');
    const fold = card.getByRole('button', { name: `Collapse ${name}`, exact: true });
    const other = panel.getByRole('tab', { name, exact: true });
    const fileShown = async (): Promise<true | undefined> => ((await panel.locator(CHANGES_LIST).count()) === 0 ? true : undefined);

    await this.press(verb, OPEN_FILE_IN_TAB, card.getByRole('button', { name: OPEN_FILE_IN_TAB, exact: true }));
    await this.wait(`the tab of ${JSON.stringify(path)} to open`, fileShown);
    await this.openChanges(verb);
    await this.press(verb, `Collapse ${name}`, fold);
    const treeWasOpen = await tree.isVisible();
    if (!treeWasOpen) await this.toggleChangesTree(verb, panel);
    await this.wait('the file tree to slide all the way into the panel', async () => ((await this.isInside(panel, tree)) ? true : undefined));
    await filter.fill(name, { timeout: TIMEOUTS.wait });
    const reading = async (): Promise<string> =>
      JSON.stringify({
        tree: await tree.boundingBox(),
        filter: (await filter.count()) > 0 ? await filter.inputValue() : null,
        folded: (await fold.count()) === 0,
        card: await card.boundingBox(),
        comment: (await box.count()) > 0 ? await box.inputValue() : null,
      });
    let before = '';
    await this.wait('the file tree to stop moving', async () => {
      const last = before;
      before = await reading();
      return before === last ? true : undefined;
    });

    await this.press(verb, `the tab of ${JSON.stringify(path)}`, other);
    await this.wait(`the tab of ${JSON.stringify(path)} to show`, fileShown);
    await this.openChanges(verb);
    const after = await reading();
    if (after !== before) throw new Error(`${verb} left the Changes view as ${before}, but it came back as ${after}.\n${await this.describe()}`);

    await filter.fill('', { timeout: TIMEOUTS.wait });
    if (!treeWasOpen) await this.toggleChangesTree(verb, panel);
    await this.press(verb, `Expand ${name}`, card.getByRole('button', { name: `Expand ${name}`, exact: true }));
    await this.press(verb, CLOSE_TAB, this.panelTabClose(other));
  }

  private async isInside(area: Locator, part: Locator): Promise<boolean> {
    const [outer, inner] = [await area.boundingBox(), await part.boundingBox()];
    return outer !== null && inner !== null && inner.x >= outer.x - 0.1 && inner.x + inner.width <= outer.x + outer.width + 0.1;
  }

  async expectChangesComment(text: string, place: ChangesCommentPlace): Promise<void> {
    const verb = 'expectChangesComment()';
    const panel = await this.openChanges(verb);
    const box = panel.locator(COMMENT_BOX);
    const wanted = place === 'line gone' ? `a note that the line is gone` : `the line ${JSON.stringify(place.line)} of ${JSON.stringify(place.path)}`;
    let shown = 'no comment box';
    try {
      await until(
        `the comment ${JSON.stringify(text)} to stay open with ${wanted}`,
        async () => {
          if ((await box.count()) !== 1) {
            shown = 'no comment box';
            return undefined;
          }
          const held = await box.getByRole('textbox').inputValue({ timeout: TIMEOUTS.wait });
          const gone = (await box.getByText(COMMENT_LINE_GONE, { exact: true }).count()) > 0;
          const above = (await panel.locator(COMMENTED_CODE).allTextContents()).at(-1) ?? null;
          shown = `${JSON.stringify(held)} ${gone ? 'with a note that the line is gone' : `under ${JSON.stringify(above)}`}`;
          if (held !== text) return undefined;
          if (place === 'line gone') return gone ? true : undefined;
          return !gone && above === place.line && (await panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(place.path)}]`).locator(COMMENT_BOX).count()) === 1 ? true : undefined;
        },
        { timeoutMs: TIMEOUTS.wait },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      throw new Error(`${verb} wanted the comment ${JSON.stringify(text)} with ${wanted}, but the Changes view shows ${shown}.\n${await this.describe()}`, { cause });
    }
  }

  async refreshChanges(outcome: ChangesFreshness): Promise<void> {
    const verb = 'refreshChanges()';
    const panel = await this.openChanges(verb);
    const refreshed = panel.getByRole('status').getByText(CHANGES_REFRESHED, { exact: true });
    if ((await refreshed.count()) > 0) await this.wait('the check mark of the last refresh to go away', async () => ((await refreshed.count()) === 0 ? true : undefined));
    await this.press(verb, CHANGES_REFRESH, panel.getByRole('button', { name: CHANGES_REFRESH, exact: true }));
    const said = await this.wait('the refresh of the Changes view to end', async () => {
      if ((await refreshed.count()) > 0) return 'current' as const;
      return (await panel.locator(CHANGES_REFRESHING).count()) === 0 && (await this.changesOutdated(panel)) ? ('outdated' as const) : undefined;
    });
    if (said !== outcome || (await this.changesOutdated(panel)) !== (outcome === 'outdated')) {
      throw new Error(`${verb} wanted the refresh to end ${outcome}, but it ended ${said}.\n${await this.describe()}`);
    }
  }

  async expectChangesFreshness(state: ChangesFreshness): Promise<void> {
    const verb = 'expectChangesFreshness()';
    const panel = await this.openChanges(verb);
    const wanted = state === 'outdated';
    try {
      await until(`the Changes view to be ${state}`, async () => ((await this.changesOutdated(panel)) === wanted ? true : undefined), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      throw new Error(`${verb} wanted the Changes view to ${wanted ? 'warn' : 'stop warning'} that it may be out of date, but it ${wanted ? 'shows no warning' : 'still warns'}.\n${await this.describe()}`, { cause });
    }
  }

  private async changesOutdated(panel: Locator): Promise<boolean> {
    return (await panel.getByRole('alert').getByText(CHANGES_OUTDATED, { exact: true }).count()) > 0;
  }

  private changesRow(panel: Locator, path: string, line: string): Locator {
    const code = this.page.locator('.cdl-code').filter({ hasText: new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
    return panel.locator(`${CHANGES_FILE}[data-path=${JSON.stringify(path)}]`).locator(CHANGES_ROW).filter({ has: code }).first();
  }

  async expectChangesLayout(width: ChangesWidth): Promise<void> {
    const verb = 'expectChangesLayout()';
    const panel = await this.openChanges(verb);
    if ((await panel.locator(CHANGES_FILE).count()) === 0) {
      throw new Error(`${verb} needs a changed file with an open diff in the Changes view.\n${await this.describe()}`);
    }
    if (width === 'wide') await this.expectWideChanges(verb, panel);
    else await this.expectNarrowChanges(verb, panel);
  }

  private async windowWidth(verb: string): Promise<number> {
    const box = await this.page.locator('html').boundingBox();
    if (box === null) throw new Error(`${verb} could not measure the window.\n${await this.describe()}`);
    return box.width;
  }

  private async changesWidth(verb: string, panel: Locator): Promise<number> {
    const box = await panel.locator(CHANGES_VIEW).boundingBox();
    if (box === null) throw new Error(`${verb} found no Changes view on the screen.\n${await this.describe()}`);
    return box.width;
  }

  private async toggleChangesTree(verb: string, panel: Locator): Promise<void> {
    const fullWindow = (await this.windowWidth(verb)) >= FULL_WINDOW_FROM;
    if (fullWindow || (await this.changesWidth(verb, panel)) >= CHANGES_COMPACT_BELOW) {
      await this.press(verb, CHANGES_TREE, panel.getByRole('button', { name: CHANGES_TREE, exact: true }));
      return;
    }
    await this.pickShowFileTree(verb, panel);
  }

  private async pickShowFileTree(verb: string, panel: Locator): Promise<void> {
    const menu = await this.openChangesOptions(verb, panel);
    await this.press(verb, SHOW_FILE_TREE, menu.getByRole('menuitemcheckbox', { name: SHOW_FILE_TREE, exact: true }));
  }

  private async expectWideChanges(verb: string, panel: Locator): Promise<void> {
    await this.press(verb, EXPAND_DETAIL_PANEL, panel.getByRole('button', { name: EXPAND_DETAIL_PANEL, exact: true }));
    await this.wait('the right panel to expand', async () => ((await panel.getByRole('button', { name: COLLAPSE_DETAIL_PANEL, exact: true }).isVisible()) ? true : undefined));
    const collapse = this.page.getByRole('button', { name: COLLAPSE_SIDEBAR, exact: true });
    const sidebar = (await collapse.isVisible()) ? ((await this.page.locator(SESSION_SIDEBAR).boundingBox())?.width ?? 0) : 0;
    const sidebarInTheWay = (await this.windowWidth(verb)) - sidebar < CHANGES_WIDE_FROM;
    if (sidebarInTheWay) {
      await this.press(verb, COLLAPSE_SIDEBAR, collapse);
      await this.wait(`the Changes view to be at least ${String(CHANGES_WIDE_FROM)} pixels wide without the sidebar`, async () => ((await this.changesWidth(verb, panel)) >= CHANGES_WIDE_FROM ? true : undefined));
    }
    const tree = panel.getByRole('complementary', { name: CHANGES_TREE, exact: true });
    await this.wait('the wide Changes view to show both sides of the diff beside the file tree', async () =>
      (await panel.locator(CHANGES_SPLIT_ROW).count()) > 0 && (await tree.isVisible()) && (await panel.locator(CHANGES_TREE_OVERLAY).count()) === 0 ? true : undefined);
    await this.wait('the wide Changes toolbar to show the layout and word wrap controls', async () =>
      (await panel.getByRole('tablist', { name: CHANGES_LAYOUTS }).isVisible()) && (await panel.getByRole('button', { name: WORD_WRAP, exact: true }).isVisible()) ? true : undefined);
    const menu = await this.openChangesOptions(verb, panel);
    const repeated = await menu.getByRole('menuitemcheckbox', { name: new RegExp(`^(?:${WORD_WRAP}|${SHOW_FILE_TREE})$`) }).allTextContents();
    if (repeated.length > 0) throw new Error(`${verb} found options in the display menu that the wide toolbar already shows: ${JSON.stringify(repeated.map(squashed))}.\n${await this.describe()}`);
    await this.closeChangesOptions(panel);
    await this.pickFileInTree(verb, panel, tree, panel.locator(CHANGES_FILE).first());
    await this.pickFileInTree(verb, panel, tree, panel.locator(CHANGES_FILE).last());
    await this.expectExactFindShortcut(verb, panel);
    await this.press(verb, COLLAPSE_DETAIL_PANEL, panel.getByRole('button', { name: COLLAPSE_DETAIL_PANEL, exact: true }));
    if (sidebarInTheWay) await this.press(verb, EXPAND_SIDEBAR, this.page.getByRole('button', { name: EXPAND_SIDEBAR, exact: true }));
  }

  private async pickFileInTree(verb: string, panel: Locator, tree: Locator, card: Locator): Promise<void> {
    const list = panel.locator(CHANGES_LIST);
    const path = (await card.getAttribute('data-path')) ?? '';
    const place = async (): Promise<{ top: number; bottom: number; height: number } | undefined> => {
      const [view, at] = [await list.boundingBox(), await card.boundingBox()];
      return view === null || at === null ? undefined : { top: at.y - view.y, bottom: at.y + at.height - view.y, height: view.height };
    };
    await this.press(verb, `${path} in the file tree`, tree.locator(`[data-tip="${path}"]`));
    await this.wait(`the card of ${path} to stop at the top of the Changes view, or whole at its end`, async () => {
      const now = await place();
      if (now === undefined) return undefined;
      return Math.abs(now.top - CHANGES_CARD_GAP) <= 1 || (now.top > CHANGES_CARD_GAP && now.bottom <= now.height) ? true : undefined;
    });
  }

  private async expectExactFindShortcut(verb: string, panel: Locator): Promise<void> {
    const matches = panel.locator(JUMP_LIST);
    const input = panel.getByRole('combobox', { name: JUMP_TO_FILE, exact: true });
    await this.page.keyboard.press('ControlOrMeta+F');
    await this.wait('Jump to file to open', async () => ((await matches.isVisible()) ? true : undefined));
    await input.press('Escape', { timeout: TIMEOUTS.wait });
    await this.wait('Jump to file to close', async () => ((await matches.count()) === 0 ? true : undefined));
    await panel.locator(CHANGES_FILE).last().hover({ timeout: TIMEOUTS.wait });
    await this.page.keyboard.press('ControlOrMeta+Shift+F');
    if ((await matches.count()) > 0) throw new Error(`${verb} pressed the find shortcut together with Shift, and it opened Jump to file.\n${await this.describe()}`);
  }

  private async expectNarrowChanges(verb: string, panel: Locator): Promise<void> {
    await this.narrowDetailPanel(panel);
    const tree = panel.locator(CHANGES_TREE_OVERLAY);
    await this.wait('the narrow Changes view to show a unified diff without the file tree', async () =>
      (await panel.locator(CHANGES_UNIFIED_ROW).count()) > 0 && (await panel.locator(CHANGES_SPLIT_ROW).count()) === 0 && (await panel.getByRole('complementary', { name: CHANGES_TREE, exact: true }).count()) === 0 ? true : undefined);

    const openTree = (): Promise<void> => this.openTreeOverlay(verb, panel);
    const treeGone = (how: string): Promise<true> => this.wait(`the file tree to close after ${how}`, async () => ((await tree.count()) === 0 ? true : undefined));

    await openTree();
    const menu = await this.openChangesOptions(verb, panel);
    const covered = await coveredControls(menu.getByRole('menuitemcheckbox'));
    if (covered.length > 0) throw new Error(`${verb} found display options covered by the file tree: ${JSON.stringify(covered)}.\n${await this.describe()}`);
    await this.closeChangesOptions(panel);
    if ((await tree.count()) === 0) throw new Error(`${verb} opened and closed the display options, and the file tree closed with them.\n${await this.describe()}`);
    await tree.getByRole('textbox').press('Escape', { timeout: TIMEOUTS.wait });
    await treeGone('Esc');
    await openTree();
    await this.press(verb, 'the first file of the tree', tree.locator('button:not([aria-expanded])').first());
    await treeGone('picking a file');

    await this.pickCommit(verb, panel, this.page.getByRole('option').first());
    await this.wait('the commit card to show', async () => ((await panel.locator(COMMIT_CARD).isVisible()) ? true : undefined));
    await openTree();
    await this.wait('the file tree to start at the top of the Changes view, over the commit card', async () => {
      const [body, over, card] = [await panel.locator(CHANGES_BODY).boundingBox(), await tree.boundingBox(), await panel.locator(COMMIT_CARD).boundingBox()];
      if (body === null || over === null || card === null) return undefined;
      return Math.abs(over.y - body.y) <= 1 && Math.abs(over.height - body.height) <= 1 && over.x < card.x + card.width ? true : undefined;
    });
    await tree.getByRole('textbox').press('Escape', { timeout: TIMEOUTS.wait });
    await treeGone('Esc');
    await this.selectChangesScope('uncommitted');
  }

  async expectCommitButtonsBesideTree(subject: string): Promise<void> {
    const verb = 'expectCommitButtonsBesideTree()';
    const panel = await this.openChanges(verb);
    await this.narrowDetailPanel(panel);
    await this.pickCommit(verb, panel, this.page.getByRole('option').filter({ hasText: subject }), JSON.stringify(subject));
    const card = panel.locator(COMMIT_CARD);
    await this.press(verb, 'the commit card', card.getByRole('button', { name: subject, exact: true }));
    const copy = card.getByRole('button', { name: COPY_COMMIT_SHA, exact: true });
    await this.wait('the commit card to expand', async () => ((await copy.isVisible()) ? true : undefined));
    await this.openTreeOverlay(verb, panel);
    const tree = panel.locator(CHANGES_TREE_OVERLAY);
    const covered = await coveredControls(card.getByRole('button'));
    if (covered.length > 0) throw new Error(`${verb} found commit card buttons covered by the file tree: ${JSON.stringify(covered)}.\n${await this.describe()}`);
    for (const button of await card.getByRole('button').all()) await button.click({ trial: true, timeout: TIMEOUTS.wait });
    await tree.getByRole('textbox').press('Escape', { timeout: TIMEOUTS.wait });
    await this.wait('the file tree to close after Esc', async () => ((await tree.count()) === 0 ? true : undefined));
  }

  private async pickCommit(verb: string, panel: Locator, option: Locator, name = 'at the top of the list'): Promise<void> {
    await this.press(verb, 'the scope button', panel.locator(CHANGES_SCOPE_BUTTON));
    await this.press(verb, PICK_COMMIT, this.page.getByRole('menuitemradio', { name: startingWith(PICK_COMMIT) }));
    await this.press(verb, `the commit ${name}`, option);
  }

  private async narrowDetailPanel(panel: Locator): Promise<void> {
    const divider = panel.getByRole('separator', { name: DETAIL_PANEL_DIVIDER, exact: true });
    await divider.focus({ timeout: TIMEOUTS.wait });
    const aside = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    await this.wait('the right panel to shrink to its narrowest width', async () => {
      const now = await divider.getAttribute('aria-valuenow');
      const box = await aside.boundingBox();
      if (box === null || Math.abs(box.width - Number(now)) > 1) return undefined;
      if (now === (await divider.getAttribute('aria-valuemin'))) return true;
      await this.page.keyboard.press('Shift+ArrowRight');
      return undefined;
    });
  }

  private async openTreeOverlay(verb: string, panel: Locator): Promise<void> {
    await this.pickShowFileTree(verb, panel);
    await this.wait('the file tree to open over the diff', async () => ((await panel.locator(CHANGES_TREE_OVERLAY).isVisible()) ? true : undefined));
  }

  private async openChangesOptions(verb: string, panel: Locator): Promise<Locator> {
    await this.press(verb, CHANGES_OPTIONS, panel.getByRole('button', { name: CHANGES_OPTIONS, exact: true }));
    const menu = this.page.locator(CHANGES_OPTIONS_MENU);
    await this.wait('the display options to open', async () => ((await menu.isVisible()) ? true : undefined));
    return menu;
  }

  private async closeChangesOptions(panel: Locator): Promise<void> {
    await panel.getByRole('button', { name: CHANGES_OPTIONS, exact: true }).click({ timeout: TIMEOUTS.wait });
    await this.wait('the display options to close', async () => ((await this.page.locator(CHANGES_OPTIONS_MENU).count()) === 0 ? true : undefined));
  }

  private async openChanges(verb: string): Promise<Locator> {
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: CHANGES_TAB, exact: true });
    const selected = panel.getByRole('tab', { name: CHANGES_TAB, exact: true, selected: true });
    if ((await selected.count()) === 0) {
      if ((await tab.count()) > 0) {
        await this.press(verb, CHANGES_TAB, tab.first());
      } else {
        await this.focusComposer(verb);
        await this.page.keyboard.press(CHANGES_SHORTCUT);
      }
      await this.wait('the Changes tab to open', async () => ((await selected.count()) > 0 ? true : undefined));
    }
    return panel;
  }

  private async waitForChanges(verb: string, panel: Locator): Promise<void> {
    const loaded = panel.locator(CHANGES_LIST).or(panel.locator(CHANGES_NOTICE).filter({ hasNotText: CHANGES_LOADING }));
    try {
      await loaded.first().waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    } catch (cause) {
      throw new Error(`${verb} found the Changes view still loading: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  private async turnCardReading(): Promise<TurnCardReading | null> {
    const cards = this.conversation().locator(TURN_FILES);
    const count = await cards.count();
    if (count === 0) return null;
    const card = cards.nth(count - 1);
    const title = squashed((await card.locator(TURN_FILES_TITLE).allTextContents()).join(''));
    const files: string[] = [];
    for (const row of await card.getByRole('listitem').all()) {
      const [path] = await attributesOf(row.locator(TURN_FILE), 'aria-label');
      files.push(`${path ?? '?'} ${(await row.locator(TURN_FILE_STATS).allTextContents()).join('')}`);
    }
    return { title, files: files.toSorted() };
  }

  private async gitListReading(panel: Locator): Promise<GitListReading> {
    const files = await panel.locator(CHANGES_FILE).evaluateAll(
      (cards, status) => cards.map((card) => `${[...card.querySelectorAll(status)].map((badge) => badge.textContent ?? '').join('')} ${card.getAttribute('data-path') ?? '?'}`),
      CHANGES_STATUS,
    );
    return {
      count: squashed((await panel.locator(CHANGES_COUNT).allTextContents()).join('')),
      files: files.toSorted(),
      clean: (await panel.getByText(CHANGES_CLEAN, { exact: true }).count()) > 0,
    };
  }

  private async expectDiff(
    verb: string, label: string, panel: Locator, path: string, change: FileChange, alternative: FileChange | undefined, waitForRefresh: boolean,
    read: (scope: Locator) => Promise<ChangedLines | undefined> = diffChanges,
  ): Promise<void> {
    const wanted = changedLinesOf(change);
    const matches = (lines: ChangedLines, expected: ChangedLines) => sameRows(lines.added, expected.added) && sameRows(lines.removed, expected.removed);
    await observe(`${label} to show its changed lines`, {
      read: async () => {
        if ((await panel.getByText(endingInPath(path)).count()) === 0) return undefined;
        return read(panel);
      },
      matches: lines => matches(lines, wanted),
      alternative: alternative && (lines => matches(lines, changedLinesOf(alternative))),
      waitForRefresh,
      difference: async lines => `${verb} opened ${label}, which shows:\n${describeChanges(lines)}\nbut wanted:\n${describeChanges(wanted)}\n${await this.describe()}`,
    });
  }

  async background(): Promise<void> {
    if (await this.questionShown()) throw new Error(`background() cannot move a command: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (await this.approvalShown()) throw new Error(`background() cannot move a command while an approval is pending; answer it with approve() or reject() first.\n${await this.describe()}`);
    const button = this.turnItems().getByRole('button', { name: TO_BACKGROUND, exact: true });
    const offered = await button.count();
    if (offered !== 1) throw new Error(`background() found no running command to move to the background: ${offered} command card(s) offer ${TO_BACKGROUND}.\n${await this.describe()}`);
    await this.press('background()', TO_BACKGROUND, button);
    await this.wait('the command to move to the background', async () => ((await button.count()) === 0 ? true : undefined));
  }

  async expectTask({ description, status, output }: TaskExpectation, control?: Control<readonly string[]>): Promise<void> {
    const pill = this.page.getByRole('button', { name: TASKS_PILL }).first();
    if ((await pill.count()) === 0) throw new Error(`expectTask() found no background tasks: the conversation shows no tasks button.\n${await this.describe()}`);
    const opened = (await pill.getAttribute('aria-pressed')) === 'true';
    if (!opened) await this.press('expectTask()', 'the background tasks', pill);
    const entry = this.page.getByRole('button', { name: description, exact: true }).last();
    try {
      if ((await this.settle(`the task ${JSON.stringify(description)} in the task list`, async () => (await entry.count()) > 0)) === 'over' && (await entry.count()) === 0) {
        const listed = await this.page.getByRole('button', { name: TASKS_PILL }).first().textContent();
        throw new Error(`expectTask() found no task described as ${JSON.stringify(description)} (${String(listed)}).\n${await this.describe()}`);
      }
      const shown = await entry.locator('xpath=..').getByRole('img').first().getAttribute('aria-label');
      if (shown !== RENDERER_TASK_STATUS[status]) {
        throw new Error(`expectTask() found ${JSON.stringify(description)} ${String(shown)}, not ${RENDERER_TASK_STATUS[status]}.\n${await this.describe()}`);
      }
      if (output !== undefined) await this.expectTaskOutput(description, entry, output, control);
    } finally {
      if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press('expectTask()', 'the background tasks, to close them', pill);
    }
  }

  async openTask(description: string): Promise<void> {
    const verb = `openTask(${JSON.stringify(description)})`;
    const pill = this.page.locator(`.dock-workbar${SHOWN}`).getByRole('button', { name: TASKS_PILL }).first();
    if ((await pill.count()) === 0) throw new Error(`${verb} found no background tasks: the conversation shows no tasks button.\n${await this.describe()}`);
    const opened = (await pill.getAttribute('aria-pressed')) === 'true';
    if (!opened) await this.press(verb, 'the background tasks', pill);
    const entry = this.page.locator(`.dock-work-panel${SHOWN}`).getByRole('button', { name: description, exact: true });
    const count = await entry.count();
    if (count !== 1) {
      const names = await this.page.locator(`.dock-work-panel${SHOWN} ${TASK_NAMES}`).allTextContents();
      if (!opened) await this.press(verb, 'the background tasks, to close them', pill);
      throw new Error(`${verb} found ${count} tasks it can open as ${JSON.stringify(description)}; the task list shows ${JSON.stringify(names.map((name) => name.trim()))}.\n${await this.describe()}`);
    }
    await this.press(verb, description, entry);
    if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press(verb, 'the background tasks, to close them', pill);
    const tab = this.page.getByRole('complementary', { name: DETAIL_PANEL }).getByRole('tab', { name: description, exact: true });
    await this.wait(`the tab of ${JSON.stringify(description)} to open in the detail panel`, async () => ((await tab.getAttribute('aria-selected')) === 'true' ? true : undefined));
  }

  async expectTaskPanel({ description, output }: TaskPanelExpectation, control?: Control<readonly string[]>): Promise<void> {
    const verb = `expectTaskPanel(${JSON.stringify(description)})`;
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: description, exact: true });
    const selected = async (): Promise<boolean> => (await tab.count()) === 1 && (await tab.getAttribute('aria-selected')) === 'true';
    if ((await this.settle(`the open tab of ${JSON.stringify(description)} in the detail panel`, selected)) === 'over' && !(await selected())) {
      const tabs = await panel.getByRole('tab').allTextContents();
      throw new Error(`${verb} found no open tab of the task in the detail panel; its tabs are ${JSON.stringify(tabs.map((name) => name.trim()))}.\n${await this.describe()}`);
    }
    await observe(`the open tab of ${JSON.stringify(description)} to show its whole output`, {
      read: () => this.taskLines(panel, tab),
      matches: lines => sameRows(lines, output.map(line => line.trim())),
      alternative: control && (lines => sameRows(lines, control.against)),
      difference: async lines => `${verb} wanted the output ${JSON.stringify(output)}, but the open tab shows ${JSON.stringify(lines)}.\n${await this.describe()}`,
    });
  }

  private async taskLines(panel: Locator, tab: Locator): Promise<string[] | undefined> {
    if ((await tab.count()) !== 1 || (await tab.getAttribute('aria-selected')) !== 'true') return undefined;
    const content = panel.locator(`[data-panel-content]${SHOWN} ${TASK_OUTPUT}`);
    return content.evaluateAll((areas, placeholder) => {
      const area = areas.length === 1 ? areas[0] : undefined;
      if (!area || area.querySelector(placeholder)) return undefined;
      return [...area.children].map(row => row.textContent?.trim() ?? '');
    }, TASK_OUTPUT_PLACEHOLDER);
  }

  async expectSubagents(agents: readonly SubagentExpectation[], control?: Control<readonly SubagentExpectation[]>): Promise<void> {
    const verb = 'expectSubagents()';
    const pill = this.page.locator(`.dock-workbar${SHOWN}`).getByRole('button', { name: SUBAGENT_PILL }).first();
    const running = agents.filter(({ status }) => status === 'running').length;
    const wanted = agents.length === 0 ? null : running === 0 ? 'Background Agent' : `Background Agent ${running} running`;
    const label = async (): Promise<string | null> => ((await pill.count()) === 0 ? null : ((await pill.getAttribute('aria-label')) ?? (await pill.innerText()).trim()));
    const button = (text: string | null): string => (text === null ? 'no Background Agent button' : `the button ${JSON.stringify(text)}`);
    if ((await this.settle(`${button(wanted)} above the message input`, async () => (await label()) === wanted, [pill])) === 'over') {
      throw new Error(`${verb} wanted ${button(wanted)}, but the conversation shows ${button(await label())}.\n${await this.describe()}`);
    }
    if (wanted === null) return;
    const rows = (items: readonly SubagentExpectation[]) => items.map(({ description, status }) => `${description}: ${RENDERER_TASK_STATUS[status]}`).toSorted();
    const listed = rows(agents);
    const opened = (await pill.getAttribute('aria-pressed')) === 'true';
    if (!opened) await this.press(verb, wanted, pill);
    try {
      await observe(`the background agents to be ${listed.join(', ')}`, {
        read: () => this.page.locator(`.dock-work-panel${SHOWN} ${SUBAGENT_CARDS}`).evaluateAll((cards) =>
          cards.map((card) => `${card.querySelector('.sg-name')?.textContent?.trim() ?? ''}: ${card.querySelector('.sg-state')?.textContent?.trim() ?? ''}`).toSorted(),
        ),
        matches: shown => sameRows(shown, listed),
        alternative: control && (shown => sameRows(shown, rows(control.against))),
        difference: async shown => `${verb} wanted the background agents ${JSON.stringify(listed)}, but the list shows ${JSON.stringify(shown)}.\n${await this.describe()}`,
      });
    } finally {
      if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press(verb, `${wanted}, to close it`, pill);
    }
  }

  async expectSubagentConversation(description: string, { from, replies }: SubagentConversation, control?: Control<readonly string[]>): Promise<void> {
    const verb = `expectSubagentConversation(${JSON.stringify(description)})`;
    if (from === 'dock') {
      const pill = this.page.locator(`.dock-workbar${SHOWN}`).getByRole('button', { name: SUBAGENT_PILL }).first();
      if ((await pill.count()) === 0) throw new Error(`${verb} found no background agents to open: the conversation shows no Background Agent button.\n${await this.describe()}`);
      const opened = (await pill.getAttribute('aria-pressed')) === 'true';
      if (!opened) await this.press(verb, 'the background agents', pill);
      const entry = this.page.locator(`.dock-work-panel${SHOWN}`).getByRole('button', { name: description, exact: true });
      const count = await entry.count();
      if (count !== 1) {
        const names = await this.page.locator(`.dock-work-panel${SHOWN} ${SUBAGENT_CARDS} .sg-name`).allTextContents();
        if (!opened) await this.press(verb, 'the background agents, to close them', pill);
        throw new Error(`${verb} found ${count} background agents it can open as ${JSON.stringify(description)}; the list shows ${JSON.stringify(names.map((name) => name.trim()))}.\n${await this.describe()}`);
      }
      await this.press(verb, description, entry);
      if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press(verb, 'the background agents, to close them', pill);
    } else {
      const card = this.conversation()
        .getByRole('button', { name: OPEN_SUBAGENT, exact: true })
        .filter({ has: this.page.locator(SUBAGENT_CARD_TITLE, { hasText: wholly(description) }) });
      const count = await card.count();
      if (count !== 1) throw new Error(`${verb} found ${count} sub agent cards for ${JSON.stringify(description)} in the conversation that open its conversation.\n${await this.describe()}`);
      await this.press(verb, description, card);
    }
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: description, exact: true });
    const flat = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();
    const wanted = replies.map(flat);
    try {
      await this.wait(`the tab of ${JSON.stringify(description)} to open in the detail panel`, async () => ((await tab.getAttribute('aria-selected')) === 'true' ? true : undefined));
      await observe(`the conversation of ${JSON.stringify(description)} to show its replies`, {
        read: async () => {
          if ((await tab.getAttribute('aria-selected')) !== 'true') return undefined;
          const texts = await panel.locator(`[data-panel-content]${SHOWN} :is(${MARKDOWN})`).evaluateAll(
            (blocks, { markdown, skipped, row, disclosure }) =>
              blocks
                .filter((block) => block.parentElement?.closest(markdown) === null && block.closest(skipped) === null && (block.closest(row)?.querySelector(disclosure) ?? null) === null)
                .map((block) => block.textContent ?? ''),
            { markdown: MARKDOWN, skipped: SUBAGENT_PROMPT, row: ROW, disclosure: DISCLOSURE },
          );
          return texts.map(flat);
        },
        matches: shown => sameRows(shown, wanted),
        alternative: control && (shown => sameRows(shown, control.against.map(flat))),
        difference: async shown => `${verb} opened the conversation from the ${from === 'dock' ? 'background agent list' : 'sub agent card'}, but its replies are ${JSON.stringify(shown)}, not ${JSON.stringify(wanted)}.\n${await this.describe()}`,
      });
    } finally {
      if ((await tab.count()) === 1) await this.press(verb, CLOSE_TAB, this.panelTabClose(tab));
    }
  }

  async stopTask(description: string): Promise<void> {
    const pill = this.page.getByRole('button', { name: TASKS_PILL }).first();
    if ((await pill.count()) === 0) throw new Error(`stopTask() found no background tasks: the conversation shows no tasks button.\n${await this.describe()}`);
    const opened = (await pill.getAttribute('aria-pressed')) === 'true';
    if (!opened) await this.press('stopTask()', 'the background tasks', pill);
    try {
      const row = this.page.getByRole('button', { name: description, exact: true }).last().locator('xpath=..');
      const stop = row.getByRole('button', { name: STOP_TASK, exact: true });
      if ((await stop.count()) === 0) {
        throw new Error(`stopTask() needs a running task described as ${JSON.stringify(description)}, but the task list offers no stop button for it.\n${await this.describe()}`);
      }
      await this.press('stopTask()', STOP_TASK, stop);
      await this.wait(`the task ${JSON.stringify(description)} to show ${RENDERER_TASK_STATUS.stopped}`, async () =>
        (await row.getByRole('img').first().getAttribute('aria-label')) === RENDERER_TASK_STATUS.stopped ? true : undefined,
      );
    } finally {
      if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press('stopTask()', 'the background tasks, to close them', pill);
    }
  }

  async expectTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void> {
    const verb = 'expectTodos()';
    const wanted = todos.length === 0 ? null : `Progress ${todos.filter(({ status }) => status === 'done').length}/${todos.length}`;
    const pill = this.page.locator(`.dock-workbar${SHOWN}`).getByRole('button', { name: TODO_PILL }).first();
    const progress = async (): Promise<string | null> => ((await pill.count()) === 0 ? null : pill.getAttribute('aria-label'));
    const button = (label: string | null): string => (label === null ? 'no to-do button' : `the to-do button ${JSON.stringify(label)}`);
    if ((await this.settleConversation(`${button(wanted)} above the message input`, async () => (await progress()) === wanted, [pill])) === 'over') {
      throw new Error(`${verb} wanted ${describeTodos(todos)}, but the conversation shows ${button(await progress())} where ${button(wanted)} belongs.\n${await this.describe()}`);
    }
    if (wanted === null) return;
    const titles = todos.map(({ title }) => title);
    const opened = (await pill.getAttribute('aria-pressed')) === 'true';
    if (!opened) await this.press(verb, wanted, pill);
    try {
      await observe(`the to-do list to show ${titles.join(', ')}`, {
        read: () => this.page.locator(TODO_TITLES).allTextContents().then(lines => lines.map(line => line.trim())),
        matches: shown => sameRows(shown, titles),
        alternative: control && (shown => sameRows(shown, control.against.map(item => item.title))),
        difference: async shown => `${verb} wanted ${describeTodos(todos)}, but the list ${JSON.stringify(wanted)} opens shows ${shown.length === 0 ? 'no items' : shown.map(title => JSON.stringify(title)).join(', ')}.\n${await this.describe()}`,
      });
    } finally {
      if (!opened && (await pill.getAttribute('aria-pressed')) === 'true') await this.press(verb, `${wanted}, to close it`, pill);
    }
  }

  private async expectTaskOutput(description: string, entry: Locator, output: string, control?: Control<readonly string[]>): Promise<void> {
    await this.press('expectTask()', description, entry);
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: description, exact: true });
    try {
      await observe(`the output of ${JSON.stringify(description)} to show ${JSON.stringify(output)}`, {
        read: () => this.taskLines(panel, tab),
        matches: lines => lines.includes(output),
        alternative: control && (lines => sameRows(lines, control.against)),
        timeoutMs: TIMEOUTS.server,
        difference: async lines => `expectTask() found ${JSON.stringify(description)}, but its output has no line ${JSON.stringify(output)}; it shows:\n${lines.join('\n')}\n${await this.describe()}`,
      });
    } finally {
      if ((await tab.count()) === 1) await this.press('expectTask()', CLOSE_TAB, this.panelTabClose(tab));
    }
  }

  async steerQueued(): Promise<void> {
    await this.assertTurnRunning('steerQueued()');
    await this.assertEmptyInput('steerQueued()');
    const queued = await this.queuedTexts();
    if (queued.length !== 1) {
      throw new Error(
        `steerQueued() needs exactly one message in the queue, but ${queued.length} wait there: with several queued, Ctrl+S on the terminal UI steers them all into the turn while Desktop and Web steer only the first.\n${await this.describe()}`,
      );
    }
    const text = queued[0] ?? '';
    const latest = await this.latestUserPosition();
    await this.press('steerQueued()', 'the message input', this.composer());
    await this.page.keyboard.press('ControlOrMeta+s');
    await this.waitForSteer('steerQueued()', latest, text);
  }

  async expectRetrying(attempt: number): Promise<void> {
    const seen: string[] = [];
    const note = (text: string): void => {
      const match = RETRYING.exec(text);
      if (match && !seen.includes(match[0])) seen.push(match[0]);
    };
    const outcome = await this.wait(`the conversation to say it is making attempt ${attempt}`, async () => {
      const labels = this.workingLabels();
      for (const text of labels.slice(labels.length < this.retriesFrom ? 0 : this.retriesFrom)) note(text);
      for (const text of await this.page.getByText(RETRYING).filter({ visible: true }).allTextContents()) note(squashed(text));
      if (seen.some((text) => RETRYING.exec(text)?.[1] === String(attempt))) return 'shown' as const;
      return (await this.idle()) ? ('over' as const) : undefined;
    });
    if (outcome === 'over') throw new Error(`expectRetrying() wanted the conversation to say it is making attempt ${attempt}, but the turn ended after it showed ${seen.length === 0 ? 'no retry' : JSON.stringify(seen)}.\n${await this.describe()}`);
  }

  async expectContextUsage(tokens: number, window: number = DEFAULT_WINDOW): Promise<void> {
    let shown: ShownUsage | undefined;
    let problem = 'it shows no context usage';
    try {
      await until(`the context usage to show ${tokens} tokens`, async () => {
        shown = await this.contextUsage();
        problem = shown === undefined ? 'it shows no context usage' : usageMismatch(shown, tokens, window) ?? '';
        return problem === '' ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`expectContextUsage() wanted the context usage to show the ${tokens} tokens the model reported, but ${problem} (${describeUsage(shown)}).\n${await this.describe()}`, { cause });
    }
  }

  private async contextUsage(): Promise<ShownUsage | undefined> {
    const labels = await this.page.locator('[aria-label*="Used "]').filter({ visible: true }).evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? ''));
    const readings = labels.flatMap((label) => {
      const match = CONTEXT_USAGE.exec(label);
      return match ? [{ used: match[1]!, max: match[2] ?? match[3]!, percent: Number(match[4]) }] : [];
    });
    return readings.at(0);
  }

  private async queueCount(): Promise<{ readonly shown: number; readonly queued: number } | undefined> {
    const header = (await this.queuePanel().getByText(QUEUE_WAITING).allTextContents()).at(0);
    const shown = header === undefined ? undefined : QUEUE_COUNT.exec(header.trim())?.[1];
    return shown === undefined ? undefined : { shown: Number(shown), queued: await this.queuePanel().getByRole('button', { name: QUEUE_REMOVE, exact: true }).count() };
  }

  async expectQueued(text: string): Promise<void> {
    let queued: string[] = [];
    let sent = 0;
    const settled = await this.settle(`the queue to hold only ${JSON.stringify(text)}`, async () => {
      queued = await this.queuedTexts();
      if (queued.length !== 1 || queued[0] !== text || !(await this.queuedMessage(text).isVisible())) return false;
      sent = await this.userMessages(1, text).count();
      return true;
    });
    if (settled === 'over') {
      throw new Error(`expectQueued() expected only ${JSON.stringify(text)} to wait in the queue, but it holds ${JSON.stringify(queued)}.\n${await this.describe()}`);
    }
    if (sent > 0) {
      throw new Error(`expectQueued() found ${JSON.stringify(text)} waiting in the queue, but the conversation shows it too.\n${await this.describe()}`);
    }
    await this.expectQueueCount('expectQueued()');
  }

  approve(options?: ApproveOptions): Promise<void> {
    return this.answerApproval('approve()', options?.for === 'session' ? this.approveForSessionButton() : this.approveButton());
  }

  reject(): Promise<void> {
    return this.answerApproval('reject()', this.rejectButton());
  }

  async rejectWithFeedback(feedback: string): Promise<void> {
    await this.pendingApproval('rejectWithFeedback()');
    await this.press('rejectWithFeedback()', 'Feedback', this.page.getByRole('button', { name: 'Feedback', exact: true }));
    const box = this.page.getByRole('textbox', { name: FEEDBACK_BOX, exact: true });
    await this.press('rejectWithFeedback()', 'the feedback box', box);
    await this.page.keyboard.type(feedback);
    await this.wait(`the feedback box to hold ${JSON.stringify(feedback)}`, async () => ((await box.inputValue({ timeout: TIMEOUTS.wait })) === feedback ? true : undefined));
    const submit = await this.page.getByRole('button', { name: 'Reject with feedback', exact: true }).elementHandle({ timeout: TIMEOUTS.wait });
    if (submit === null) throw new Error(`rejectWithFeedback() lost the approval before it could send the reason.\n${await this.describe()}`);
    await (await reach(submit)).click({ timeout: TIMEOUTS.wait });
    await submit.waitForElementState('hidden', { timeout: TIMEOUTS.server });
  }

  async expectApproval(expectation: ApprovalExpectation): Promise<void> {
    const wanted = describeApproval(expectation);
    const ask = await this.pendingAsk(`an approval for ${wanted}`);
    if (ask === undefined) throw new Error(`expectApproval() found no approval for ${wanted}: the turn ended without asking for one.\n${await this.describe()}`);
    if (ask === 'question') throw new Error(`expectApproval() found no approval for ${wanted}: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (ask === 'plan') throw new Error(`expectApproval() found no approval for ${wanted}: ${PLAN_REVIEW_PENDING}.\n${await this.describe()}`);
    const lines = (await this.approvalCard().innerText({ timeout: TIMEOUTS.wait }))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    if (!cardShows(lines, expectation, this.workspace)) {
      throw new Error(`expectApproval() found an approval, but it does not show ${wanted}. The approval shows:\n${lines.join('\n')}\n${await this.describe()}`);
    }
    const from = cardSubagent(lines);
    if (expectation.from !== undefined && from !== expectation.from) {
      throw new Error(`expectApproval() found the approval, but ${wrongSubagent(expectation.from, from)}. The approval shows:\n${lines.join('\n')}\n${await this.describe()}`);
    }
    const shown = cardChanges(lines);
    const missing = missingChanges(expectation, shown);
    if (missing.length > 0) {
      throw new Error(`expectApproval() found the approval, but its change does not show ${missing.join(', ')}. The change shows:\n${describeChanges(shown)}\n${await this.describe()}`);
    }
  }

  async approvePlan(approach?: string): Promise<void> {
    const card = await this.pendingPlanReview('approvePlan()');
    const approaches = (await card.locator(PLAN_APPROACH_LABEL).allInnerTexts()).map((label) => label.trim());
    const offered = approaches.map((label) => JSON.stringify(label)).join(', ');
    if (approach === undefined) {
      if (approaches.length > 0) throw new Error(`approvePlan() found no approach "${APPROVE_PLAN}" to approve: the plan review offers the approaches ${offered}; name the one to approve.\n${await this.describe()}`);
      await this.answerPlanReview('approvePlan()', card.getByRole('button', { name: APPROVE_PLAN, exact: true }));
      return;
    }
    if (!approaches.includes(approach)) {
      const reason = approaches.length === 0 ? `the plan review offers no approaches, only ${JSON.stringify(APPROVE_PLAN)}` : `the plan review offers ${offered}`;
      throw new Error(`approvePlan() found no approach ${JSON.stringify(approach)} to approve: ${reason}.\n${await this.describe()}`);
    }
    await this.answerPlanReview('approvePlan()', card.getByRole('button', { name: new RegExp(`^\\d+ ${containing(approach).source}(?: |$)`) }));
  }

  async revisePlan(feedback: string): Promise<void> {
    const card = await this.pendingPlanReview('revisePlan()');
    await this.press('revisePlan()', REVISE_PLAN, card.getByRole('button', { name: REVISE_PLAN, exact: true }));
    const box = this.page.getByRole('textbox', { name: FEEDBACK_BOX, exact: true });
    await this.press('revisePlan()', 'the feedback box', box);
    await this.page.keyboard.type(feedback);
    await this.wait(`the feedback box to hold ${JSON.stringify(feedback)}`, async () => ((await box.inputValue({ timeout: TIMEOUTS.wait })) === feedback ? true : undefined));
    await this.answerPlanReview('revisePlan()', this.page.getByRole('button', { name: 'Reject with feedback', exact: true }));
  }

  async rejectPlanAndExit(): Promise<void> {
    const card = await this.pendingPlanReview('rejectPlanAndExit()');
    await this.answerPlanReview('rejectPlanAndExit()', card.getByRole('button', { name: REJECT_AND_EXIT, exact: true }));
  }

  async expectPlanReview(text: string, control?: Control<readonly string[]>): Promise<void> {
    const card = await this.pendingPlanReview('expectPlanReview()');
    await observe(`the plan review to show ${JSON.stringify(text)}`, {
      read: () => card.innerText({ timeout: TIMEOUTS.wait }),
      matches: shown => squashed(shown).includes(squashed(text)),
      alternative: control && (shown => control.against.every(line => squashed(shown).includes(squashed(line)))),
      difference: async shown => `expectPlanReview() found the plan review, but it does not show ${JSON.stringify(text)}. The plan review shows:\n${shown}\n${await this.describe()}`,
    });
  }

  async answer(option: string): Promise<void> {
    const card = await this.singleQuestion('answer()');
    const choice = card.getByText(option, { exact: true });
    if ((await card.getByRole('textbox', { name: startingWith(option) }).count()) > 0) {
      throw new Error(`answer() picks a listed option, but ${JSON.stringify(option)} is where the user types an answer of their own; use answerOther().\n${await this.describe()}`);
    }
    if ((await choice.count()) !== 1) {
      throw new Error(`answer() found no option ${JSON.stringify(option)} on the question card. The card shows:\n${await this.cardLines(card)}\n${await this.describe()}`);
    }
    const recorded = await this.collectedAnswers(option);
    await this.press('answer()', option, choice);
    await this.submitAnswer('answer()', card, option, recorded);
  }

  async answerEach(options: readonly string[]): Promise<void> {
    const card = await this.pendingQuestion('answerEach()');
    const last = options.at(-1)!;
    const recorded = await Promise.all(options.map((option) => this.collectedAnswers(option)));
    for (const [index, option] of options.entries()) {
      const next = card.getByRole('button', { name: NEXT_QUESTION, exact: true });
      if ((await next.count()) !== (option === last ? 0 : 1)) {
        throw new Error(`answerEach() got ${options.length} answers, but at question ${index + 1} the card shows ${option === last ? 'more' : 'no more'} questions; give one answer for each question.\n${await this.describe()}`);
      }
      const choice = card.getByText(option, { exact: true });
      if ((await choice.count()) !== 1) {
        throw new Error(`answerEach() found no option ${JSON.stringify(option)} at question ${index + 1}. The card shows:\n${await this.cardLines(card)}\n${await this.describe()}`);
      }
      await this.press('answerEach()', option, choice);
      if (option === last) break;
      await this.press('answerEach()', NEXT_QUESTION, next);
      await this.wait(`the card to go on from the question answered with ${JSON.stringify(option)}`, async () => ((await choice.count()) === 0 ? true : undefined));
    }
    await this.submitAnswer('answerEach()', card, last, recorded.at(-1)!);
    for (const [index, option] of options.entries()) {
      await this.wait(`the conversation to record the answer ${JSON.stringify(option)}`, async () => ((await this.collectedAnswers(option)) > recorded[index]! ? true : undefined));
    }
  }

  async answerSeveral(options: readonly string[]): Promise<void> {
    const card = await this.singleQuestion('answerSeveral()');
    for (const option of options) {
      const choice = card.getByText(option, { exact: true });
      if ((await choice.count()) !== 1) {
        throw new Error(`answerSeveral() found no option ${JSON.stringify(option)} on the question card. The card shows:\n${await this.cardLines(card)}\n${await this.describe()}`);
      }
    }
    if ((await card.locator('label').filter({ hasText: options[0] }).locator('svg').count()) === 0) {
      throw new Error(`answerSeveral() answers one question that lets the user pick several options.\n${await this.describe()}`);
    }
    const answer = new Intl.ListFormat('en-US', { type: 'conjunction' }).format(options);
    const recorded = await this.collectedAnswers(answer);
    for (const option of options) await this.press('answerSeveral()', option, card.getByText(option, { exact: true }));
    await this.submitAnswer('answerSeveral()', card, answer, recorded);
  }

  async answerOther(text: string): Promise<void> {
    const card = await this.singleQuestion('answerOther()');
    const box = card.getByRole('textbox', { name: startingWith(OTHER_ANSWER) });
    const recorded = await this.collectedAnswers(text);
    await this.press('answerOther()', 'the box for an answer of their own', box);
    await this.page.keyboard.type(text);
    await this.wait(`the answer box to hold ${JSON.stringify(text)}`, async () => ((await box.inputValue({ timeout: TIMEOUTS.wait })) === text ? true : undefined));
    await this.submitAnswer('answerOther()', card, text, recorded);
  }

  async dismissQuestion(): Promise<void> {
    const card = await this.pendingQuestion('dismissQuestion()');
    const dismissed = await this.dismissedQuestions();
    const pressed = await card.getByRole('button', { name: DISMISS, exact: true }).last().elementHandle({ timeout: TIMEOUTS.wait });
    if (pressed === null) throw new Error(`dismissQuestion() lost the question before it could dismiss it.\n${await this.describe()}`);
    await (await reach(pressed)).click({ timeout: TIMEOUTS.wait });
    await pressed.waitForElementState('hidden', { timeout: TIMEOUTS.server });
    await this.wait('the conversation to record that the question was dismissed', async () => ((await this.dismissedQuestions()) > dismissed ? true : undefined));
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const name = PERMISSION_MODE_NAMES[mode];
    if (!(await this.idle())) {
      throw new Error(`setPermissionMode() needs an idle product, but a turn is running or an approval is pending.\n${await this.describe()}`);
    }
    const current = await this.wait('the permission mode button to show the current mode', () => this.shownMode());
    if (current === name) {
      throw new Error(`setPermissionMode() asked for ${name}, but that is already the permission mode.\n${await this.describe()}`);
    }
    await this.press('setPermissionMode()', current, this.modeButton(current));
    const choice = (await this.menus()).getByRole('menuitemradio', { name: startingWith(name) });
    await this.press('setPermissionMode()', name, choice);
    await this.wait(`the permission mode button to show ${name}`, async () => ((await this.modeButton(name).isVisible()) && !(await choice.isVisible()) ? true : undefined));
  }

  async switchModel(name: string): Promise<void> {
    await this.pickModel('switchModel()', name, await this.shownModel('switchModel()'));
  }

  async switchModelDuringTurn(name: string): Promise<void> {
    const verb = 'switchModelDuringTurn()';
    await this.assertTurnRunning(verb);
    await this.pickModel(verb, name, await this.wait('the model button to show the current model', () => this.modelName()));
    if (await this.idle()) throw new Error(`${verb} needs a running turn, but it ended before the model changed.\n${await this.describe()}`);
  }

  private async pickModel(verb: string, name: string, shown: string): Promise<void> {
    if (shown === name || shown.startsWith(`${name}${MODEL_SUFFIX}`)) {
      throw new Error(`${verb} asked for ${JSON.stringify(name)}, but that is already the model.\n${await this.describe()}`);
    }
    const menu = await this.openModelMenu(verb);
    const choice = menu.getByRole('menuitemradio', { name, exact: true });
    if ((await choice.count()) === 0) {
      const offered = (await menu.getByRole('menuitemradio').allTextContents()).map(squashed);
      const tried = await this.showModelOfAnotherProvider(menu, choice);
      if ((await choice.count()) === 0) {
        await this.closeModelMenu(verb, this.thinkingRow(menu));
        const elsewhere = tried.length === 0 ? '' : `, and none of the other providers (${JSON.stringify(tried)}) lists it`;
        throw new Error(`${verb} asked for ${JSON.stringify(name)}, but the model menu offers only ${JSON.stringify(offered)}${elsewhere}.\n${await this.describe()}`);
      }
    }
    await this.press(verb, name, choice);
    await this.wait(`the model menu to mark ${name} as chosen`, async () => ((await choice.getAttribute('aria-checked')) === 'true' ? true : undefined));
    await this.closeModelMenu(verb, choice);
    await this.wait(`the model button to show ${name}`, async () => {
      const now = await this.modelName();
      return now === name || now?.startsWith(`${name}${MODEL_SUFFIX}`) === true ? true : undefined;
    });
  }

  async editGlobalInstructions(previous: string, draft: string, action: 'save' | 'discard'): Promise<void> {
    const verb = 'editGlobalInstructions()';
    const settings = await this.openSettings(verb, AGENT_SETTINGS);
    const open = settings.getByRole('button', { name: /^Global AGENTS\.md\b/ });
    const editor = settings.getByRole('textbox', { name: GLOBAL_INSTRUCTIONS, exact: true });
    const save = settings.getByRole('button', { name: 'Save', exact: true });
    const dirty = settings.getByText('Unsaved changes', { exact: true });
    const back = settings.getByRole('button', { name: `Back to ${AGENT_SETTINGS}`, exact: true });
    await this.press(verb, GLOBAL_INSTRUCTIONS, open);
    const loaded = await editor.inputValue({ timeout: TIMEOUTS.wait });
    if (loaded !== previous || draft === loaded) {
      await this.closeSettings(verb, settings);
      throw new Error(`${verb} ${loaded === previous ? 'would not change the instructions' : 'found different saved instructions'}.`);
    }

    await this.fill(verb, GLOBAL_INSTRUCTIONS, editor, draft);
    await this.wait('the draft to appear as unsaved', async () =>
      (await editor.inputValue()) === draft && (await save.isEnabled()) && (await dirty.isVisible()) ? true : undefined,
    );
    if (action === 'save') {
      await this.press(verb, 'Save', save);
      await this.wait('the saved draft to become clean', async () =>
        (await save.isDisabled()) && !(await dirty.isVisible()) && (await editor.inputValue()) === draft ? true : undefined,
      );
    } else {
      const dialog = this.page.getByRole('dialog', { name: 'Discard unsaved changes', exact: true });
      await this.press(verb, 'Back', back);
      await this.press(verb, CANCEL, dialog.getByRole('button', { name: CANCEL, exact: true }));
      await this.wait('Cancel to keep the unsaved text', async () =>
        !(await dialog.isVisible()) && (await editor.inputValue()) === draft && (await save.isEnabled()) ? true : undefined,
      );
      await this.press(verb, 'Back', back);
      await this.press(verb, 'Discard changes', dialog.getByRole('button', { name: 'Discard changes', exact: true }));
      await this.press(verb, GLOBAL_INSTRUCTIONS, open);
      if (await editor.inputValue({ timeout: TIMEOUTS.wait }) !== previous) throw new Error(`${verb} lost the saved instructions after discarding a draft.`);
    }
    await this.closeSettings(verb, settings);
  }

  async setSubagentModel(name: string): Promise<void> {
    const verb = 'setSubagentModel()';
    const settings = await this.openSettings(verb, AGENT_SETTINGS);
    const picker = settings.getByRole('combobox', { name: SUBAGENT_MODELS, exact: true });
    await this.press(verb, 'the subagent model picker', picker);
    const models = this.page.getByRole('listbox', { name: SUBAGENT_MODELS, exact: true });
    const options = models.getByRole('option');
    const selected = models.getByRole('option', { selected: true });
    const follow = options.filter({ hasText: /^Follow main model$/ });
    const providerWide = options.filter({ hasText: /^All models\b/ });
    const candidates = options.filter({ hasNotText: /^(Follow main model$|All models\b)/ });
    const choice = candidates.and(models.getByRole('option', { name, exact: true }));
    await this.wait('the subagent model picker to list candidates', async () => (await candidates.count()) > 0 || undefined);

    const offered = (await candidates.allTextContents()).map(squashed);
    const matches = await choice.count();
    const exclusive = async () => (await selected.count()) === 1 && (await selected.and(choice).count()) === 1;
    if (matches !== 1 || (await exclusive())) {
      await this.press(verb, 'the open subagent model picker', picker);
      await this.closeSettings(verb, settings);
      const problem = matches === 1 ? 'that is already the subagent model' : matches === 0 ? `the picker offers only ${JSON.stringify(offered)}` : 'the name matches multiple models';
      throw new Error(`${verb} asked for ${JSON.stringify(name)}, but ${problem}.\n${await this.describe()}`);
    }

    for (const row of await providerWide.all()) {
      if ((await row.and(selected).count()) === 0) continue;
      await this.press(verb, 'a provider-wide subagent model selection', row);
      await this.wait('the provider-wide selection to be cleared', async () => (await row.getAttribute('aria-selected')) === 'false' || undefined);
    }
    if ((await choice.and(selected).count()) === 0) {
      await this.press(verb, JSON.stringify(name), choice);
      await this.wait(`${JSON.stringify(name)} to be selected`, async () => (await choice.getAttribute('aria-selected')) === 'true' || undefined);
    }
    if ((await follow.and(selected).count()) > 0) {
      await this.press(verb, 'the follow-main-model selection', follow);
      await this.wait('follow main model to be deselected', async () => (await follow.getAttribute('aria-selected')) === 'false' || undefined);
    }
    for (const option of await candidates.all()) {
      if ((await option.and(choice).count()) !== 0 || (await option.and(selected).count()) === 0) continue;
      await this.press(verb, 'a previous subagent model selection', option);
      await this.wait('the previous candidate to be deselected', async () => (await option.getAttribute('aria-selected')) === 'false' || undefined);
    }
    await this.wait(`only ${JSON.stringify(name)} to be selected`, async () => (await exclusive()) || undefined);
    await this.page.keyboard.press('Escape');
    await this.wait('the picker to close with the chosen model', async () => (!(await models.isVisible()) && squashed(await picker.textContent()) === '1 model selected') || undefined);
    await this.closeSettings(verb, settings);
  }

  async installPlugin(name: string, { asksToAuthorize, grants }: InstallPluginOptions = {}): Promise<void> {
    const extensions = await this.openPlugins('installPlugin()', 'marketplace');
    try {
      const row = await this.pluginRow('installPlugin()', extensions, name, 'marketplace');
      const install = row.getByRole('button', { name: INSTALL_PLUGIN, exact: true });
      if ((await install.count()) === 0) {
        throw new Error(`installPlugin() found ${JSON.stringify(name)} already installed: the row has no ${JSON.stringify(INSTALL_PLUGIN)} button and reads ${JSON.stringify(squashed((await row.textContent()) ?? ''))}.\n${await this.describe()}`);
      }
      await (await reach(row)).hover({ timeout: TIMEOUTS.wait });
      await this.press('installPlugin()', `${INSTALL_PLUGIN} on ${name}`, install);
      if (grants !== undefined) await this.grantPluginPermissions('installPlugin()', name, grants);
      const failure = await this.wait(`${name} to finish installing`, async () => {
        const asked = await this.pluginPermissionsAsked();
        if (asked !== undefined) {
          await this.cancelPluginPermissions('installPlugin()');
          return [`it asks for permissions the scenario did not grant: ${JSON.stringify(asked)}`];
        }
        if (await extensions.getByRole('tab', { name: MCP_TAB, exact: true, selected: true }).isVisible()) return [];
        const error = row.getByRole('alert');
        if ((await error.count()) > 0) return (await error.allTextContents()).map(squashed);
        return (await row.getByRole('switch', { name: PLUGIN_ENABLED, exact: true }).isVisible()) && (await install.count()) === 0 ? [] : undefined;
      });
      if (failure.length > 0) throw new Error(`installPlugin() saw ${name} fail to install: ${JSON.stringify(failure)}\n${await this.describe()}`);
      if (asksToAuthorize !== undefined) await this.openAuthorizationPage('installPlugin()', asksToAuthorize);
    } finally {
      await this.closePlugins('installPlugin()', extensions);
    }
  }

  private async pluginPermissionsAsked(): Promise<string[] | undefined> {
    const dialog = this.page.getByRole('dialog', { name: PLUGIN_PERMISSIONS, exact: true });
    return (await dialog.isVisible()) ? (await dialog.getByRole('listitem').allInnerTexts()).map(squashed) : undefined;
  }

  private async cancelPluginPermissions(verb: string): Promise<void> {
    const dialog = this.page.getByRole('dialog', { name: PLUGIN_PERMISSIONS, exact: true });
    await this.press(verb, 'Cancel in the permission dialog', dialog.getByRole('button', { name: 'Cancel', exact: true }));
    await this.wait('the permission dialog to close', async () => ((await dialog.isVisible()) ? undefined : true));
  }

  private async grantPluginPermissions(verb: string, name: string, grants: readonly string[]): Promise<void> {
    const dialog = this.page.getByRole('dialog', { name: PLUGIN_PERMISSIONS, exact: true });
    const asked = await this.wait(`${name} to ask for its permissions`, async () => {
      const shown = await this.pluginPermissionsAsked();
      return shown === undefined || shown.length === 0 ? undefined : shown;
    });
    if (JSON.stringify(asked) !== JSON.stringify(grants)) {
      await this.cancelPluginPermissions(verb);
      throw new Error(`${verb} expected ${name} to ask for ${JSON.stringify(grants)}, but it asks for ${JSON.stringify(asked)}.\n${await this.describe()}`);
    }
    await this.press(verb, AUTHORIZE_PLUGIN, dialog.getByRole('button', { name: AUTHORIZE_PLUGIN, exact: true }));
    await this.wait('the permission dialog to close', async () => ((await dialog.isVisible()) ? undefined : true));
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    const verb = 'setPluginEnabled()';
    const extensions = await this.openPlugins(verb, 'installed');
    try {
      const row = await this.pluginRow(verb, extensions, name, 'installed');
      const toggle = row.getByRole('switch', { name: PLUGIN_ENABLED, exact: true });
      const wanted = String(enabled);
      if ((await toggle.getAttribute('aria-checked', { timeout: TIMEOUTS.wait })) === wanted) {
        throw new Error(`${verb} asked to turn ${name} ${enabled ? 'on' : 'off'}, but it is already ${enabled ? 'on' : 'off'}.\n${await this.describe()}`);
      }
      await this.press(verb, `the ${JSON.stringify(PLUGIN_ENABLED)} switch of ${name}`, toggle);
      const failure = await this.wait(`the ${JSON.stringify(PLUGIN_ENABLED)} switch of ${name} to turn ${enabled ? 'on' : 'off'}`, async () => {
        const error = row.getByRole('alert');
        if ((await error.count()) > 0) return (await error.allTextContents()).map(squashed);
        return (await toggle.getAttribute('aria-checked')) === wanted && (await toggle.isEnabled()) ? [] : undefined;
      });
      if (failure.length > 0) throw new Error(`${verb} saw ${name} fail to turn ${enabled ? 'on' : 'off'}: ${JSON.stringify(failure)}\n${await this.describe()}`);
    } finally {
      await this.closePlugins(verb, extensions);
    }
  }

  async uninstallPlugin(name: string): Promise<void> {
    const verb = 'uninstallPlugin()';
    const extensions = await this.openPlugins(verb, 'installed');
    const confirm = this.page.getByRole('dialog', { name: UNINSTALL_PLUGIN_CONFIRM, exact: true });
    try {
      const row = await this.pluginRow(verb, extensions, name, 'installed');
      await (await reach(row)).hover({ timeout: TIMEOUTS.wait });
      await this.press(verb, `${JSON.stringify(PLUGIN_MORE_ACTIONS)} on ${name}`, row.getByRole('button', { name: PLUGIN_MORE_ACTIONS, exact: true }));
      await this.press(verb, `${JSON.stringify(UNINSTALL_PLUGIN_MENU_ITEM)} in the menu of ${name}`, this.page.getByRole('menuitem', { name: UNINSTALL_PLUGIN_MENU_ITEM, exact: true }));
      await this.wait(`the ${JSON.stringify(UNINSTALL_PLUGIN_CONFIRM)} confirmation`, async () => ((await confirm.isVisible()) ? true : undefined));
      await this.press(verb, `${JSON.stringify(UNINSTALL_PLUGIN)} in the confirmation`, confirm.getByRole('button', { name: UNINSTALL_PLUGIN, exact: true }));
      const failure = await this.wait(`${name} to leave the installed plugins`, async () => {
        const error = row.getByRole('alert');
        if ((await error.count()) > 0) return (await error.allTextContents()).map(squashed);
        return (await row.count()) === 0 && !(await confirm.isVisible()) ? [] : undefined;
      });
      if (failure.length > 0) throw new Error(`${verb} saw ${name} fail to uninstall: ${JSON.stringify(failure)}\n${await this.describe()}`);
    } finally {
      if (await confirm.isVisible()) {
        await this.page.keyboard.press('Escape');
        await this.wait('the uninstall confirmation to close', async () => ((await confirm.isVisible()) ? undefined : true));
      }
      await this.closePlugins(verb, extensions);
    }
  }

  async authorizeMcp(server: string): Promise<void> {
    const verb = 'authorizeMcp()';
    const asked = mcpAuthorizationAsked(server);
    const cards = this.conversation().locator(MCP_AUTH_CARD);
    const card = cards.filter({ hasText: server }).last();
    const status = card.getByRole('status');
    const shown = await this.wait(`the conversation to ask the user to authorize ${server} in the browser`, async () => {
      if (await this.approvalShown()) return { approval: true as const };
      const asking = (await cards.getByRole('status').allTextContents()).map(squashed).filter((text) => /^Authorize .+ in your browser\.$/u.test(text) && text !== asked);
      if (asking.length > 0) return { others: asking };
      if ((await card.count()) === 0) return (await this.idle()) ? { idle: true as const } : undefined;
      const text = squashed(await status.textContent());
      return text === asked || MCP_AUTH_ENDINGS.some((ending) => text.includes(ending)) ? { text } : undefined;
    });
    if ('approval' in shown) throw new Error(`${verb} found an approval pending before the conversation asked to authorize ${server}; answer it with approve() or reject() first.\n${await this.describe()}`);
    if ('others' in shown) throw new Error(`${verb} wanted to authorize ${server}, but the conversation asks ${JSON.stringify(shown.others)}.\n${await this.describe()}`);
    if ('idle' in shown) throw new Error(`${verb} found the turn over without the conversation asking to authorize ${server}.\n${await this.describe()}`);
    if (shown.text !== asked) throw new Error(`${verb} expected the card of ${server} to say ${JSON.stringify(asked)}, but it says ${JSON.stringify(shown.text)}.\n${await this.describe()}`);
    const url = squashed(await card.locator(MCP_AUTH_URL).textContent());
    if (!/^https?:\/\//u.test(url)) throw new Error(`${verb} expected the card of ${server} to show the authorization link, but it shows ${JSON.stringify(url)}.\n${await this.describe()}`);
    const before = this.browser.opened().filter((opened) => opened === url).length;
    await this.press(verb, `${JSON.stringify(OPEN_MCP_AUTHORIZATION)} on the card of ${server}`, card.getByRole('button', { name: OPEN_MCP_AUTHORIZATION, exact: true }));
    await this.wait(`the browser to open the authorization page the card of ${server} links to`, async () => (this.browser.opened().filter((opened) => opened === url).length > before ? true : undefined));
    await this.approveAuthorizationPage(verb, url, server);
    const connected = mcpConnected(server);
    const ended = await this.wait(`the card of ${server} to say the product connected to it`, async () => {
      const text = squashed(await status.textContent());
      return text === connected || MCP_AUTH_ENDINGS.some((ending) => text.includes(ending)) ? text : undefined;
    });
    if (ended !== connected) throw new Error(`${verb} approved the authorization page of ${server}, but the card says ${JSON.stringify(ended)} instead of ${JSON.stringify(connected)}.\n${await this.describe()}`);
  }

  async closeAuthorizationPage(app: string): Promise<void> {
    await this.browser.close(await this.openAuthorizationPage('closeAuthorizationPage()', app));
  }

  private async openAuthorizationPage(verb: string, app: string): Promise<string> {
    const wanted = authorizationPageTitle(app);
    const result = await this.wait(`the browser to show the authorization page of ${app}`, async () => {
      const titles: string[] = [];
      for (const opened of this.browser.opened().toReversed()) {
        if (opened === this.page.url() || !/^https?:\/\//u.test(opened) || this.isSignInPage(opened)) continue;
        const title = await this.browser.title(opened);
        if (title === wanted) return { url: opened };
        titles.push(title);
      }
      return titles.length > 0 && titles.every((title) => /^Authorize \S/u.test(title)) ? { titles } : undefined;
    });
    if (result.url === undefined) {
      throw new Error(`${verb} expected ${JSON.stringify(wanted)}, but the browser shows ${JSON.stringify(result.titles)}.\n${await this.describe()}`);
    }
    return result.url;
  }

  async connectPluginApp(plugin: string, app: string): Promise<void> {
    const verb = 'connectPluginApp()';
    const extensions = await this.openPlugins(verb, 'installed');
    try {
      const row = await this.pluginRow(verb, extensions, plugin, 'installed');
      await this.press(verb, `the details of ${plugin}`, row.locator(PLUGIN_ROW_MAIN));
      const apps = extensions.locator(PLUGIN_DETAILS).locator(PLUGIN_CAPABILITY_GROUP).filter({ has: this.page.getByRole('heading', { name: /^MCP/u }) });
      const item = apps.locator(PLUGIN_APP).filter({ has: this.page.locator(PLUGIN_APP_NAME).getByText(app, { exact: true }) });
      const connect = item.getByRole('button', { name: CONNECT_PLUGIN_APP, exact: true });
      const connected = item.getByText(PLUGIN_APP_CONNECTED, { exact: true });
      const offered = await this.wait(`the details of ${plugin} to offer ${JSON.stringify(CONNECT_PLUGIN_APP)} for its app ${app}`, async () => {
        if ((await item.count()) !== 1) return undefined;
        if (await connect.isVisible()) return 'connect' as const;
        return (await connected.isVisible()) ? ('connected' as const) : undefined;
      });
      if (offered === 'connected') throw new Error(`${verb} found ${app} of ${plugin} connected already: the details show ${JSON.stringify(PLUGIN_APP_CONNECTED)} instead of ${JSON.stringify(CONNECT_PLUGIN_APP)}.\n${await this.describe()}`);
      const before = new Set(this.browser.opened());
      await this.press(verb, `${JSON.stringify(CONNECT_PLUGIN_APP)} for ${app}`, connect);
      const url = await this.wait(`the browser to open the authorization page of ${app}`, () =>
        Promise.resolve(this.browser.opened().find((opened) => !before.has(opened) && /^https?:\/\//u.test(opened))),
      );
      await this.approveAuthorizationPage(verb, url, app);
      const failed = await this.wait(`the details of ${plugin} to show ${app} as ${JSON.stringify(PLUGIN_APP_CONNECTED)}`, async () => {
        const alert = item.getByRole('alert');
        if ((await alert.count()) > 0) return (await alert.allTextContents()).map(squashed);
        return (await connected.isVisible()) ? [] : undefined;
      });
      if (failed.length > 0) throw new Error(`${verb} approved the authorization page of ${app}, but the details of ${plugin} say ${JSON.stringify(failed)}.\n${await this.describe()}`);
    } finally {
      await this.closePlugins(verb, extensions);
    }
  }

  private async approveAuthorizationPage(verb: string, url: string, server: string): Promise<void> {
    const title = await this.browser.title(url);
    if (title !== authorizationPageTitle(server)) {
      throw new Error(`${verb} expected the browser to show the authorization page of ${server}, but the page at ${url} is titled ${JSON.stringify(title)}.\n${await this.describe()}`);
    }
    await this.browser.approve(url);
  }

  private isSignInPage(url: string): boolean {
    return this.kimi?.account.signIns().some((login) => opensVerification(url, login)) === true;
  }

  private async openPlugins(verb: string, tab: 'marketplace' | 'installed'): Promise<Locator> {
    await this.leavePluginPage(verb);
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const extensions = this.page.locator(EXTENSIONS_PAGE);
    if (!(await extensions.isVisible())) {
      await this.press(verb, `the ${EXTENSIONS_ENTRY} button`, this.page.getByRole('button', { name: EXTENSIONS_ENTRY, exact: true }).first());
      await this.wait(`the ${EXTENSIONS_ENTRY} page to open`, async () => ((await extensions.isVisible()) ? true : undefined));
    }
    const tabName = tab === 'marketplace' ? MARKETPLACE_TAB : INSTALLED_TAB;
    await this.press(verb, `the ${tabName} tab`, extensions.getByRole('tab', { name: tabName, exact: true }));
    if (tab === 'installed') {
      const pluginsTab = extensions.getByRole('tab', { name: PLUGINS_TAB, exact: true });
      await this.wait(`the ${PLUGINS_TAB} tab to appear`, async () => ((await pluginsTab.isVisible()) ? true : undefined));
      if ((await pluginsTab.getAttribute('aria-selected')) !== 'true') {
        await this.press(verb, `the ${PLUGINS_TAB} tab`, pluginsTab);
      }
    }
    return extensions;
  }

  private async closePlugins(verb: string, extensions: Locator): Promise<void> {
    const details = extensions.locator(PLUGIN_DETAILS);
    if (await details.isVisible()) {
      await this.press(verb, 'the Back button in the plugin details', extensions.locator('.plugin-details__header').getByRole('button', { name: 'Back', exact: true }));
      await this.wait('the plugin details to close', async () => ((await details.isVisible()) ? undefined : true));
    }
    const entry = this.page.getByRole('button', { name: EXTENSIONS_ENTRY, exact: true }).first();
    const openedBefore = new Set(this.browser.opened());
    await this.press(verb, `the ${EXTENSIONS_ENTRY} button`, entry);
    if (this.browser.opened().some((opened) => !openedBefore.has(opened))) {
      let closed = true;
      try {
        await until(`the ${EXTENSIONS_ENTRY} page to close`, async () => ((await extensions.isVisible()) ? undefined : true), { timeoutMs: REVEAL_MS });
      } catch {
        closed = false;
      }
      if (!closed) {
        await this.page.bringToFront();
        await this.press(verb, `the ${EXTENSIONS_ENTRY} button`, entry);
      }
    }
    await this.wait('the extensions page to close and the message input to come back', async () => (!(await extensions.isVisible()) && (await this.composer().isVisible()) ? true : undefined));
  }

  private async pluginRow(verb: string, settings: Locator, name: string, view: PluginView): Promise<Locator> {
    const named = settings.locator(PLUGIN_ROW).filter({ has: this.page.locator(PLUGIN_ROW_NAME).getByText(name, { exact: true }) });
    const label = `the ${view === 'marketplace' ? 'marketplace' : 'installed plugins'} to list ${JSON.stringify(name)}`;
    const listing = await this.wait(label, () => readPlugins(settings, view));
    if ('error' in listing) throw new Error(`${verb} saw the plugins list fail to load: ${JSON.stringify(listing.error)}\n${await this.describe()}`);
    if (!listing.names.includes(name)) {
      throw new MissingPlugin(verb, view, name, listing.names, await this.describe());
    }
    if ((await named.count()) !== 1) throw new Error(`${verb} cannot identify a unique row for ${JSON.stringify(name)}.\n${await this.describe()}`);
    return named;
  }

  async setThinkingEffort(effort: string): Promise<void> {
    const before = await this.shownModel('setThinkingEffort()');
    const wanted = effortLabel(effort);
    const menu = await this.openModelMenu('setThinkingEffort()');
    const row = this.thinkingRow(menu);
    const current = await this.thinkingShown(row);
    if ((await row.getAttribute('aria-disabled')) === 'true' || current === wanted) {
      await this.closeModelMenu('setThinkingEffort()', row);
      const problem = current === wanted ? 'that is already the thinking effort' : `the model offers no thinking effort to choose (${current})`;
      throw new Error(`setThinkingEffort() asked for ${JSON.stringify(effort)}, but ${problem}.\n${await this.describe()}`);
    }
    try {
      await (await reach(row)).hover({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`setThinkingEffort() could not point at the ${THINKING_ROW} row: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    await this.wait('the thinking efforts to open beside the model menu', async () => ((await row.getAttribute('aria-expanded')) === 'true' ? true : undefined));
    const choice = menu.getByRole('menuitemradio', { name: wanted, exact: true });
    if ((await choice.count()) === 0) {
      const offered = (await menu.getByRole('menuitemradio').allTextContents()).map(squashed);
      await this.closeModelMenu('setThinkingEffort()', row);
      throw new Error(`setThinkingEffort() asked for ${JSON.stringify(effort)}, but the model menu offers only ${JSON.stringify(offered)}.\n${await this.describe()}`);
    }
    await this.press('setThinkingEffort()', wanted, choice);
    await this.wait(`the model menu to show thinking ${wanted}`, async () => ((await this.thinkingShown(row)) === wanted ? true : undefined));
    await this.closeModelMenu('setThinkingEffort()', row);
    const model = current === effortLabel('off') ? before : before.slice(0, before.lastIndexOf(MODEL_SUFFIX));
    const expected = effort === 'off' ? model : `${model}${MODEL_SUFFIX}${effort === 'on' ? THINKING_ON : wanted}`;
    await this.wait(`the model button to show ${expected}`, async () => ((await this.modelName()) === expected ? true : undefined));
  }

  async stop(evidence?: DriverEvidence): Promise<void> {
    if (await this.questionShown()) {
      throw new Error(
        `stop() cannot stop the turn: ${QUESTION_PENDING}. Esc on the question card dismisses it and the card hides the Interrupt button, so a user has no way to stop the turn without answering.\n${await this.describe()}`,
      );
    }
    if (await this.approvalShown()) {
      await this.stopWhileAsking(evidence);
      if (evidence) evidence.observed = 'stopped';
      return;
    }
    if (await this.idle()) throw new Error(`stop() needs a running turn, but the product is idle.\n${await this.describe()}`);
    await this.press('stop()', 'Interrupt', this.interruptButton());
    if (evidence) evidence.input = 'interrupt-click';
    const replied = await this.wait('the turn to stop', async () => ((await this.idle()) ? (await this.turnItems().count()) > 0 : undefined));
    if (replied && (await this.stoppedMarkOutcome()) === 'over') {
      throw new Error(`stop() did not interrupt the turn: it ended on its own before the stop took effect.\n${await this.describe()}`);
    }
    if (evidence) evidence.observed = 'stopped';
  }

  async expectStopped(): Promise<void> {
    if ((await this.stoppedMarkOutcome()) === 'over') {
      throw new Error(`expectStopped() found the latest turn ended without being stopped: it has no ${JSON.stringify(MANUALLY_STOPPED)} mark.\n${await this.describe()}`);
    }
  }

  async waitIdle(): Promise<void> {
    const pending = this.continuation;
    let ask: Ask | undefined;
    const label = pending ? 'a new reply, failure or stop after Continue' : 'the turn to end';
    await this.settle(label, async () => {
      ask = await this.askShown();
      return ask !== undefined || (pending !== undefined && this.openSessionId() !== pending.session);
    }, [], async () => {
      if (!(await this.idle())) return false;
      if (!pending) return true;
      if ((await this.failureCards().count()) > 0 || (await this.stoppedMarks()) > pending.stops) return true;
      const replies = await this.replyTexts();
      return replies.length > pending.replies.length || replies.some(text => !pending.replies.includes(text));
    });
    if (pending && (this.openSessionId() !== pending.session || (await this.latestPromptId()) !== pending.prompt)) {
      throw new Error(`waitIdle() lost the original conversation after Continue.\n${await this.describe()}`);
    }
    if (ask === 'question') throw new Error(`waitIdle() found the turn waiting: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (ask === 'approval') throw new Error(`waitIdle() found a pending approval; answer it with approve() or reject() first.\n${await this.describe()}`);
    if (ask === 'plan') throw new Error(`waitIdle() found the turn waiting: ${PLAN_REVIEW_PENDING}.\n${await this.describe()}`);
    this.continuation = undefined;
  }

  async expectTool(expectation: ToolExpectation): Promise<void> {
    const wanted = describeTool(expectation);
    const stuck: string[] = [];
    let waitingForApproval = false;
    const observation = this.settleConversation(`the tool ${wanted}`, async () => {
      if (expectation.status === 'running' && (await this.idle()) && !(await this.approvalShown())) return false;
      stuck.push(...(await this.unfoldGroups(expectation.name === 'TaskOutput' ? this.turnWithSteered() : this.turnItems())));
      if (await this.showsTool(expectation, stuck)) return true;
      waitingForApproval = expectation.status === 'running' && (await this.approvalShown());
      return waitingForApproval;
    });
    const settled = await withToolDiagnostics(stuck, observation);
    if (settled === 'found' && expectation.status !== 'running') await this.expectRunSummary(expectation);
    if (waitingForApproval) {
      throw new Error(`expectTool() cannot find a running command while an approval is pending; answer it with approve() or reject() first.\n${await this.describe()}`);
    }
    if (settled === 'over') {
      const folded = stuck.length === 0 ? '' : `Folded tools or tool details could not be opened: ${stuck.join('; ')}\n`;
      throw new Error(`expectTool() did not find ${wanted}. ${folded}The turn ended and it shows:\n${await this.describe()}`);
    }
  }

  async expectReply(text: string, evidence?: DriverEvidence): Promise<void> {
    const settled = await this.settleConversation(
      `the reply ${JSON.stringify(text)}`,
      () => this.shows(this.replies(), containing(text), text),
    );
    if (settled === 'over' && !(await this.revealed('expectReply()', this.replies(), containing(text), text, evidence))) {
      if (evidence) evidence.observed = 'reply-missing';
      throw new Error(`expectReply() did not find ${JSON.stringify(text)} in an assistant reply. The turn ended and it shows:\n${await this.describe()}`);
    }
    const flat = (value: string): string => value.replaceAll(/\s+/g, ' ').trim();
    const times = (await this.replies().allTextContents()).reduce((sum, reply) => sum + flat(reply).split(flat(text)).length - 1, 0);
    if (evidence && times > 0) evidence.observed = times > 1 ? 'reply-repeated' : 'reply-found';
    if (times > 1) {
      throw new Error(`expectReply() found ${JSON.stringify(text)} ${times} times in the replies of this turn; it must appear exactly once.\n${await this.describe()}`);
    }
  }

  async expectReplyPicture(alt: string, color: PictureColor): Promise<void> {
    const label = `the picture ${JSON.stringify(alt)} to be shown in the reply in the color ${color.join(', ')}`;
    const picture = this.replies().getByRole('img', { name: alt, exact: true }).filter({ visible: true });
    const shown = async (): Promise<boolean> =>
      (await picture.count()) === 1 && mostlyColored(await picture.screenshot({ timeout: TIMEOUTS.wait }), color);
    if ((await this.settleConversation(label, shown)) === 'found') return;
    try {
      await until(label, shown, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  async expectError(text: string): Promise<void> {
    const settled = await this.settleConversation(
      `a failure that mentions ${JSON.stringify(text)}`,
      () => this.shows(this.failureCards(), containing(text), text),
      [this.failureCards()],
    );
    if (settled === 'found' || (await this.revealed('expectError()', this.failureCards(), containing(text), text))) return;
    const failures = await this.failureCards().allInnerTexts();
    if (failures.length === 0) throw new Error(`expectError() found no failure: the latest turn ended without one.\n${await this.describe()}`);
    throw new Error(
      `expectError() found the latest turn failed, but not with ${JSON.stringify(text)}; the failure shows:\n${failures.join('\n')}\n${await this.describe()}`,
    );
  }

  async expectAbsent(text: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(
        `expectAbsent() needs an idle product, but a turn is running, a message is queued or an approval is pending: until the turn ends, text that has not appeared may still appear. Call waitIdle() first.\n${await this.describe()}`,
      );
    }
    const times = await this.replies().filter({ hasText: containing(text) }).count();
    if (times > 0) throw new Error(`expectAbsent() found ${JSON.stringify(text)} in ${times} reply block(s) of the latest turn.\n${await this.describe()}`);
  }

  async continue(): Promise<void> {
    const failure = this.failureCards().filter({ has: this.continueButton() });
    if ((await this.settle('a failed turn with a Continue button', async () => (await failure.count()) > 0)) === 'over') {
      throw new Error(`continue() found no failed turn to continue: the latest turn ended without a failure, so there is no Continue button.\n${await this.describe()}`);
    }
    const card = await failure.elementHandle({ timeout: TIMEOUTS.wait });
    const pressed = await failure.getByRole('button', { name: CONTINUE, exact: true }).elementHandle({ timeout: TIMEOUTS.wait });
    if (card === null || pressed === null) throw new Error(`continue() lost the failed turn before it could press Continue.\n${await this.describe()}`);
    const session = this.openSessionId();
    const prompt = await this.latestPromptId();
    if (!prompt) throw new Error(`continue() could not identify the failed turn.\n${await this.describe()}`);
    const replies = await this.replyTexts();
    const stops = await this.stoppedMarks();
    await (await reach(pressed)).click({ timeout: TIMEOUTS.wait });
    await card.waitForElementState('hidden', { timeout: TIMEOUTS.server });
    this.continuation = { session, prompt, replies, stops };
  }

  async pinSession(): Promise<void> {
    const offered = await this.openPinChoice('pinSession()');
    if (offered === UNPIN) {
      await this.closeSessionMenu();
      throw new Error(`pinSession() found the open session already pinned: its ${SESSION_OPTIONS} menu offers ${UNPIN}.\n${await this.describe()}`);
    }
    await this.press('pinSession()', PIN, (await this.menus()).getByRole('menuitem', { name: PIN, exact: true }));
    await this.wait('the sidebar to show the Pinned section', async () => ((await this.pinnedSection().isVisible()) ? true : undefined));
  }

  async expectPinned(): Promise<void> {
    const offered = await this.openPinChoice('expectPinned()');
    await this.closeSessionMenu();
    if (offered === PIN) {
      throw new Error(`expectPinned() found the open session not pinned: its ${SESSION_OPTIONS} menu offers ${PIN}.\n${await this.describe()}`);
    }
    if (!(await this.pinnedSection().isVisible())) {
      throw new Error(`expectPinned() found the open session marked pinned, but the sidebar shows no Pinned section.\n${await this.describe()}`);
    }
  }

  async expectTranscript(text: string, expectedCount: 0 | 1 = 1): Promise<void> {
    const session = this.openSessionId();
    if (expectedCount === 0 && !(await this.idle())) {
      throw new Error(`expectTranscript() needs an idle product to check absence.\n${await this.describe()}`);
    }
    await this.settleConversation(`${JSON.stringify(text)} in the conversation`, async () => occurrences(await this.shownTranscript(), text) > 0);
    const view = expectedCount === 0
      ? await this.readView()
      : await this.wait('the conversation to show which messages it has rendered', () => this.readView());
    if (view === undefined) throw new Error(`expectTranscript() could not read the conversation.\n${await this.describe()}`);
    const whole = view.earlier === 'none' && view.count === (view.last?.size ?? 0);
    const transcript = whole ? await this.shownTranscript() : await this.wholeConversation('expectTranscript()');
    const times = occurrences(transcript, text);
    if (expectedCount === 0) {
      if (this.openSessionId() !== session || !(await this.idle())) {
        throw new Error(`expectTranscript() lost the settled conversation while checking absence.\n${await this.describe()}`);
      }
      if (times > 0) throw new UnexpectedTranscriptText(text, times, await this.describe());
      return;
    }
    if (times === 0) {
      throw new Error(`expectTranscript() did not find ${JSON.stringify(text)} in the conversation.\n${await this.describe()}`);
    }
    if (times > 1) {
      throw new Error(`expectTranscript() found ${JSON.stringify(text)} ${times} times in the conversation; it must appear exactly once.\n${await this.describe()}`);
    }
  }

  async expectNotice(text: string): Promise<void> {
    const shown = this.notices();
    const settled = await this.settle(
      `a notice showing ${JSON.stringify(text)}`,
      () => this.shows(shown, text, text),
      [shown],
      async () => (await this.idle()) && (await shown.settled()),
    );
    if (settled === 'over' && !(await this.revealed('expectNotice()', shown, text, text))) {
      throw new Error(`expectNotice() found no notice showing ${JSON.stringify(text)}; the notices on screen are ${JSON.stringify(await shown.allTextContents())}.\n${await this.describe()}`);
    }
    const times = await this.notices(text).count();
    if (times > 1) {
      throw new Error(`expectNotice() found ${times} notices showing ${JSON.stringify(text)}; it must appear exactly once.\n${await this.describe()}`);
    }
  }

  async awaitMessage(text: string): Promise<void> {
    const sent = this.conversation().locator('xpath=./*[@role="listitem"]').filter({ hasNot: this.page.locator(REPLY_LIST) }).filter({ hasText: text });
    await this.wait(`the conversation to show the user message ${JSON.stringify(text)}`, async () => ((await sent.count()) > 0 ? true : undefined));
  }

  async awaitConversation(size: number): Promise<void> {
    await this.wait(`the conversation to show its ${String(size)} message(s) again`, async () => ((await this.conversationSize()) >= size ? true : undefined));
  }

  async idle(): Promise<boolean> {
    if (await this.approvalShown()) return false;
    if (await this.questionShown()) return false;
    if (await this.interruptButton().isVisible()) return false;
    if (await this.sending()) return false;
    if (await this.queueShown()) return false;
    if (await this.scheduledCompaction().isVisible()) return false;
    if (await this.turnAwaitsWorktree()) return false;
    return (await this.composer().isVisible()) || (await this.expandedThread().isVisible());
  }

  private async turnAwaitsWorktree(): Promise<boolean> {
    if ((await this.turnItems().count()) > 0) return false;
    return (await this.userRows().last().getByRole('status').filter({ hasText: WORKTREE_PENDING_TURN }).count()) > 0;
  }

  async describe(): Promise<string> {
    if (this.page.isClosed()) return 'The page is closed.';
    try {
      const tree = await this.page.locator('body').ariaSnapshot();
      const page = `Page:\n${tree.split('\n').slice(-DESCRIBED_LINES).join('\n')}`;
      const elsewhere = (await this.noticeWindows()).filter(({ shown }) => shown);
      if (elsewhere.length === 0) return page;
      const notices = await Promise.all(elsewhere.map((window) => window.page.locator('body').ariaSnapshot()));
      return `${page}\nNotices in a window of their own:\n${notices.join('\n')}`;
    } catch (error) {
      return `The page could not be read: ${reasonOf(error)}`;
    }
  }

  async startCompaction(): Promise<void> {
    const { ended } = await this.submitCompact('startCompaction()');
    const outcome = await this.wait('the conversation to show Compacting context…', async () => {
      const over = await ended();
      if (over !== undefined) return over;
      return (await this.page.getByRole('status').filter({ hasText: COMPACTING }).isVisible()) && !(await this.idle()) ? ('running' as const) : undefined;
    });
    if (outcome !== 'running') throw new Error(`startCompaction() found the compaction already ${outcome}; hold the reply of the compaction lane so it is still running.\n${await this.describe()}`);
  }

  private scheduledCompaction(): Locator {
    return this.page.getByRole('status').filter({ hasText: COMPACTION_SCHEDULED });
  }

  async compactDuringTurn(instruction?: string): Promise<void> {
    const verb = 'compactDuringTurn()';
    await this.assertTurnRunning(verb);
    await this.assertEmptyInput(verb);
    const scheduled = this.scheduledCompaction();
    if (await scheduled.isVisible()) throw new Error(`${verb} found a compaction scheduled already.\n${await this.describe()}`);
    if (await this.page.getByRole('status').filter({ hasText: COMPACTING }).isVisible()) {
      throw new Error(`${verb} cannot schedule a compaction while a compaction is running.\n${await this.describe()}`);
    }
    const alreadyRunning = this.page.getByText(COMPACTION_ALREADY_RUNNING);
    const alreadyRunningBefore = await alreadyRunning.count();
    let outcome: 'scheduled' | 'compacting' | undefined;
    await this.typeCompact(verb, instruction);
    const settled = await this.settle(`the conversation to show ${JSON.stringify(COMPACTION_SCHEDULED)}`, async () => {
      if (await scheduled.isVisible()) {
        outcome = 'scheduled';
        return true;
      }
      if ((await alreadyRunning.count()) > alreadyRunningBefore) {
        outcome = 'compacting';
        return true;
      }
      return false;
    });
    if (settled === 'over') {
      throw new Error(`${verb} did not see the compaction scheduled before the turn ended.\n${await this.describe()}`);
    }
    if (outcome === 'compacting') {
      throw new Error(`${verb} cannot schedule a compaction while a compaction is running.\n${await this.describe()}`);
    }
    const shown = squashed((await scheduled.textContent({ timeout: TIMEOUTS.wait })) ?? '');
    const wanted = instruction === undefined ? COMPACTION_SCHEDULED : `${COMPACTION_SCHEDULED} · ${instruction}`;
    if (shown !== wanted) throw new Error(`${verb} wanted the conversation to show ${JSON.stringify(wanted)}, but it shows ${JSON.stringify(shown)}.\n${await this.describe()}`);
  }

  private async typeCompact(verb: string, instruction?: string): Promise<void> {
    await this.press(verb, 'the message input', this.composer());
    await this.page.keyboard.type(COMPACT_COMMAND);
    await this.page.keyboard.press('Enter');
    if (instruction !== undefined) await this.page.keyboard.type(instruction);
    await this.page.keyboard.press('Enter');
  }

  private async submitCompact(verb: string, instruction?: string): Promise<{ readonly ended: () => Promise<'failed' | 'compacted' | undefined> }> {
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const compacted = this.conversation().getByText(COMPACTED);
    const before = await compacted.count();
    const failed = this.conversation().getByText(COMPACTION_FAILED);
    const failedBefore = await failed.count();
    await this.typeCompact(verb, instruction);
    return {
      ended: async () => {
        if ((await failed.count()) > failedBefore) return 'failed';
        return (await compacted.count()) > before ? 'compacted' : undefined;
      },
    };
  }

  async compact(instruction?: string, reported?: number): Promise<void> {
    const figures = this.conversation().getByText(COMPACTION_FIGURES);
    const earlier = await figures.count();
    const { ended } = await this.submitCompact('compact()', instruction);
    const outcome = await this.wait(`the conversation to show Context compacted, or a ${COMPACTION_FAILED} divider`, async () => {
      const over = await ended();
      return over === 'compacted' && !(await this.idle()) ? undefined : over;
    });
    if (outcome === 'failed') throw new Error(`compact() saw the compaction fail.\n${await this.describe()}`);
    let shown = 'no token figures';
    let after: ShownUsage | undefined;
    const from = reported === undefined ? 'its own count' : `the ${reported} tokens the model last reported`;
    try {
      await until('the compaction to show the context usage before and after it', async () => {
        if ((await figures.count()) <= earlier) return undefined;
        const text = squashed((await figures.last().textContent()) ?? '');
        shown = JSON.stringify(text);
        after = await this.contextUsage();
        const match = COMPACTION_FIGURES.exec(text);
        if (match === null || match[2] !== after?.used) return undefined;
        return reported === undefined || figureMatches(match[1]!, reported) ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`compact() expected the compaction to count from ${from} to the ${after?.used ?? '?'} tokens the context usage shows after it, but the compaction shows ${shown}.\n${await this.describe()}`, { cause });
    }
  }

  async reload(): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`reload() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('reload()');
    const size = await this.conversationSize();
    if (size === 0) throw new Error(`reload() reloads the open conversation, but it shows no message yet; send one first.\n${await this.describe()}`);
    const reloaded = this.notices(SESSION_RELOADED);
    const failed = this.notices(REQUEST_FAILED);
    await this.closeNotices(`the ${SESSION_RELOADED} and failure notices left from earlier`, reloaded, failed);
    await this.pickCommand('reload()', RELOAD_COMMAND, RELOAD_LABEL);
    let noticed = false;
    const outcome = await this.wait(`a ${SESSION_RELOADED} notice, with the conversation still there`, async () => {
      if ((await failed.count()) > 0) return 'failed' as const;
      noticed ||= (await reloaded.count()) > 0;
      return noticed && (await this.idle()) && (await this.conversationSize()) >= size ? ('reloaded' as const) : undefined;
    });
    if (outcome === 'failed') throw new Error(`reload() saw the session fail to reload.\n${await this.describe()}`);
  }

  async useSkill(name: string, args?: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`useSkill() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('useSkill()');
    const before = await this.conversationSize();
    await this.pickCommand('useSkill()', `${SKILL_COMMAND}${name}`, name);
    await this.wait(`the message input to hold the skill ${JSON.stringify(name)}`, async () => ((await this.composerText()) === name ? true : undefined));
    if (args === undefined) return this.enter(name, before);
    const typed = `${name} ${args}`;
    await this.page.keyboard.type(args);
    await this.wait(`the message input to hold ${JSON.stringify(typed)}`, async () => ((await this.composerText()) === typed ? true : undefined));
    await this.enter(typed, before);
  }

  async mention(path: string, text: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`mention() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('mention()');
    const before = await this.conversationSize();
    const name = path.slice(path.lastIndexOf('/') + 1);
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : undefined;
    await this.press('mention()', 'the message input', this.composer());
    await this.page.keyboard.type(`@${name}`);
    const named = this.page.getByRole('option').and(this.page.locator(SHOWN)).filter({ has: this.page.locator(MENTION_NAME).getByText(name, { exact: true }) });
    const option = folder === undefined ? named.filter({ hasNot: this.page.locator(MENTION_FOLDER) }) : named.filter({ has: this.page.locator(MENTION_FOLDER).getByText(folder, { exact: true }) });
    const menu = this.page.getByRole('listbox').and(this.page.locator(SHOWN));
    const offered = await this.settle(
      `the @ menu to offer ${JSON.stringify(path)}`,
      async () => (await option.count()) === 1,
      [menu],
      async () => (await this.idle()) && (await this.page.locator(`${MENTION_SEARCHING}${SHOWN}`).count()) === 0,
    );
    if (offered === 'over') {
      if ((await option.count()) > 0) throw new Error(`mention() could not identify a unique, settled option for ${JSON.stringify(path)}.`);
      const shown = await this.page.getByRole('option').and(this.page.locator(SHOWN)).allTextContents();
      throw new Error(`mention() typed @${name}, but the @ menu does not offer ${JSON.stringify(path)} once. It offers: ${JSON.stringify(shown)}.\n${await this.describe()}`);
    }
    await this.press('mention()', `${path} in the @ menu`, option);
    await this.wait(`the message input to hold the mention of ${JSON.stringify(path)}`, async () => ((await this.composerText()) === name ? true : undefined));
    await this.page.keyboard.type(text);
    await this.enter(`${name} ${text}`, before);
    this.steered = [];
  }

  async attach(path: string, text: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`attach() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('attach()');
    const before = await this.conversationSize();
    const shown = await this.pickAttachment('attach()', path);
    await this.focusComposer('attach()');
    await this.page.keyboard.type(text);
    await this.enter(shown === 'inline' ? `${basename(path)} ${text}` : text, before);
    this.steered = [];
  }

  async addAttachment(path: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`addAttachment() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const name = basename(path);
    if ((await this.railedAttachment(name).count()) > 0) {
      throw new Error(`addAttachment() found ${JSON.stringify(name)} in the message input already; add each image once.\n${await this.describe()}`);
    }
    const shown = await this.pickAttachment('addAttachment()', path);
    if (shown === 'inline') throw new Error(`addAttachment() picked ${JSON.stringify(path)}, but the product put it into the message text instead of the ${MEDIA_RAIL}.\n${await this.describe()}`);
  }

  async removeAttachment(path: string): Promise<void> {
    const name = basename(path);
    const item = this.railedAttachment(name);
    const found = await item.count();
    if (found !== 1) {
      const shown = await this.composerArea().getByRole('list', { name: MEDIA_RAIL, exact: true }).getByRole('listitem').allTextContents();
      throw new Error(`removeAttachment() needs ${JSON.stringify(name)} in the message input once, but found it ${String(found)} times. The ${MEDIA_RAIL} shows ${JSON.stringify(shown)}.\n${await this.describe()}`);
    }
    try {
      await (await reach(item)).hover({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`removeAttachment() could not point at ${JSON.stringify(name)} in the ${MEDIA_RAIL}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    await this.press('removeAttachment()', `the remove button of ${JSON.stringify(name)}`, item.getByRole('button', { name: ATTACHMENT_REMOVE }));
    await this.wait(`${JSON.stringify(name)} to leave the ${MEDIA_RAIL}`, async () => ((await item.count()) === 0 ? true : undefined));
  }

  private async pickAttachment(verb: string, path: string): Promise<'rail' | 'inline'> {
    const file = join(this.workspace, path);
    if (!existsSync(file)) throw new Error(`${verb} found no file ${JSON.stringify(path)} in the workspace to pick.\n${await this.describe()}`);
    const name = basename(path);
    const composerArea = this.composerArea();
    await this.press(verb, ADD_MENU, composerArea.getByRole('button', { name: ADD_MENU, exact: true }));
    const chooser = this.page.waitForEvent('filechooser', { timeout: TIMEOUTS.wait });
    await this.press(verb, 'Files in the Add menu', composerArea.getByRole('menuitem', { name: ADD_FILES }));
    await (await chooser).setFiles(file);
    return this.shownAttachment(name);
  }

  private shownAttachment(name: string): Promise<'rail' | 'inline'> {
    const railed = this.railedAttachment(name);
    const inline = this.composer().locator(`[data-attachment-name=${quoted(name)}]`);
    return this.wait(`the message input to show the attachment ${JSON.stringify(name)}`, async () => {
      if ((await railed.count()) > 0) return 'rail' as const;
      if ((await inline.count()) > 0 && (await this.composerText()) === name) return 'inline' as const;
      return undefined;
    });
  }

  private railedAttachment(name: string): Locator {
    return this.composerArea()
      .getByRole('list', { name: MEDIA_RAIL, exact: true })
      .getByRole('listitem')
      .filter({ has: this.page.getByRole('button', { name, exact: true }) });
  }

  async startGoal(objective: string, by: GoalControl = 'button'): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`startGoal() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('startGoal()');
    const current = await this.goalPillName();
    if (current !== undefined) throw new Error(`startGoal() needs a session without a goal, but it shows ${JSON.stringify(current)}.\n${await this.describe()}`);
    const before = await this.conversationSize();
    if (by === 'button') await this.chooseGoalMode('startGoal()');
    await this.focusComposer('startGoal()');
    await this.page.keyboard.type(by === 'command' ? `/goal ${objective}` : objective);
    const send = this.page.getByRole('button', { name: SEND, exact: true, disabled: false });
    await this.wait('the Send button to become enabled', async () => (await send.isVisible()) || undefined);
    await this.page.keyboard.press('Enter');
    this.recalled = undefined;
    this.steered = [];
    const confirm = this.page.getByRole('dialog', { name: GOAL_START_DIALOG, exact: true }).getByRole('button', { name: CONFIRM, exact: true });
    const outcome = await this.wait(`the goal ${JSON.stringify(objective)} to start, or the product to ask before starting it`, async () => {
      if (await confirm.isVisible()) return 'asked' as const;
      return (await this.messageAfter(before, objective)) === undefined ? undefined : ('started' as const);
    });
    if (outcome === 'asked') {
      await this.press('startGoal()', `${CONFIRM} in ${JSON.stringify(GOAL_START_DIALOG)}`, confirm);
      await this.wait(`the user message ${JSON.stringify(objective)} to appear in the conversation`, () => this.messageAfter(before, objective));
    }
  }

  private async chooseGoalMode(verb: string): Promise<void> {
    const add = this.page.getByRole('button', { name: ADD_MENU, exact: true });
    const composerArea = this.composer().locator('xpath=ancestor::*').filter({ has: add }).last();
    await this.press(verb, ADD_MENU, composerArea.getByRole('button', { name: ADD_MENU, exact: true }));
    await this.press(verb, 'Goal in the Add menu', composerArea.getByRole('menuitem', { name: GOAL_ITEM }));
    if (verb !== 'startGoal()') {
      await this.wait('the message input to show goal mode with a way out of it', async () =>
        (await composerArea.getByRole('button', { name: 'Exit mode', exact: true }).isVisible()) ? true : undefined,
      );
      return;
    }
    await this.wait('the message input to ask for the goal objective', async () =>
      (await this.composer().getAttribute('aria-placeholder', { timeout: TIMEOUTS.wait })) === GOAL_PLACEHOLDER ? true : undefined,
    );
  }

  async controlGoal(action: GoalAction, by: GoalControl = 'button'): Promise<void> {
    const before = await this.goalPillName();
    if (before === undefined) throw new Error(`controlGoal() found no goal to ${action}.\n${await this.describe()}`);
    if (by === 'command') {
      await this.assertEmptyInput('controlGoal()');
      await this.typeMessage('controlGoal()', `/goal ${action}`);
      await this.page.keyboard.press('Enter');
      await this.wait(`the goal pill to stop reading ${JSON.stringify(before)} and the command to leave the message input`, async () =>
        (await this.goalPillName()) !== before && (await this.composerText()) === '' ? true : undefined,
      );
      if (action === 'pause') await this.expectGoal('paused');
      return;
    }
    const panel = this.page.locator(`${GOAL_PANEL}${SHOWN}`);
    if (!(await panel.isVisible())) await this.press('controlGoal()', `the ${JSON.stringify(before)} pill`, this.goalPill());
    await this.wait('the goal panel to open', async () => ((await panel.isVisible()) ? true : undefined));
    const control = panel.getByRole('button', { name: GOAL_CONTROLS[action], exact: true });
    if ((await control.count()) === 0) {
      throw new Error(`controlGoal() cannot ${action} the goal: the goal panel of ${JSON.stringify(before)} has no ${GOAL_CONTROLS[action]} button.\n${await this.describe()}`);
    }
    await this.press('controlGoal()', `${GOAL_CONTROLS[action]} in the goal panel`, control);
    if (action === 'cancel') {
      const yes = this.page.getByRole('dialog', { name: GOAL_CANCEL_DIALOG, exact: true }).getByRole('button', { name: GOAL_CANCEL_YES, exact: true });
      await this.press('controlGoal()', `${GOAL_CANCEL_YES} in the ${JSON.stringify(GOAL_CANCEL_DIALOG)} dialog`, yes);
    }
    const evidence = action === 'cancel' ? 'the goal pill to go away' : action === 'pause' ? `the goal pill to read ${JSON.stringify(GOAL_PILL_NAMES.paused)}` : `the goal pill to stop reading ${JSON.stringify(before)}`;
    await this.wait(evidence, async () => {
      const now = await this.goalPillName();
      if (action === 'cancel') return now === undefined ? true : undefined;
      if (action === 'pause') return now === GOAL_PILL_NAMES.paused ? true : undefined;
      return now !== before ? true : undefined;
    });
    const pressed = this.page.getByRole('button', { name: GOAL_PILL, pressed: true });
    const state = await this.wait('the goal panel to settle or close', async () => {
      if (!(await pressed.count()) || !(await panel.count())) return 'closing';
      const moving = await panel.evaluateAll((panels) =>
        panels.some((node) => node.getAnimations().some(({ playState }: { playState: string }) => playState === 'running')),
      );
      return moving ? undefined : 'open';
    });
    if (state === 'open') {
      const buttons = await panel.getByRole('button', { name: CLOSE_DOCK_PANEL, exact: true }).elementHandles();
      if (buttons.length > 1) throw new Error('controlGoal() found multiple Close panel buttons in the goal panel.');
      const button = buttons[0];
      if (button) {
        try {
          await (await reach(button)).click({ timeout: TIMEOUTS.wait });
        } catch (error) {
          if (this.page.isClosed() || (await pressed.count()) > 0) throw error;
        } finally {
          await button.dispose();
        }
      }
    }
    await this.wait('the goal panel to close', async () =>
      (await panel.count()) === 0 && (await pressed.count()) === 0 ? true : undefined,
    );
  }

  async expectGoal(state: GoalState): Promise<void> {
    const wanted = state === 'none' ? undefined : GOAL_PILL_NAMES[state];
    let shown: string | undefined;
    const settled = await this.settle(
      state === 'none' ? 'the goal pill to go away' : `the goal pill to read ${JSON.stringify(wanted)}`,
      async () => {
        shown = await this.goalPillName();
        return shown === wanted;
      },
      [this.page.locator('.dock-workbar')],
    );
    if (settled === 'over') {
      const expected = state === 'none' ? 'no goal' : `a goal that is ${state}`;
      throw new Error(`expectGoal() expected ${expected}, but the product shows ${shown === undefined ? 'no goal' : `the pill ${JSON.stringify(shown)}`}.\n${await this.describe()}`);
    }
  }

  private goalPill(): Locator {
    return this.page.getByRole('button', { name: GOAL_PILL }).and(this.page.locator(SHOWN));
  }

  private async goalPillName(): Promise<string | undefined> {
    const names = await this.goalPill().evaluateAll((pills) => pills.map((pill) => pill.getAttribute('aria-label') ?? pill.textContent ?? ''));
    return names[0]?.trim();
  }

  async setPlanMode(state: PlanModeState): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`setPlanMode() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const wanted = state === 'on';
    if ((await this.planShown()) === wanted) {
      throw new Error(`setPlanMode() asked to turn plan mode ${state}, but plan mode is already ${state}.\n${await this.describe()}`);
    }
    if (wanted) await this.armPlanMode();
    else await this.leavePlanMode();
    await this.wait(`the message input to show that plan mode is ${state}`, async () => ((await this.planShown()) === wanted ? true : undefined));
  }

  async setSwarmMode(state: SwarmModeState): Promise<void> {
    const verb = 'setSwarmMode()';
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const wanted = state === 'on';
    const composerArea = this.composerArea();
    const off = composerArea.getByRole('button', { name: SWARM_OFF, exact: true });
    if ((await off.isVisible()) === wanted) {
      throw new Error(`${verb} asked to turn Swarm mode ${state}, but Swarm mode is already ${state}.\n${await this.describe()}`);
    }
    if (wanted) {
      await this.press(verb, ADD_MENU, composerArea.getByRole('button', { name: ADD_MENU, exact: true }));
      await this.press(verb, SWARM_PILL, composerArea.getByRole('menuitem', { name: SWARM_ITEM }));
    } else {
      await this.press(verb, SWARM_OFF, off);
    }
    await this.wait(`the message input to show that Swarm mode is ${state}`, async () => ((await off.isVisible()) === wanted ? true : undefined));
  }

  async expectSwarm(description: string, members: readonly SwarmMemberStatus[]): Promise<void> {
    const verb = 'expectSwarm()';
    const finished = members.filter((status) => status === 'finished').length;
    const wanted = `${finished} / ${members.length}; ${members.map((status) => SWARM_MEMBER_LABELS[status]).join(', ')}`;
    const card = this.page.locator(`${SWARM_CARD}${SHOWN}`).filter({ has: this.page.locator(SWARM_TITLE, { hasText: exactly(description) }) }).last();
    const read = async (): Promise<string> => {
      if ((await card.count()) === 0) return 'no Swarm card';
      const [count] = await card.locator(SWARM_COUNT).allInnerTexts();
      const states = (await card.locator(SWARM_MEMBER_STATE).allInnerTexts()).map((state) => state.trim());
      const waiting = (await card.getByText(SWARM_WAITING, { exact: true }).count()) > 0;
      return `${count?.trim() ?? 'no count'}; ${states.length > 0 ? states.join(', ') : waiting ? SWARM_WAITING : 'no members'}`;
    };
    let shown = 'no Swarm card';
    let settled: 'found' | 'over';
    try {
      settled = await this.settleConversation(
        `the Swarm card ${JSON.stringify(description)} to show ${JSON.stringify(wanted)}`,
        async () => {
          shown = await read();
          return shown === wanted;
        },
        [card],
      );
    } catch (cause) {
      throw new Error(`${verb} wanted the Swarm card ${JSON.stringify(description)} to show ${JSON.stringify(wanted)}, but it shows ${JSON.stringify(shown)}.\n${reasonOf(cause)}`, { cause });
    }
    if (settled === 'over') {
      throw new Error(`${verb} wanted the Swarm card ${JSON.stringify(description)} to show ${JSON.stringify(wanted)}, but the turn ended and it shows ${JSON.stringify(shown)}.\n${await this.describe()}`);
    }
  }

  async btw(question: string, reply: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`btw() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.askSideQuestion('btw()', question, reply);
  }

  async btwDuringTurn(question: string, reply: string): Promise<void> {
    await this.assertTurnRunning('btwDuringTurn()');
    await this.askSideQuestion('btwDuringTurn()', question, reply);
  }

  private async askSideQuestion(verb: string, question: string, reply: string): Promise<void> {
    await this.assertEmptyInput(verb);
    await this.press(verb, 'the message input', this.composer());
    await this.page.keyboard.type(`${BTW_COMMAND} ${question}`);
    const send = this.page.getByRole('button', { name: SEND, exact: true, disabled: false });
    await this.wait('the Send button to become enabled', async () => (await send.isVisible()) || undefined);
    await this.page.keyboard.press('Enter');
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: SIDE_CHAT, selected: true });
    await this.wait('the side chat to open', async () => (await tab.isVisible()) || undefined);
    const asked = panel.getByText(question, { exact: true });
    const replies = panel.locator(SIDE_CHAT_REPLY);
    const working = panel.getByRole('button', { name: INTERRUPT });
    let previous: string | undefined;
    const outcome = await this.wait(`the side chat to finish answering ${JSON.stringify(question)}`, async () => {
      const ended = (await asked.count()) > 0 && !(await working.isVisible()) && ((await replies.count()) > 0 || (await panel.getByRole('alert').count()) > 0);
      if (!ended) {
        previous = undefined;
        return undefined;
      }
      if ((await replies.filter({ hasText: containing(reply) }).count()) > 0) return 'answered' as const;
      const shown = (await panel.allTextContents()).join('\n');
      const settled = shown === previous;
      previous = shown;
      return settled ? ('over' as const) : undefined;
    });
    const shown = await this.cardLines(panel);
    await this.closeSideChat(verb, panel, tab);
    if (outcome === 'over') {
      throw new Error(`${verb} asked ${JSON.stringify(question)}, but the side chat ended without ${JSON.stringify(reply)}. The side chat showed:\n${shown}\n${await this.describe()}`);
    }
  }

  async newSession(): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`newSession() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.press('newSession()', `the ${NEW_SESSION} button`, this.newSessionButton().first());
    await this.wait('a new, empty conversation', async () => ((await this.conversationSize()) === 0 && (await this.emptyConversationReady()) ? true : undefined));
  }

  async newWorktreeSession(): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`newWorktreeSession() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('newWorktreeSession()');
    await this.newSession();
    const environment = this.page.getByRole('button', { name: ENVIRONMENT });
    await this.press('newWorktreeSession()', 'the Environment button', environment);
    const menu = this.page.getByRole('menu', { name: 'Environment', exact: true });
    const worktree = menu.getByRole('menuitemradio', { name: /^Worktree\b/ });
    await this.wait('the Worktree choice to finish checking the project', async () =>
      (await worktree.isVisible()) && !(await worktree.getByRole('status', { name: 'Checking whether the project is a Git repository', exact: true }).isVisible()) ? true : undefined,
    );
    if (await worktree.isDisabled()) {
      const explanation = (await worktree.innerText()).replaceAll('\n', ' ');
      await this.page.keyboard.press('Escape');
      await this.wait('the Environment menu to close', async () => ((await menu.isVisible()) ? undefined : true));
      throw new Error(`newWorktreeSession() found that the product cannot create a worktree here: ${explanation}\n${await this.describe()}`);
    }
    await this.press('newWorktreeSession()', 'Worktree in the Environment menu', worktree);
    await this.wait('the environment to become Worktree', async () =>
      (await this.page.getByRole('button', { name: WORKTREE_DRAFT, exact: true }).isVisible()) && !(await menu.isVisible()) ? true : undefined,
    );
  }

  async sendToBlockedWorktree(text: string): Promise<void> {
    const verb = 'sendToBlockedWorktree()';
    if (!(await this.idle()) || await this.conversationSize() !== 0 ||
        !(await this.page.getByRole('button', { name: WORKTREE_DRAFT, exact: true }).isVisible())) {
      throw new Error(`${verb} needs a new Worktree draft.`);
    }
    await this.assertEmptyInput(verb);
    await this.typeMessage(verb, text);
    await this.pressSend();
    const position = await this.wait('the pending worktree message', () => this.messageAfter(0, text));
    await this.waitForWorktreeSetup(position, WORKTREE_FAILED);
    const card = this.page.getByRole('group', { name: WORKTREE_FAILED, exact: true });
    await this.wait('the failed checkout to offer a retry and local mode', async () =>
      (await card.getByRole('button', { name: 'Retry', exact: true }).isVisible()) &&
      (await card.getByRole('button', { name: USE_LOCAL, exact: true }).isVisible()) ? true : undefined,
    );
    this.steered = [];
  }

  async expectWorktreeWrite(checkout: string, file: string): Promise<void> {
    const expected = join(checkout, file).replaceAll('\\', '/');
    if (await this.pendingAsk('a write to the selected checkout') !== 'approval') {
      throw new Error('expectWorktreeWrite() found no pending approval.');
    }
    const lines = (await this.approvalCard().innerText({ timeout: TIMEOUTS.wait })).split('\n').map((line) => line.trim());
    if (APPROVAL_TITLES[lines[0]!] !== 'Write' || lines[1]?.replaceAll('\\', '/') !== expected) {
      throw new Error(`expectWorktreeWrite() expected a write to ${expected}, saw ${lines.slice(0, 2).join(' ')}.`);
    }
  }

  async resolveWorktreeFailure(choice: WorktreeRecovery): Promise<void> {
    const verb = 'resolveWorktreeFailure()';
    if (typeof choice === 'object') {
      const target = await this.otherSessionTitled(verb, choice.session);
      await this.checkSessionTarget(verb, target);
      await this.press(verb, 'the session with a missing checkout', this.sessionRow(target.id).locator(SESSION_TITLE));
      const missing = this.page.getByRole('group', { name: 'Worktree no longer exists', exact: true });
      await this.wait('the missing worktree card for the selected conversation', async () =>
        this.openSessionId() === target.id && (await missing.isVisible()) ? true : undefined,
      );
      const description = await missing.innerText({ timeout: TIMEOUTS.wait });
      if (!description.includes(`from branch ${choice.branch} or `)) throw new Error(`${verb} was not offered branch ${choice.branch}: ${description}`);
      await this.press(verb, 'Recreate Worktree', missing.getByRole('button', { name: 'Recreate Worktree', exact: true }));
      await this.wait('the restored worktree and its message input', async () =>
        !(await this.page.locator('[data-worktree-invalid]').isVisible()) && (await this.idle()) ? true : undefined,
      );
      await this.showOpenedSession(verb, choice.session, target.id);
      return;
    }
    const card = this.page.getByRole('group', { name: WORKTREE_FAILED, exact: true });
    if (!(await card.isVisible())) throw new Error(`${verb} found no failed Worktree creation to resolve.`);
    const action = choice === 'retry' ? 'Retry' : USE_LOCAL;
    await this.press(verb, action, card.getByRole('button', { name: action, exact: true }));
    const outcome = choice === 'retry' ? 'Worktree created' : 'Switched to Local Mode';
    const block = this.conversation().locator('[data-worktree-create-block]');
    await this.wait(`the setup card to report ${outcome}`, async () =>
      !(await card.isVisible()) && (await block.getByRole('status').innerText({ timeout: TIMEOUTS.wait })).trim() === outcome ? true : undefined,
    );
  }

  async refreshWorktrees(sizesMB: Readonly<Record<string, number>>, total: number, open?: string): Promise<void> {
    const verb = 'refreshWorktrees()';
    const target = open === undefined ? undefined : await this.otherSessionTitled(verb, open);
    const settings = await this.openSettings(verb, WORKTREE_SETTINGS);
    try {
      const listed = await this.refreshWorktreeRows(verb, settings);
      const rows = settings.locator(WORKTREE_ROW);
      if (listed.length !== Object.keys(sizesMB).length) {
        throw new Error(`${verb} expected ${Object.keys(sizesMB).length} checkouts, saw ${JSON.stringify(listed)}.`);
      }
      const rowFor = (title: string) => rows.filter({ has: this.page.getByText(title, { exact: true }) });
      for (const [title, size] of Object.entries(sizesMB)) {
        const row = rowFor(title);
        if (await row.count() !== 1 || !(await row.getByRole('button', { name: 'Open Session', exact: true }).isVisible())) {
          throw new Error(`${verb} needs one linked checkout for ${JSON.stringify(title)}, saw ${JSON.stringify(listed)}.`);
        }
        const shown = await row.locator('.manage-row__size').innerText({ timeout: TIMEOUTS.wait });
        if (shown.trim() !== `${size} MB`) throw new Error(`${verb} expected ${size} MB for ${JSON.stringify(title)}, saw ${shown}.`);
      }
      if (!(await settings.getByText(`Total: ${total} MB.`, { exact: true }).isVisible())) {
        throw new Error(`${verb} expected a total of ${total} MB.\n${await this.describe()}`);
      }
      if (open !== undefined && target !== undefined) {
        await this.checkSessionTarget(verb, target);
        await this.press(verb, 'Open Session', rowFor(open).getByRole('button', { name: 'Open Session', exact: true }));
        await this.showOpenedSession(verb, open, target.id);
      }
    } finally {
      if (await settings.isVisible()) await this.closeSettings(verb, settings);
    }
  }

  private async refreshWorktreeRows(verb: string, settings: Locator): Promise<string[]> {
    const rows = settings.locator(WORKTREE_ROW);
    const refresh = settings.getByRole('button', { name: WORKTREES_REFRESH, exact: true });
    await this.wait(`the ${JSON.stringify(WORKTREES_REFRESH)} button of the Worktrees settings`, async () => ((await refresh.isVisible()) && (await refresh.isEnabled()) ? true : undefined));
    await this.press(verb, WORKTREES_REFRESH, refresh);
    const listed = await this.wait(`the ${JSON.stringify(CREATED_WORKTREES)} list to finish refreshing`, async () => {
      if (await settings.getByText(WORKTREES_LOAD_FAILED, { exact: true }).isVisible()) return { kind: 'failed' as const };
      if (!(await settings.getByRole('heading', { name: CREATED_WORKTREES, exact: true }).isVisible()) || (await settings.getByText(WORKTREES_LOADING, { exact: true }).isVisible()) || !(await refresh.isEnabled())) return undefined;
      return { kind: 'listed' as const, shown: await rows.allTextContents() };
    });
    if (listed.kind === 'failed') throw new Error(`${verb} saw the settings show ${JSON.stringify(WORKTREES_LOAD_FAILED)}.\n${await this.describe()}`);
    return listed.shown;
  }

  async deleteWorktree(choice: 'keep' | 'delete', uncommittedFiles: number): Promise<void> {
    const settings = await this.openSettings('deleteWorktree()', WORKTREE_SETTINGS);
    const confirm = this.page.getByRole('dialog', { name: DELETE_WORKTREE, exact: true });
    try {
      const rows = settings.locator(WORKTREE_ROW);
      const listed = await this.refreshWorktreeRows('deleteWorktree()', settings);
      if (listed.length !== 1) {
        throw new Error(`deleteWorktree() needs exactly one worktree besides the source checkout; found ${listed.length}: ${JSON.stringify(listed)}.\n${await this.describe()}`);
      }
      const row = rows.first();
      const remove = row.getByRole('button', { name: 'Delete', exact: true });
      if ((await remove.getAttribute('aria-disabled')) === 'true') {
        throw new Error(`deleteWorktree() found the Delete button of the worktree unavailable: ${listed[0]}\n${await this.describe()}`);
      }
      await this.press('deleteWorktree()', 'Delete on the worktree row', remove);
      await this.wait(`the ${JSON.stringify(DELETE_WORKTREE)} confirmation`, async () => ((await confirm.isVisible()) ? true : undefined));
      const text = (await confirm.allTextContents()).join('\n');
      const losses = [...text.matchAll(/\b(\d+) files? (?:is|are) uncommitted\b/g)].map((match) => Number(match[1]));
      const lossShown =
        uncommittedFiles === 0
          ? losses.length === 0 && NO_UNCOMMITTED_FILES.test(text)
          : losses.length === 1 && losses[0] === uncommittedFiles && text.includes(UNRECOVERABLE);
      if (!lossShown) {
        throw new Error(
          `deleteWorktree() did not answer the confirmation: it warns about ${losses.length === 0 ? 'no uncommitted files' : `${losses.join(', ')} uncommitted file(s)`}, but the scenario expected ${uncommittedFiles}. It says:\n${text}\n${await this.describe()}`,
        );
      }
      const branch = confirm.getByRole('checkbox', { name: ALSO_DELETE_BRANCH });
      if ((await branch.count()) > 0 && (await branch.isChecked())) throw new Error(`deleteWorktree() found ${JSON.stringify(await branch.textContent())} ticked before it chose anything.\n${await this.describe()}`);
      const button = choice === 'keep' ? CANCEL : 'Delete';
      await this.press('deleteWorktree()', button, confirm.getByRole('button', { name: button, exact: true }));
      const outcome = await this.wait(choice === 'keep' ? 'the confirmation to close with the worktree still listed' : 'the worktree to leave the list', async () => {
        const shown = await rows.allTextContents();
        if (shown.some((entry) => entry.includes(DELETION_FAILED))) return { kind: 'failed' as const, shown };
        if (await confirm.isVisible()) return undefined;
        return shown.length === (choice === 'keep' ? 1 : 0) ? { kind: 'done' as const } : undefined;
      });
      if (outcome.kind === 'failed') throw new Error(`deleteWorktree() saw the deletion fail: ${JSON.stringify(outcome.shown)}\n${await this.describe()}`);
    } finally {
      if (await confirm.isVisible()) {
        await this.page.keyboard.press('Escape');
        await this.wait('the worktree confirmation to close', async () => ((await confirm.isVisible()) ? undefined : true));
      }
      await this.closeSettings('deleteWorktree()', settings);
    }
  }

  async fork(): Promise<void> {
    await this.openFork('fork()', async (source) => {
      const menu = await this.sessionMenu('fork()', source);
      await this.press('fork()', FORK_SESSION, menu.getByRole('menuitem', { name: FORK_SESSION, exact: true }));
    });
  }

  async forkAfter(reply: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`forkAfter() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.openFork('forkAfter()', async () => {
      const rows = this.conversation().locator(`:scope > ${ROW}`).filter({ has: this.page.locator(REPLY_LIST) }).filter({ hasText: containing(reply) });
      const found = await rows.count();
      if (found !== 1) throw new Error(`forkAfter() needs the reply ${JSON.stringify(reply)} in the conversation once, but found it ${found} times.\n${await this.describe()}`);
      await (await reach(rows)).hover({ timeout: TIMEOUTS.wait });
      await this.press('forkAfter()', FORK_FROM_HERE, rows.getByRole('button', { name: FORK_FROM_HERE, exact: true }));
    });
  }

  private async openFork(verb: string, choose: (source: string) => Promise<void>): Promise<void> {
    const source = this.openSessionId();
    if (source === undefined) throw new Error(`${verb} needs a session with messages, but the page has no session open.\n${await this.describe()}`);
    if ((await this.conversationSize()) === 0) throw new Error(`${verb} needs a session with messages, but the conversation is empty.\n${await this.describe()}`);
    const before = new Set((await this.sessionRows()).map((row) => row.id));
    await choose(source);
    await this.wait('the page to open the forked session', async () => {
      const opened = this.openSessionId();
      return opened !== undefined && opened !== source && !before.has(opened) && (await this.conversationSize()) > 0 ? true : undefined;
    });
  }

  async deleteSession(title: string): Promise<void> {
    const target = await this.closedSession('deleteSession()', title);
    const menu = await this.sessionMenu('deleteSession()', target.id);
    await this.checkSessionTarget('deleteSession()', target);
    await this.press('deleteSession()', 'Delete', menu.getByRole('menuitem', { name: 'Delete', exact: true }));
    const confirm = this.page.getByRole('dialog', { name: DELETE_SESSION });
    await confirm.waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    await this.checkSessionTarget('deleteSession()', target);
    await this.press('deleteSession()', PERMANENTLY_DELETE, confirm.getByRole('button', { name: PERMANENTLY_DELETE, exact: true }));
    await this.waitForRemoval(target);
  }

  async archiveSession(title: string): Promise<void> {
    const target = await this.closedSession('archiveSession()', title);
    const menu = await this.sessionMenu('archiveSession()', target.id);
    const peer = this.originalTab ?? (this.otherTabs.size === 1 ? [...this.otherTabs][0] : undefined);
    const picture = this.originalTab?.picture ?? this.picture;
    if (peer) await peer.checkSessionTarget('archiveSession()', target);
    await this.checkSessionTarget('archiveSession()', target);
    const archive = async (): Promise<void> => {
      await this.press('archiveSession()', 'Archive', menu.getByRole('menuitem', { name: 'Archive', exact: true }));
      await this.waitForRemoval(target);
      if (peer) await peer.waitForRemoval(target);
    };
    if (picture && peer) await picture.archiveFrom(this.page, peer.page, target.id, archive);
    else await archive();
  }

  async undoArchive(): Promise<void> {
    const undo = this.page.getByRole('button', { name: 'Undo', exact: true });
    if (!(await undo.isVisible())) {
      throw new Error(`undoArchive() found no notice about an archived session; it shows only for a few seconds after archiveSession().\n${await this.describe()}`);
    }
    await this.press('undoArchive()', 'Undo on the notice that a session was archived', undo);
    await this.wait('the notice about the archived session to close', async () => !(await undo.isVisible()) || undefined);
  }

  async restoreSession(title: string): Promise<void> {
    const settings = await this.openSettings('restoreSession()', ARCHIVED_SETTINGS);
    try {
      const rows = settings.locator(ARCHIVED_ROW);
      let previous: string | undefined;
      const archived = await this.wait(`the ${JSON.stringify(ARCHIVED_TITLE)} list to finish loading`, async () => {
        if (!(await settings.getByRole('heading', { name: ARCHIVED_TITLE, exact: true }).isVisible()) || (await settings.getByText(ARCHIVED_LOADING, { exact: true }).isVisible())) return undefined;
        const names = (await rows.locator(ARCHIVED_NAME).allTextContents()).map((name) => name.trim());
        const reading = JSON.stringify(names);
        const settled = reading === previous;
        previous = reading;
        return settled ? names : undefined;
      });
      const matching = archived.filter((name) => name === title).length;
      if (matching !== 1) {
        const problem = matching === 0 ? `found no archived session titled ${JSON.stringify(title)}` : `found ${matching} archived sessions titled ${JSON.stringify(title)}`;
        throw new Error(`restoreSession() ${problem}. ${ARCHIVED_SETTINGS} lists ${JSON.stringify(archived)}.\n${await this.describe()}`);
      }
      const row = rows.filter({ has: this.page.locator(ARCHIVED_NAME).getByText(title, { exact: true }) });
      await this.press('restoreSession()', `${RESTORE} on the archived session ${JSON.stringify(title)}`, row.getByRole('button', { name: RESTORE, exact: true }));
      await this.wait(`the session ${JSON.stringify(title)} to leave ${ARCHIVED_SETTINGS} and come back to the sidebar`, async () =>
        (await row.count()) === 0 && (await this.sessionRows()).some((shown) => shown.title === title) ? true : undefined,
      );
    } finally {
      await this.closeSettings('restoreSession()', settings);
    }
  }

  async expectSessions(titles: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    try {
      await waitForSidebarSessions(titles, async () => {
        if (this.page.isClosed()) return 'closed';
        return (await readSidebar(this.sidebar()))?.map((row) => row.title);
      }, TIMEOUTS.server, control?.against);
    } catch (cause) {
      throw mismatch(`${reasonOf(cause)}\n${await this.describe()}`, cause instanceof ObservedMismatch, cause);
    }
  }

  async expectSessionTarget(reply: string, sessionId: string, replyId?: string): Promise<void> {
    const active = this.openSessionId();
    if (!active || active !== sessionId) throw new Error(`expectSessionTarget() expected session ${sessionId}, but the window shows ${String(active)}.`);
    const row = this.conversation().locator('.a-msg[data-turn-id]').filter({ has: this.page.getByText(reply, { exact: true }) });
    if ((await row.count()) !== 1) throw new Error('expectSessionTarget() needs a unique visible reply in the open conversation.');
    if (replyId === undefined) return;
    const actual = await row.getAttribute('data-turn-id', { timeout: TIMEOUTS.wait });
    if (!actual || actual !== replyId) throw new Error(`expectSessionTarget() expected reply ${replyId}, but the selected answer belongs to ${String(actual)}.`);
  }

  async expectSessionBadge(title: string, badge: SessionBadge): Promise<void> {
    const { rows, current } = await this.titledRows(title);
    const matching = rows.filter((row) => row.title === title);
    if (matching.length !== 1) {
      const reason = matching.length === 0 ? 'no session has that title' : `${matching.length} sessions have that title`;
      throw new Error(`expectSessionBadge() cannot pick the session ${JSON.stringify(title)}: ${reason}. The sidebar lists ${describeRows(rows, this.openSessionId())}.\n${await this.describe()}`);
    }
    const target = matching[0]!.id;
    const row = this.sessionRow(target).filter({ visible: true });
    const busy = this.page.getByRole('status', { name: SESSION_BUSY, exact: true });
    const unread = this.page.getByTestId(UNREAD_MARK).filter({ visible: true });
    const approval = this.page.getByText(SESSION_BADGE_LABELS.approval, { exact: true }).filter({ visible: true });
    const question = this.page.getByText(SESSION_BADGE_LABELS.question, { exact: true }).filter({ visible: true });
    const ready = row.filter({ hasNot: busy });
    const unmarked = ready.filter({ hasNot: unread.or(approval).or(question) });
    try {
      await this.page.mouse.move(0, 0);
      await waitForSessionBadge(title, badge, async () => {
        if (this.page.isClosed()) return 'closed';
        const shown: SessionBadge[] = [];
        if ((await row.filter({ has: busy }).count()) > 0) return { marks: ['working'], open: this.openSessionId() === target };
        if ((await ready.filter({ has: unread }).count()) > 0) shown.push('unread');
        if ((await ready.filter({ has: approval }).count()) > 0) shown.push('approval');
        if ((await ready.filter({ has: question }).count()) > 0) shown.push('question');
        if (shown.length === 0 && (await unmarked.count()) === 0) return undefined;
        return { marks: shown, open: this.openSessionId() === target };
      }, () => this.idle(), TIMEOUTS.server);
      await this.checkSessionTarget('expectSessionBadge()', { title, current, id: target });
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  private async openProjectOptions(verb: string, name: string): Promise<Locator> {
    const group = this.projectGroup(name);
    if ((await group.count()) !== 1) throw new Error(`${verb} needs one project named ${JSON.stringify(name)} in the sidebar.\n${await this.describe()}`);
    const id = await group.getAttribute(PROJECT_ID, { timeout: TIMEOUTS.wait });
    if (!id) throw new Error(`${verb} could not identify the project ${JSON.stringify(name)}.`);
    await (await reach(group.getByText(name, { exact: true }).first())).hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, 'the project options', group.getByRole('button', { name: 'Options', exact: true }).first());
    return this.sidebar().locator(`[${PROJECT_ID}=${quoted(id)}]`);
  }

  async renameProject(from: string, to: string): Promise<void> {
    const verb = 'renameProject()';
    if (!to.trim() || to === from) throw new Error(`${verb} needs a different, nonempty name.`);
    const group = await this.openProjectOptions(verb, from);
    await this.press(verb, 'Rename', this.page.getByRole('menuitem', { name: 'Rename', exact: true }));
    const input = group.getByRole('textbox');
    await input.fill(to, { timeout: TIMEOUTS.wait });
    await input.press('Enter', { timeout: TIMEOUTS.wait });
    await this.wait(`the same project to be named ${to}`, async () =>
      (await group.getByText(to, { exact: true }).isVisible()) && !(await input.isVisible()) ? true : undefined,
    );
  }

  async setProjectPinned(name: string, pinned: boolean): Promise<void> {
    const verb = 'setProjectPinned()';
    const group = await this.openProjectOptions(verb, name);
    const choice = pinned ? PIN : UNPIN;
    const other = this.page.getByRole('menuitem', { name: pinned ? UNPIN : PIN, exact: true });
    const action = this.page.getByRole('menuitem', { name: choice, exact: true });
    await action.or(other).waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    if (await other.isVisible()) {
      await this.page.keyboard.press('Escape');
      throw new Error(`${verb} found ${name} already ${pinned ? 'pinned' : 'unpinned'}.`);
    }
    await this.press(verb, choice, action);
    await this.wait(`${name} to ${pinned ? 'enter' : 'leave'} the pinned section`, async () =>
      (await group.getByText(name, { exact: true }).isVisible()) && (await group.getAttribute('data-pin-key', { timeout: TIMEOUTS.wait }) !== null) === pinned ? true : undefined,
    );
  }

  async importProjectDirectory(directory: string): Promise<void> {
    const verb = 'importProjectDirectory()';
    await this.openProjectOptions(verb, this.workspaceName());
    await this.press(verb, 'Edit project', this.page.getByRole('menuitem', { name: 'Edit project', exact: true }));
    const dialog = this.page.getByRole('dialog', { name: 'Edit project' });
    const folder = dialog.getByLabel(directory, { exact: true });
    const importButton = dialog.getByRole('button', { name: 'Import config from primary directory' });
    await importButton.waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    if (await folder.isVisible()) {
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel' }));
      throw new Error(`${verb} found ${directory} already listed before import.`);
    }
    await this.press(verb, 'Import config', importButton);
    const empty = dialog.getByText('No importable directories in this project local.toml', { exact: true });
    await folder.or(empty).waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    if (await empty.isVisible()) {
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel' }));
      throw new Error(`${verb} found no importable directories.`);
    }
    await this.press(verb, 'Save', dialog.getByRole('button', { name: 'Save', exact: true }));
    await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  private filesPanel(): Locator {
    return this.page.getByRole('complementary', { name: DETAIL_PANEL }).locator(`.files-panel${SHOWN}`);
  }

  private async checkFilePreview(verb: string, line: string): Promise<void> {
    const lines = this.filesPanel().locator('[data-panel-content] [data-line] .hl-text:visible');
    await lines.first().waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    const shown = await lines.allInnerTexts();
    if (!shown.includes(line)) {
      throw new Error(`${verb} expected the preview to show ${JSON.stringify(line)} but saw ${JSON.stringify(shown)}.`);
    }
  }

  async previewTreeFile(path: string, line: string, switchTo?: string): Promise<void> {
    const verb = 'previewTreeFile()';
    const panel = this.filesPanel();
    if (!(await panel.isVisible())) {
      await this.focusComposer(verb);
      await this.page.keyboard.press('ControlOrMeta+Shift+e');
      await panel.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    }
    if (switchTo !== undefined) {
      const roots = panel.getByRole('button', { name: 'Switch file tree root' });
      if (!(await roots.isVisible())) throw new Error(`${verb} cannot switch to ${switchTo}: the file tree has no root selector.`);
      await this.press(verb, 'Switch file tree root', roots);
      const item = panel.getByRole('menuitemradio').and(this.page.getByTitle(switchTo, { exact: true }));
      await this.press(verb, switchTo, item);
      await this.wait('the selected root to change and the old preview to close', async () =>
        (await roots.innerText({ timeout: TIMEOUTS.wait })).trim() === basename(switchTo) &&
        (await panel.getByText('Select a file to preview', { exact: true }).isVisible()) &&
        !(await panel.locator('[data-panel-content]').isVisible()) ? true : undefined,
      );
    }
    const parts = path.split('/');
    const row = (part: string) => panel.locator(`[data-file-path=${quoted(part)}]`);
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = parts.slice(0, depth).join('/');
      if (!(await row(`${folder}/${parts[depth]}`).isVisible())) await this.press(verb, folder, row(folder));
    }
    await this.press(verb, path, row(path));
    await panel.locator(`[data-file-path=${quoted(path)}].is-selected`).waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    await this.checkFilePreview(verb, line);
  }

  async reopenFilesPanel(line: string): Promise<void> {
    const verb = 'reopenFilesPanel()';
    const panel = this.filesPanel();
    if (!(await panel.isVisible())) throw new Error(`${verb} needs an open Files panel.`);
    await this.press(verb, 'Close right panel', this.page.getByRole('button', { name: 'Close right panel', exact: true }));
    await panel.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
    await this.press(verb, 'Open right panel', this.page.getByRole('button', { name: 'Open right panel', exact: true }));
    const detail = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tabs = detail.getByRole('tab', { selected: true });
    await tabs.first().waitFor({ state: 'visible', timeout: TIMEOUTS.wait });
    if (!(await detail.getByRole('tab', { name: 'Files', selected: true, exact: true }).isVisible())) {
      throw new Error(`${verb} expected Files to be active after reopening the panel, saw ${JSON.stringify(await tabs.allInnerTexts())}.`);
    }
    await this.checkFilePreview(verb, line);
  }

  async sendTreeFile(path: string, text: string): Promise<void> {
    const verb = 'sendTreeFile()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle conversation.`);
    await this.assertEmptyInput(verb);
    const file = this.filesPanel().locator(`[data-file-path=${quoted(path)}].is-selected`);
    if (!(await file.isVisible())) throw new Error(`${verb} needs ${path} selected in the file tree.`);
    const before = await this.conversationSize();
    await (await reach(file)).hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, 'More actions', file.getByRole('button', { name: 'More actions' }));
    await this.press(verb, 'Add to chat', this.page.getByRole('menuitem', { name: 'Add to chat', exact: true }));
    const name = basename(path);
    await this.wait('the selected filename in the composer', async () => (await this.composerText()) === name || undefined);
    await this.focusComposer(verb);
    await this.page.keyboard.type(text);
    await this.enter(`${name} ${text}`, before);
    this.steered = [];
  }

  async removeWorkspace(): Promise<void> {
    const name = this.workspaceName();
    const group = this.projectGroup(name);
    if ((await group.count()) !== 1) throw new Error(`removeWorkspace() found no project ${JSON.stringify(name)} in the sidebar.\n${await this.describe()}`);
    await (await reach(group.getByText(name, { exact: true }).first())).hover({ timeout: TIMEOUTS.wait });
    await this.press('removeWorkspace()', 'the project options', group.getByRole('button', { name: 'Options', exact: true }).first());
    await this.press('removeWorkspace()', REMOVE_PROJECT, this.page.getByRole('menuitem', { name: REMOVE_PROJECT, exact: true }));
    const confirm = this.page.getByRole('dialog').filter({ hasText: `Remove "${name}" from the sidebar?` });
    await this.press('removeWorkspace()', 'Remove', confirm.getByRole('button', { name: 'Remove', exact: true }));
    await this.wait(`the sidebar to drop the project ${JSON.stringify(name)}`, async () => ((await group.count()) === 0 ? true : undefined));
  }

  async addWorkspace(): Promise<void> {
    const name = this.workspaceName();
    if ((await this.projectGroup(name).count()) > 0) throw new Error(`addWorkspace() found the project ${JSON.stringify(name)} already in the sidebar; remove it first.\n${await this.describe()}`);
    await this.press('addWorkspace()', NEW_PROJECT, this.sidebar().getByRole('button', { name: NEW_PROJECT, exact: true }));
    await this.createProject('addWorkspace()', this.workspace);
  }

  private async createProject(verb: string, folder: string, ...more: readonly string[]): Promise<void> {
    const name = basename(folder);
    const folders = [folder, ...more];
    const dialog = this.page.getByRole('dialog', { name: NEW_PROJECT_DIALOG });
    await this.press(verb, ADD_FOLDERS, dialog.getByRole('button', { name: ADD_FOLDERS, exact: true }));
    const picker = this.page.getByRole('dialog', { name: ADD_PROJECT_DIALOG });
    const path = picker.getByRole('combobox', { name: PROJECT_PATH, exact: true });
    const add = picker.getByRole('button', { name: 'Add', exact: true });
    await this.wait(`${ADD_PROJECT_DIALOG} to open its first folder`, async () =>
      (await path.inputValue({ timeout: TIMEOUTS.wait }).catch(() => '')) !== '' && (await picker.getByText(LOADING_FOLDERS, { exact: true }).count()) === 0 ? true : undefined,
    );
    for (const one of folders) {
      try {
        await path.fill(one, { timeout: TIMEOUTS.wait });
      } catch (cause) {
        throw new Error(`${verb} could not type the folder into ${ADD_PROJECT_DIALOG}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
      }
      await this.wait(`${ADD_PROJECT_DIALOG} to accept the typed folder`, async () =>
        (await path.inputValue({ timeout: TIMEOUTS.wait }).catch(() => '')) === one && (await add.isVisible()) ? true : undefined,
      );
      await this.press(verb, 'Add', add);
    }
    const addAll = folders.length === 1 ? ADD_ONE_FOLDER : `Add folders (${String(folders.length)})`;
    await this.press(verb, addAll, picker.getByRole('button', { name: addAll, exact: true }));
    await this.wait(`${ADD_PROJECT_DIALOG} to hand the folder to ${NEW_PROJECT_DIALOG}`, async () => ((await picker.count()) === 0 ? true : undefined));
    await this.press(verb, 'Create', dialog.getByRole('button', { name: 'Create', exact: true }));
    await this.wait(`the sidebar to list the project ${JSON.stringify(name)}`, async () => ((await this.projectGroup(name).count()) === 1 && !(await dialog.isVisible()) ? true : undefined));
  }

  private workspaceName(): string {
    return this.workspace.slice(Math.max(this.workspace.lastIndexOf('/'), this.workspace.lastIndexOf('\\')) + 1);
  }

  private projectGroup(name: string): Locator {
    return this.sidebar().locator(`[${PROJECT_ID}]`).filter({ has: this.page.getByText(name, { exact: true }) });
  }

  projectWithActiveSession(name: string): Locator {
    return this.projectGroup(name).filter({ has: this.page.locator(`[${SESSION_ID}].on`) });
  }

  private sessionRow(id: string): Locator {
    return this.sidebar().locator(`[${SESSION_ID}=${quoted(id)}]`);
  }

  private async sessionRows(): Promise<SessionRowReading[]> {
    return (await readSidebar(this.sidebar())) ?? [];
  }

  private openSessionId(): string | undefined {
    return OPEN_SESSION.exec(this.page.url())?.[1];
  }

  private async titledRows(title: string) {
    try {
      return await waitForSessionTitles(title, async () => this.page.isClosed() ? 'closed' : readSidebar(this.sidebar()), () => this.openSessionId(), TIMEOUTS.server);
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  private async checkSessionTarget(verb: string, target: SessionTarget): Promise<void> {
    const rows = await readSidebar(this.sidebar());
    const matches = rows?.filter(row => row.title === target.title);
    const changed = this.openSessionId() !== target.current || rows?.some(row => row.active && row.id !== target.current);
    if (changed || !rows || rows.some(row => !row.title) || matches?.length !== 1 || matches[0]!.id !== target.id) {
      throw new Error(`${verb} session identity changed for ${JSON.stringify(target.title)} (expected ${target.id}).\n${await this.describe()}`);
    }
  }

  private async waitForRemoval(target: SessionTarget): Promise<void> {
    await this.wait(`the sidebar to drop the session ${JSON.stringify(target.title)} without switching sessions`, async () => {
      const rows = await readSidebar(this.sidebar());
      if (!rows || this.openSessionId() !== target.current || rows.some(row => row.active && row.id !== target.current)) return undefined;
      if (target.current && !rows.some(row => row.id === target.current)) return undefined;
      return rows.every(row => row.id !== target.id && row.title !== target.title) || undefined;
    });
  }

  private async closedSession(verb: string, title: string): Promise<SessionTarget> {
    const { rows, current } = await this.titledRows(title);
    const matching = rows.filter((row) => row.title === title);
    if (matching.length !== 1 || matching[0]!.id === current) {
      const reason =
        matching.length === 0 ? 'no session has that title' : matching.length > 1 ? `${matching.length} sessions have that title` : 'it is the open session; open another one first';
      throw new Error(`${verb} cannot pick the session ${JSON.stringify(title)}: ${reason}. The sidebar lists ${describeRows(rows, current)}.\n${await this.describe()}`);
    }
    return { title, id: matching[0]!.id, current };
  }

  private async sessionMenu(verb: string, id: string): Promise<Locator> {
    const row = this.sessionRow(id);
    try {
      await (await reach(row.locator(SESSION_TITLE))).click({ button: 'right', timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} could not open the menu of the session ${id}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    const menu = this.page.getByRole('menu');
    await this.wait(`the menu of the session ${id} to open`, async () => ((await menu.count()) === 1 && (await menu.isVisible()) ? true : undefined));
    return menu;
  }

  async openSession(title: string): Promise<void> {
    const target = await this.otherSessionTitled('openSession()', title);
    await this.checkSessionTarget('openSession()', target);
    await this.press('openSession()', `the session ${JSON.stringify(title)} in the sidebar`, this.sessionRow(target.id).locator(SESSION_TITLE));
    await this.showOpenedSession('openSession()', title, target.id);
  }

  private async chooseResult(dialog: Locator, result: Locator, title: string): Promise<void> {
    const options = dialog.getByRole('option');
    const chosen = async (): Promise<number> => (await options.evaluateAll((items) => items.map((item) => item.getAttribute('aria-selected')))).indexOf('true');
    while ((await result.getAttribute('aria-selected')) !== 'true') {
      const from = await chosen();
      if (from === (await options.count()) - 1) throw new Error(`searchSession() reached the last result without choosing ${JSON.stringify(title)}.\n${await this.describe()}`);
      await this.page.keyboard.press('ArrowDown');
      await this.wait('the search to choose the next result', async () => ((await chosen()) === from + 1 ? true : undefined));
    }
    await this.page.keyboard.press('Enter');
  }

  async openBrokenSession(title: string, problem: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`openBrokenSession() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    const target = await this.otherSessionTitled('openBrokenSession()', title);
    await this.closeNotices(`the notices showing ${JSON.stringify(problem)} left from earlier`, this.notices(problem));
    await this.checkSessionTarget('openBrokenSession()', target);
    await this.press('openBrokenSession()', `the session ${JSON.stringify(title)} in the sidebar`, this.sessionRow(target.id).locator(SESSION_TITLE));
    const shown = this.notices();
    const prompt = firstPromptOf(title);
    let outcome: 'told' | 'opened';
    try {
      outcome = await this.wait(`a notice that the session ${JSON.stringify(title)} cannot be opened because ${JSON.stringify(problem)}`, async () => {
        if ((await this.notices(problem).count()) > 0) return 'told' as const;
        return this.openSessionId() === target.id && (await this.userMessages(1, prompt).count()) > 0 ? ('opened' as const) : undefined;
      });
    } catch (cause) {
      throw new Error(
        `openBrokenSession() opened the session ${JSON.stringify(title)}, which this release cannot read, but no notice told the user why (${JSON.stringify(problem)}); the notices on screen are ${JSON.stringify(await shown.allTextContents())}.\n${await this.describe()}`,
        { cause },
      );
    }
    if (outcome === 'opened') {
      throw new Error(`openBrokenSession() expected the session ${JSON.stringify(title)} to fail to open with ${JSON.stringify(problem)}, but it opened and shows its conversation.\n${await this.describe()}`);
    }
  }

  private async otherSessionTitled(verb: string, title: string): Promise<SessionTarget> {
    if (await this.questionShown()) {
      throw new Error(`${verb} cannot leave the open session while a question waits for an answer; answer or dismiss it first.\n${await this.describe()}`);
    }
    const { rows, current } = await this.titledRows(title);
    const others = rows.filter((row) => row.title === title && row.id !== current);
    if (others.length !== 1) {
      const problem =
        others.length > 1
          ? `found ${others.length} sessions titled ${JSON.stringify(title)} in the sidebar`
          : rows.some((row) => row.title === title)
            ? `found that the session titled ${JSON.stringify(title)} is the session already open; go back to another session`
            : `found no session titled ${JSON.stringify(title)} in the sidebar`;
      throw new Error(`${verb} ${problem}. The sidebar lists ${describeRows(rows, current)}.\n${await this.describe()}`);
    }
    return { title, id: others[0]!.id, current };
  }

  async searchSession(query: string, title: string, open: 'click' | 'keyboard' = 'click', firstPrompt?: string): Promise<void> {
    if (await this.questionShown()) {
      throw new Error(`searchSession() cannot leave the open session while a question waits for an answer; answer or dismiss it first.\n${await this.describe()}`);
    }
    const { rows, current } = await this.titledRows(title);
    const titled = rows.filter((row) => row.title === title);
    const target = titled.filter((row) => row.id !== current);
    const opener = this.sidebar().getByRole('button', { name: SEARCH });
    const takenByTheBrowser = process.platform !== 'darwin' && this.page.url().startsWith('http');
    if (open === 'keyboard' && !takenByTheBrowser) await this.page.keyboard.press('ControlOrMeta+k');
    else await this.press('searchSession()', 'the Search button in the sidebar', opener);
    const dialog = this.page.getByRole('dialog', { name: SEARCH_DIALOG, exact: true });
    const results = dialog.getByRole('option').filter({ has: this.page.locator(SEARCH_RESULT_TITLE) });
    try {
      await this.fill('searchSession()', 'the search box', dialog.getByPlaceholder(SEARCH_INPUT, { exact: true }), query);
      let previous: string | undefined;
      const found = await this.wait(`the search for ${JSON.stringify(query)} to list its sessions`, async () => {
        const titles = (await results.locator(SEARCH_RESULT_TITLE).allTextContents()).map((text) => text.trim());
        const reading = JSON.stringify(titles);
        const settled = reading === previous;
        previous = reading;
        return settled ? titles : undefined;
      });
      const matching = found.filter((shown) => shown === title).length;
      if (matching !== 1 || target.length !== 1) {
        const problem =
          matching === 0
            ? `found no session titled ${JSON.stringify(title)} among the results`
            : matching > 1
              ? `found ${matching} sessions titled ${JSON.stringify(title)} among the results`
              : titled.length > target.length
                ? `found that the session titled ${JSON.stringify(title)} is the session already open`
                : target.length === 0
                  ? `found no session titled ${JSON.stringify(title)} in the sidebar, so it cannot tell which session the result opens`
                  : `found ${target.length} sessions titled ${JSON.stringify(title)} in the sidebar`;
        throw new Error(`searchSession() searched for ${JSON.stringify(query)} and ${problem}. The search lists ${JSON.stringify(found)}.\n${await this.describe()}`);
      }
      await this.checkSessionTarget('searchSession()', { title, id: target[0]!.id, current });
      const result = results.filter({ has: this.page.locator(SEARCH_RESULT_TITLE).getByText(title, { exact: true }) });
      if (open === 'click') await this.press('searchSession()', `the result ${JSON.stringify(title)}`, result);
      else await this.chooseResult(dialog, result, title);
    } finally {
      if (await dialog.isVisible()) {
        await this.page.keyboard.press('Escape');
        await this.wait('the search to close', async () => ((await dialog.isVisible()) ? undefined : true));
      }
    }
    await this.showOpenedSession('searchSession()', title, target[0]!.id, firstPrompt);
  }

  private async showOpenedSession(verb: string, title: string, target: string, prompt = firstPromptOf(title)): Promise<void> {
    let cutOff = false;
    const outcome = await this.wait(`the conversation of the session ${JSON.stringify(title)} to show its first prompt`, async () => {
      if (this.openSessionId() !== target || !((await this.idle()) || (await this.approvalShown()))) return undefined;
      if ((await this.userMessages(1, prompt).count()) > 0) return 'shown' as const;
      const before = cutOff;
      cutOff = await this.startCutOff();
      return before && cutOff ? ('cut off' as const) : undefined;
    });
    if (outcome === 'cut off') {
      await this.scrollToStart(verb);
      const opened = (await this.userMessages(1, prompt).count()) > 0;
      await this.returnToLatest(verb);
      if (!opened) {
        throw new Error(`${verb} opened ${JSON.stringify(title)} and scrolled up to its first message, but the first prompt ${JSON.stringify(prompt)} is not there.\n${await this.describe()}`);
      }
    }
    this.recalled = undefined;
  }

  async setAgentDownloadLimit(limit: string): Promise<void> {
    const verb = 'setAgentDownloadLimit()';
    const settings = await this.openSettings(verb, BROWSER_SETTINGS);
    const control = settings.getByRole('combobox', { name: 'Agent download size limit', exact: true });
    const selected = async () => (await control.innerText({ timeout: TIMEOUTS.wait })).trim() === limit;
    if (await selected()) {
      await this.closeSettings(verb, settings);
      throw new Error(`${verb} the agent download limit is already ${limit}.`);
    }
    await this.press(verb, 'the agent download size limit', control);
    await this.press(verb, `the ${limit} option`, this.page.getByRole('option', { name: limit, exact: true }));
    await this.wait(`the agent download limit to show ${limit}`, async () => (await selected()) || undefined);
    await this.closeSettings(verb, settings);
  }

  async setBrowserControl(enabled: boolean): Promise<void> {
    const wanted = enabled ? 'on' : 'off';
    const settings = await this.openSettings('setBrowserControl()', BROWSER_SETTINGS);
    const control = settings.getByRole('switch', { name: AGENT_BROWSER_CONTROL, exact: true });
    const shown = async (): Promise<boolean | undefined> => {
      const checked = await control.getAttribute('aria-checked', { timeout: TIMEOUTS.wait }).catch(() => null);
      return checked === 'true' ? true : checked === 'false' ? false : undefined;
    };
    const current = await this.wait(`the ${JSON.stringify(AGENT_BROWSER_CONTROL)} switch to show its state`, shown);
    const already = current === enabled;
    if (!already) {
      await this.press('setBrowserControl()', `the ${JSON.stringify(AGENT_BROWSER_CONTROL)} switch`, control);
      await this.wait(`the ${JSON.stringify(AGENT_BROWSER_CONTROL)} switch to turn ${wanted}`, async () => ((await shown()) === enabled ? true : undefined));
    }
    await this.closeSettings('setBrowserControl()', settings);
    if (already) throw new Error(`setBrowserControl() asked to turn agent control of the built-in browser ${wanted}, but it is already ${wanted}.\n${await this.describe()}`);
  }

  async takeOverBrowser(pages: () => readonly Page[]): Promise<void> {
    const toolbar = await this.browserPrompt(pages, 'browser-control', 'toolbar', 'Agent is in control', 'takeOverBrowser(): the agent is not in control; no toolbar is shown');
    await (await reach(toolbar.getByRole('button', { name: 'Take over', exact: true }))).click({ timeout: TIMEOUTS.wait });
    await toolbar.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  async runInTerminal(command: string): Promise<void> {
    const verb = 'runInTerminal()';
    await this.openTerminal(verb);
    let before: string[];
    try {
      before = await until('the shell in the terminal panel to show its prompt', async () => {
        const lines = await this.terminalLines();
        return terminalPrompt(lines) ? lines : undefined;
      }, { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || cause.cause !== undefined) throw cause;
      const lines = await this.terminalLines();
      if (terminalPrompt(lines) || !lines.some(Boolean)) throw cause;
      const message = `${verb} found no shell prompt in the terminal panel, so a program may still be running there. The terminal shows:\n${lines.join('\n')}\n${await this.describe()}`;
      throw Object.assign(new Error(message, { cause }), { lines });
    }
    await this.press(verb, 'the terminal screen', this.terminalPanel().locator(TERMINAL_SCREEN));
    await this.page.keyboard.type(command);
    await this.page.keyboard.press('Enter');
    try {
      await waitForTerminalEcho(command, before, async () =>
        this.page.isClosed() ? 'closed' : this.terminalLines(), TIMEOUTS.server);
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  async expectTerminal(line: string): Promise<void> {
    if (!(await this.terminalPanel().isVisible())) throw new Error(`expectTerminal() needs an open terminal panel, but the conversation shows none; run a command with runInTerminal() first.\n${await this.describe()}`);
    try {
      await until(`the terminal panel to show the line ${JSON.stringify(line)}`, async () => ((await this.terminalLines()).includes(line) ? true : undefined), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || cause.cause !== undefined) throw cause;
      const lines = await this.terminalLines();
      if (lines.includes(line) || !lines.some(Boolean)) throw cause;
      const message = `expectTerminal() found no line ${JSON.stringify(line)} in the terminal panel. It shows:\n${lines.join('\n')}\n${await this.describe()}`;
      throw Object.assign(new Error(message, { cause }), { lines });
    }
  }

  async closeTerminal(answer?: TerminalCloseAnswer): Promise<void> {
    const verb = `closeTerminal(${answer === undefined ? '' : JSON.stringify(answer)})`;
    const panel = this.terminalPanel();
    if (!(await panel.isVisible())) throw new Error(`${verb} needs an open terminal panel, but the conversation shows none.\n${await this.describe()}`);
    const tabs = panel.getByRole('tablist').getByRole('tab');
    const count = await tabs.count();
    const selected = (await attributesOf(tabs, 'aria-selected')).indexOf('true');
    if (selected < 0) throw new Error(`${verb} found no selected tab among the ${count} terminal tab(s).\n${await this.describe()}`);
    await this.press(verb, CLOSE_TERMINAL, panel.getByRole('button', { name: CLOSE_TERMINAL, exact: true }).nth(selected));
    const dialog = this.page.getByRole('alertdialog').or(this.page.getByRole('dialog')).filter({ hasText: CLOSE_RUNNING_TERMINALS });
    const closed = async (): Promise<boolean> => !(await panel.isVisible()) || (await tabs.count()) < count;
    const outcome = await this.wait('the terminal tab to close or the product to ask first', async () => ((await dialog.isVisible()) ? 'asked' : (await closed()) ? 'closed' : undefined));
    if (outcome === 'closed') {
      if (answer === undefined) return;
      throw new Error(`${verb} expected the product to ask before it closes a terminal that runs a program, but it closed the tab without asking.\n${await this.describe()}`);
    }
    const message = await dialog.innerText();
    const processes = [...message.matchAll(/(?:^|, )([\w.-]+) \(PID \d+\)/gm)].map(match => match[1]);
    const uncertain = !processes.length || message.includes('Could not determine process status');
    if (answer === undefined || uncertain) {
      await this.press(verb, TERMINAL_CLOSE_CHOICES.cancel, dialog.getByRole('button', { name: TERMINAL_CLOSE_CHOICES.cancel, exact: true }));
      if (uncertain) {
        throw new Error(`${verb} could not confirm a running program from the close dialog. Cancelled the close request.`);
      }
      throw new Error(`${verb} found a program running in the terminal: ${processes.join(', ')}. The product asks ${JSON.stringify(CLOSE_RUNNING_TERMINALS)}. Pass 'cancel' or 'terminate' to answer it.\n${await this.describe()}`);
    }
    await this.press(verb, TERMINAL_CLOSE_CHOICES[answer], dialog.getByRole('button', { name: TERMINAL_CLOSE_CHOICES[answer], exact: true }));
    await this.wait(`the ${JSON.stringify(CLOSE_RUNNING_TERMINALS)} dialog to close`, async () => ((await dialog.isVisible()) ? undefined : true));
    if (answer === 'terminate') {
      await this.wait('the terminal tab to close', async () => ((await closed()) ? true : undefined));
      return;
    }
    if (await closed()) throw new Error(`${verb} pressed ${JSON.stringify(TERMINAL_CLOSE_CHOICES.cancel)}, but the terminal tab closed anyway.\n${await this.describe()}`);
  }

  async quoteTerminalOutput(line: string, text: string): Promise<void> {
    const verb = 'quoteTerminalOutput()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const row = this.terminalRows().filter({ hasText: new RegExp(`^\\s*${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`) }).last();
    if ((await row.count()) === 0) throw new Error(`${verb} found no line ${JSON.stringify(line)} in the terminal panel. It shows:\n${(await this.terminalLines()).join('\n')}\n${await this.describe()}`);
    const box = await row.boundingBox();
    if (box === null) throw new Error(`${verb} found the line ${JSON.stringify(line)}, but it is not on the screen.\n${await this.describe()}`);
    await this.page.mouse.click(box.x + 4, box.y + box.height / 2, { clickCount: 3 });
    await this.press(verb, ADD_TO_CHAT, this.page.getByRole('menuitem', { name: ADD_TO_CHAT, exact: true }));
    const label = await this.wait(`the message input to hold the quote of ${JSON.stringify(line)}`, async () => {
      const held = await this.composerText();
      return held === line || (held.endsWith('…') && line.startsWith(held.slice(0, -1))) ? held : undefined;
    });
    const before = await this.conversationSize();
    await this.press(verb, 'the message input', this.composer());
    await this.page.keyboard.press('End');
    await this.page.keyboard.type(text);
    await this.enter(`${label} ${text}`, before);
    this.steered = [];
  }

  private async openTerminal(verb: string): Promise<void> {
    if (!this.terminalReadable) {
      const settings = await this.openSettings(verb, ABOUT_SETTINGS);
      const toggle = settings.getByRole('switch', { name: TERMINAL_SCREEN_READER, exact: true });
      if ((await toggle.getAttribute('aria-checked')) !== 'true') {
        await this.press(verb, `the ${JSON.stringify(TERMINAL_SCREEN_READER)} switch`, toggle);
        await this.wait(`${JSON.stringify(TERMINAL_SCREEN_READER)} to turn on`, async () => ((await toggle.getAttribute('aria-checked')) === 'true' ? true : undefined));
      }
      await this.closeSettings(verb, settings);
      this.terminalReadable = true;
    }
    const tabs = this.terminalPanel().getByRole('tablist').getByRole('tab');
    if (!(await this.terminalPanel().isVisible())) {
      await this.press(verb, OPEN_TERMINAL, this.page.getByRole('button', { name: OPEN_TERMINAL, exact: true }));
      await this.wait('the terminal panel to open', async () => ((await this.terminalPanel().isVisible()) ? true : undefined));
    } else if ((await tabs.count()) === 0) {
      await this.press(verb, NEW_TERMINAL, this.terminalPanel().getByRole('button', { name: NEW_TERMINAL, exact: true }));
    }
    await this.wait('a terminal tab to open', async () => ((await tabs.count()) > 0 ? true : undefined));
  }

  private terminalPanel(): Locator {
    return this.page.getByRole('region', { name: TERMINAL_PANEL, exact: true });
  }

  private terminalRows(): Locator {
    return this.terminalPanel().locator(TERMINAL_SCREEN).getByRole('list').getByRole('listitem');
  }

  private async terminalLines(): Promise<string[]> {
    return (await this.terminalRows().allTextContents()).map((row) => row.replace(/\u00a0/g, ' ').trim());
  }

  async answerUpload(pages: () => readonly Page[], choice: 'allow' | 'deny', file: string): Promise<void> {
    if (!isAbsolute(file)) throw new Error(`answerUpload() needs an absolute file path, got ${JSON.stringify(file)}`);
    const dialog = await this.browserPrompt(pages, 'browser-overlay', 'dialog', 'Allow upload?', 'answerUpload(): no upload is waiting');
    const files = await dialog.getByRole('listitem').allTextContents();
    if (files.length !== 1 || files[0] !== file) {
      throw new Error(`answerUpload() expected ${JSON.stringify(file)}, but the dialog names ${JSON.stringify(files)}; nothing was pressed.`);
    }
    await (await reach(dialog.getByRole('button', { name: choice === 'allow' ? 'Allow once' : 'Deny', exact: true }))).click({ timeout: TIMEOUTS.wait });
    await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  async expectPageDialog(pages: () => readonly Page[], message: string, answerer: PageDialogAnswerer): Promise<void> {
    const verb = `expectPageDialog(${JSON.stringify(message)}, ${JSON.stringify(answerer)})`;
    const marked = answerer === 'agent';
    try {
      await until(`the page dialog ${JSON.stringify(message)} ${marked ? 'with' : 'without'} the agent mark`, async () => {
        const dialog = await this.pageDialog(pages, message);
        return dialog !== undefined && (await dialog.getByRole('note', { name: AGENT_MARK }).count()) > 0 === marked ? true : undefined;
      });
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || cause.cause !== undefined) throw cause;
      const dialog = await this.pageDialog(pages, message);
      if (dialog && (await dialog.getByRole('note', { name: AGENT_MARK }).count()) > 0 === marked) throw cause;
      const problem = dialog === undefined ? 'found no page dialog that says it' : marked ? 'found it without the agent mark' : 'found it still marked as answered by the agent';
      throw await this.dialogMismatch(pages, `${verb} ${problem}`, cause);
    }
  }

  async answerPageDialog(pages: () => readonly Page[], message: string, button: string): Promise<void> {
    const verb = `answerPageDialog(${JSON.stringify(message)}, ${JSON.stringify(button)})`;
    let dialog: Locator | undefined;
    try {
      dialog = await until(`the page dialog ${JSON.stringify(message)}`, () => this.pageDialog(pages, message));
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) || cause.cause !== undefined || await this.pageDialog(pages, message)) throw cause;
      throw await this.dialogMismatch(pages, `${verb} found no page dialog that says it`, cause);
    }
    const control = dialog.getByRole('button', { name: button, exact: true });
    if ((await control.count()) !== 1) {
      const offered = await dialog.getByRole('button').allTextContents();
      throw new Error(`${verb} found the dialog, but it offers ${JSON.stringify(offered.map((text) => text.trim()))}; nothing was pressed.\n${await this.describe()}`);
    }
    await this.press(verb, button, control);
    await this.wait(`the page dialog ${JSON.stringify(message)} to close`, async () => ((await this.pageDialog(pages, message)) === undefined ? true : undefined));
  }

  async closeBrowserTab(title: string): Promise<void> {
    const verb = `closeBrowserTab(${JSON.stringify(title)})`;
    const panel = this.page.getByRole('complementary', { name: DETAIL_PANEL });
    const tab = panel.getByRole('tab', { name: title, exact: true });
    const count = await tab.count();
    if (count !== 1) {
      const shown = await panel.getByRole('tab').evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? ''));
      throw new Error(`${verb} found ${count} panel tabs titled ${JSON.stringify(title)}; the panel shows ${JSON.stringify(shown)}.\n${await this.describe()}`);
    }
    await this.press(verb, CLOSE_TAB, this.panelTabClose(tab));
    await this.wait(`the tab ${JSON.stringify(title)} to close`, async () => ((await tab.count()) === 0 ? true : undefined));
  }

  async copyFromLinkedPage(pages: () => readonly Page[], link: string, button: string, copied: string): Promise<void> {
    const verb = `copyFromLinkedPage(${JSON.stringify(link)}, ${JSON.stringify(button)}, ${JSON.stringify(copied)})`;
    await this.assertEmptyInput(verb);
    const anchor = this.replies().getByRole('button', { name: /^Link: / }).or(this.replies().getByRole('link')).filter({ hasText: link });
    if ((await anchor.count()) !== 1) throw new Error(`${verb} needs one link ${JSON.stringify(link)} in the replies.\n${await this.describe()}`);
    await this.press(verb, 'the link in the reply', anchor);
    const control = await this.wait(`a local page with the button ${JSON.stringify(button)} to open from the link`, async () => {
      for (const page of pages()) {
        if (!page.url().startsWith('file:')) continue;
        const found = page.getByRole('button', { name: button, exact: true });
        if ((await found.count()) === 1) return found;
      }
      return undefined;
    });
    const before = 'copied before the page was opened';
    await usingClipboard(async () => {
      await this.focusComposer(verb);
      await this.page.keyboard.type(before);
      await this.page.keyboard.press('ControlOrMeta+a');
      await this.page.keyboard.press('ControlOrMeta+x');
      await this.wait('the message input to be cut empty', async () => (await this.composerText()) === '' || undefined);
      await this.press(verb, button, control);
      let pasted = '';
      try {
        await until(`pasting to give ${JSON.stringify(copied)}`, async () => {
          await this.focusComposer(verb);
          await this.page.keyboard.press('ControlOrMeta+a');
          await this.page.keyboard.press('Backspace');
          await this.wait('the message input to be empty again', async () => (await this.composerText()) === '' || undefined);
          await this.page.keyboard.press('ControlOrMeta+v');
          pasted = await this.composerText();
          return pasted === copied ? true : undefined;
        }, { timeoutMs: TIMEOUTS.wait });
      } catch (cause) {
        throw new Error(`${verb} pressed the button, but pasting gives ${JSON.stringify(pasted)}.\n${await this.describe()}`, { cause });
      }
      await this.page.keyboard.press('ControlOrMeta+a');
      await this.page.keyboard.press('Backspace');
      await this.wait('the message input to be empty again', async () => (await this.composerText()) === '' || undefined);
    });
  }

  async setSitePermission(pages: () => readonly Page[], permission: string, setting: SitePermissionSetting): Promise<void> {
    const verb = `setSitePermission(${JSON.stringify(permission)}, ${JSON.stringify(setting)})`;
    const menu = await this.openSiteMenu(pages, verb);
    const group = menu.getByRole('group', { name: permission, exact: true });
    if ((await group.count()) !== 1) {
      const offered = await menu.getByRole('group').evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? ''));
      await this.closeSiteMenu(menu);
      throw new Error(`${verb} found no ${JSON.stringify(permission)} choice in the site information menu; it offers ${JSON.stringify(offered)}.\n${await this.describe()}`);
    }
    const choice = group.getByRole('tab', { name: setting, exact: true });
    if ((await choice.getAttribute('aria-selected')) === 'true') {
      await this.closeSiteMenu(menu);
      throw new Error(`${verb} found ${JSON.stringify(permission)} already set to ${JSON.stringify(setting)}; nothing was changed.\n${await this.describe()}`);
    }
    await this.press(verb, setting, choice);
    await this.wait(`${JSON.stringify(permission)} to show ${JSON.stringify(setting)} as chosen`, async () => ((await choice.getAttribute('aria-selected')) === 'true' ? true : undefined));
    await this.closeSiteMenu(menu);
  }

  async deleteSiteData(pages: () => readonly Page[]): Promise<void> {
    const verb = 'deleteSiteData()';
    const menu = await this.openSiteMenu(pages, verb);
    await this.press(verb, DELETE_SITE_DATA, menu.getByRole('menuitem', { name: DELETE_SITE_DATA, exact: true }));
    const question = menu.page().getByRole('dialog').filter({ hasText: DELETE_SITE_DATA_QUESTION });
    await this.wait('the product to ask before deleting the site data', async () => ((await question.isVisible()) ? true : undefined));
    await this.press(verb, DELETE_SITE_DATA, question.getByRole('button', { name: DELETE_SITE_DATA, exact: true }));
    await this.wait('the delete question to close', async () => ((await question.isVisible()) ? undefined : true));
    await this.closeSiteMenu(menu);
  }

  private async openSiteMenu(pages: () => readonly Page[], verb: string): Promise<Locator> {
    const button = this.page.getByRole('region', { name: BROWSER_REGION, exact: true }).getByRole('button', { name: SITE_INFORMATION, exact: true });
    if ((await button.count()) !== 1 || !(await button.isEnabled())) {
      throw new Error(`${verb} needs a web page open in the browser panel, but the panel has no enabled ${JSON.stringify(SITE_INFORMATION)} button.\n${await this.describe()}`);
    }
    await this.press(verb, SITE_INFORMATION, button);
    return this.wait('the site information menu to open', async () => {
      for (const page of pages()) {
        if (page.isClosed() || page.url() !== BROWSER_OVERLAY) continue;
        const menu = page.getByRole('menu');
        if ((await menu.count()) === 1 && (await menu.isVisible())) return menu;
      }
      return undefined;
    });
  }

  private async closeSiteMenu(menu: Locator): Promise<void> {
    if (!(await menu.isVisible())) return;
    await menu.page().keyboard.press('Escape');
    await this.wait('the site information menu to close', async () => ((await menu.isVisible()) ? undefined : true));
  }

  private async pageDialog(pages: () => readonly Page[], message: string): Promise<Locator | undefined> {
    for (const page of pages()) {
      if (page.isClosed() || page.url() !== BROWSER_OVERLAY) continue;
      const dialog = page.getByRole('dialog').filter({ hasText: message });
      if ((await dialog.count()) === 1 && (await dialog.isVisible())) return dialog;
    }
    return undefined;
  }

  private async dialogMismatch(pages: () => readonly Page[], problem: string, cause: WaitTimeoutError): Promise<Error> {
    if (this.page.isClosed()) throw cause;
    const dialogs: { text: string; agent: boolean }[] = [];
    for (const page of pages()) {
      if (page.isClosed() || page.url() !== BROWSER_OVERLAY) continue;
      for (const dialog of await page.getByRole('dialog').all()) {
        const text = (await dialog.innerText({ timeout: TIMEOUTS.wait })).replace(/\s+/g, ' ').trim();
        dialogs.push({ text, agent: (await dialog.getByRole('note', { name: AGENT_MARK }).count()) > 0 });
      }
    }
    const shown = dialogs.length === 0 ? '(no dialog)' : dialogs.map(dialog => `- ${dialog.text}`).join('\n');
    const message = `${problem}. The built-in browser shows:\n${shown}\n${await this.describe()}`;
    return Object.assign(new Error(message, { cause }), { dialogs });
  }

  private async browserPrompt(pages: () => readonly Page[], surface: 'browser-control' | 'browser-overlay', role: 'toolbar' | 'dialog', name: string, missing: string): Promise<Locator> {
    let prompt: Locator | undefined;
    await this.settle(`the browser ${role} ${JSON.stringify(name)} to appear or the turn to end`, async () => {
      const page = pages().find((candidate) => !candidate.isClosed() && candidate.url() === `app://renderer/${surface}.html`);
      const candidate = page?.getByRole(role, { name, exact: true });
      if (candidate === undefined || !(await candidate.isVisible())) return false;
      prompt = candidate;
      return true;
    });
    if (prompt === undefined) throw new Error(`${missing}.\n${await this.describe()}`);
    return prompt;
  }

  async addProvider(provider: CustomProvider): Promise<void> {
    const settings = await this.openProviderList('addProvider()');
    const row = this.providerRow(settings, provider.name);
    if ((await row.count()) > 0) {
      await this.closeSettings('addProvider()', settings);
      throw new Error(`addProvider() asked to add ${JSON.stringify(provider.name)}, but the provider list already has it.\n${await this.describe()}`);
    }
    await this.press('addProvider()', `the ${JSON.stringify(ADD_PROVIDER)} button`, settings.getByRole('button', { name: ADD_PROVIDER, exact: true }));
    await this.press('addProvider()', `the ${JSON.stringify(PROVIDER_SOURCE)} source picker`, settings.getByRole('combobox', { name: PROVIDER_SOURCE, exact: true }));
    await this.press('addProvider()', `the ${JSON.stringify(CUSTOM_PROVIDER)} choice`, this.page.getByRole('option', { name: CUSTOM_PROVIDER, exact: true }));
    const form = settings.locator(PROVIDER_FORM).filter({ visible: true });
    await this.fill('addProvider()', 'the provider name', form.getByPlaceholder(PROVIDER_NAME_BOX, { exact: true }), provider.name);
    await this.fill('addProvider()', 'the API key', form.getByPlaceholder(PROVIDER_KEY_BOX, { exact: true }), provider.apiKey);
    await this.fill('addProvider()', 'the base URL', form.getByPlaceholder(PROVIDER_URL_BOX, { exact: true }), provider.baseUrl);
    for (const [index, model] of provider.models.entries()) {
      if (index > 0) await this.press('addProvider()', `the ${JSON.stringify(ADD_MODEL)} button`, form.getByRole('button', { name: ADD_MODEL, exact: true }));
      await this.fill('addProvider()', `the id of model ${index + 1}`, form.getByPlaceholder(MODEL_ID_BOX, { exact: true }).nth(index), model.id);
      await this.fill('addProvider()', `the context size of model ${index + 1}`, form.getByPlaceholder(MODEL_CONTEXT_BOX, { exact: true }).nth(index), String(model.contextSize));
      if (model.displayName !== undefined) {
        await this.fill('addProvider()', `the display name of model ${index + 1}`, form.getByPlaceholder(MODEL_NAME_BOX, { exact: true }).nth(index), model.displayName);
      }
    }
    await this.press('addProvider()', `the ${JSON.stringify(SAVE_PROVIDER)} button`, form.getByRole('button', { name: SAVE_PROVIDER, exact: true }));
    const refusal = form.getByRole('alert');
    const outcome = await this.wait(`the provider list to show ${JSON.stringify(provider.name)} or the form to refuse it`, async () => {
      if ((await row.count()) > 0) return 'listed';
      return (await refusal.first().isVisible()) ? 'refused' : undefined;
    });
    if (outcome === 'refused') {
      const reason = squashed(await refusal.first().textContent());
      await this.closeSettings('addProvider()', settings);
      throw new Error(`addProvider() could not save ${JSON.stringify(provider.name)}: the form says ${JSON.stringify(reason)}.\n${await this.describe()}`);
    }
    const count = provider.models.length;
    const expected = `${provider.name} ${CUSTOM_PROTOCOL} ${count} ${count === 1 ? 'model' : 'models'}`;
    const matching = row.and(settings.getByRole('button', { name: new RegExp(`${containing(expected).source}$`) }));
    const listed = (await matching.count()) > 0 ? undefined : await row.first().ariaSnapshot({ timeout: TIMEOUTS.wait });
    await this.closeSettings('addProvider()', settings);
    if (listed !== undefined) {
      throw new Error(`addProvider() saved ${JSON.stringify(provider.name)}, but its row in the provider list reads ${JSON.stringify(listed)} instead of ending with ${JSON.stringify(expected)}.\n${await this.describe()}`);
    }
  }

  async editProvider(name: string, change: ProviderEdit): Promise<void> {
    const verb = 'editProvider()';
    const { settings, form } = await this.providerForEdit(verb, name);
    const expected = 'displayName' in change ? change.displayName : name;
    if ('displayName' in change) {
      await this.fill(verb, 'the provider name', form.getByPlaceholder(PROVIDER_NAME_BOX, { exact: true }), change.displayName);
    } else {
      const key = form.getByPlaceholder('Set — enter a new key to replace', { exact: true });
      await this.wait('the saved API key to load before replacing it', async () => (await key.inputValue({ timeout: TIMEOUTS.wait })) !== '' || undefined);
      await this.fill(verb, 'the replacement API key', key, change.apiKey);
    }
    await this.press(verb, 'Save', form.getByRole('button', { name: SAVE_PROVIDER, exact: true }));
    await this.wait(`the provider list to return with ${JSON.stringify(expected)}`, async () =>
      (await form.isHidden()) && (await this.providerRow(settings, expected).isVisible()) ? true : undefined,
    );
    await this.closeSettings(verb, settings);
  }

  private async providerForEdit(verb: string, name: string): Promise<{ settings: Locator; row: Locator; form: Locator }> {
    const settings = await this.openProviderList(verb);
    const row = this.providerRow(settings, name);
    if ((await row.count()) === 0) {
      const listed = (await settings.locator(PROVIDER_ROW).locator(PROVIDER_ROW_NAME).allTextContents()).map(squashed);
      await this.closeSettings(verb, settings);
      throw new Error(`${verb} could not find ${JSON.stringify(name)}: the provider list shows only ${JSON.stringify(listed)}.\n${await this.describe()}`);
    }
    await this.press(verb, `the row of ${JSON.stringify(name)}`, row.first());
    const form = settings.locator(PROVIDER_FORM).filter({ visible: true });
    return { settings, row, form };
  }

  async deleteProvider(name: string): Promise<void> {
    const { settings, row, form } = await this.providerForEdit('deleteProvider()', name);
    await this.press('deleteProvider()', `the ${JSON.stringify(DELETE_PROVIDER)} button`, form.getByRole('button', { name: DELETE_PROVIDER, exact: true }));
    const confirm = this.page.getByRole('dialog', { name: DELETE_PROVIDER, exact: true });
    await this.press('deleteProvider()', `the ${JSON.stringify(DELETE_PROVIDER_YES)} confirmation`, confirm.getByRole('button', { name: DELETE_PROVIDER_YES, exact: true }));
    await this.wait(`the provider list to come back without ${JSON.stringify(name)}`, async () =>
      (await settings.getByRole('button', { name: ADD_PROVIDER, exact: true }).isVisible()) && (await row.count()) === 0 ? true : undefined,
    );
    await this.closeSettings('deleteProvider()', settings);
  }

  sendWithoutModel(text: string): Promise<void> {
    return this.cancelGate('sendWithoutModel()', text, PICK_MODEL_DIALOG, 'a model');
  }

  sendWithoutSignIn(text: string): Promise<void> {
    return this.cancelGate('sendWithoutSignIn()', text, SIGN_IN_REQUIRED_DIALOG, 'a sign-in');
  }

  async sendWithoutProject(text: string): Promise<void> {
    const verb = 'sendWithoutProject()';
    const { ask, before } = await this.sendIntoGate(verb, text, WORKSPACE_REQUIRED_DIALOG, 'a project');
    await this.press(verb, `the ${NEW_PROJECT_DIALOG} button of ${JSON.stringify(WORKSPACE_REQUIRED_DIALOG)}`, ask.getByRole('button', { name: NEW_PROJECT_DIALOG, exact: true }));
    await this.createProject(verb, this.workspace);
    try {
      await until(`the product to send ${JSON.stringify(text)} in the new project`, () => this.messageAfter(before, text), { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError)) throw cause;
      throw new Error(
        `${verb} created the project, but the product did not send ${JSON.stringify(text)}; the message input holds ${JSON.stringify(await this.composerText())}.\n${await this.describe()}`,
        { cause },
      );
    }
    await this.wait(`the message input to empty after ${JSON.stringify(text)} went out`, async () => ((await this.composerText()) === '' ? true : undefined));
    this.steered = [];
  }

  async importCliSession(title: string): Promise<void> {
    const verb = 'importCliSession()';
    await this.press(verb, 'List options', this.sidebar().getByRole('button', { name: 'List options', exact: true }));
    await this.press(verb, 'Import Sessions', this.sidebar().getByRole('menuitem', { name: 'Import Sessions', exact: true }));
    const dialog = this.page.getByRole('dialog', { name: 'Import Kimi Code CLI sessions' });
    const item = dialog.getByRole('button', { name: title, exact: true });
    await this.wait('the list of sessions to import', async () =>
      (await item.count()) > 0 || await dialog.getByText('No Kimi Code CLI sessions to import', { exact: true }).isVisible() ? true : undefined);
    if ((await item.count()) !== 1) {
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel', exact: true }));
      throw new Error(`${verb} needs one CLI session titled ${JSON.stringify(title)}.`);
    }
    await this.press(verb, title, item);
    await this.press(verb, 'Import (1)', dialog.getByRole('button', { name: 'Import (1)', exact: true }));
    await this.wait('the selected CLI session to be imported', async () => {
      if (await this.page.getByText('Import failed. Please try again later.', { exact: true }).isVisible()) throw new Error('importCliSession() saw the import fail.');
      return (await dialog.isVisible()) ? undefined : true;
    });
    await this.wait('the imported session to open', async () => (await this.userMessages(1, title).count()) === 1 ? true : undefined);
  }

  async sendWhileInUse(text: string, holder: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`sendWhileInUse() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    if ((await this.composerText()) === text) {
      await this.focusComposer('sendWhileInUse()');
    } else {
      await this.assertEmptyInput('sendWhileInUse()');
      await this.typeMessage('sendWhileInUse()', text);
    }
    const before = await this.conversationSize();
    await this.pressSend();
    const ask = this.page.getByRole('dialog', { name: SESSION_IN_USE_DIALOG, exact: true });
    const outcome = await this.wait(`the product to say the session is in use by another ${holder} instead of sending ${JSON.stringify(text)}`, async () => {
      if (await ask.isVisible()) return 'asked' as const;
      return (await this.messageAfter(before, text)) !== undefined && (await this.replies().count()) > 0 ? ('answered' as const) : undefined;
    });
    if (outcome === 'answered') {
      throw new Error(`sendWhileInUse() sent ${JSON.stringify(text)} and the product answered it: it did not say the session is in use by another ${holder}.\n${await this.describe()}`);
    }
    this.inUse = { text, before };
    const said = (await ask.innerText()).replaceAll(/\s+/g, ' ');
    if (!said.includes(`another ${holder} `)) {
      throw new Error(`sendWhileInUse() saw the ${JSON.stringify(SESSION_IN_USE_DIALOG)} dialog, but it does not say the session is in use by another ${holder}: ${JSON.stringify(said)}.\n${await this.describe()}`);
    }
  }

  async retrySend(): Promise<void> {
    const held = this.inUse;
    if (held === undefined) throw new Error('retrySend() answers the "Session in use" prompt that sendWhileInUse() left open; call sendWhileInUse() first.');
    const ask = this.page.getByRole('dialog', { name: SESSION_IN_USE_DIALOG, exact: true });
    if (!(await ask.isVisible())) throw new Error(`retrySend() found no ${JSON.stringify(SESSION_IN_USE_DIALOG)} dialog to answer.\n${await this.describe()}`);
    this.inUse = undefined;
    const updated = await this.notices(SESSION_UPDATED).count();
    await this.press('retrySend()', 'Retry', ask.getByRole('button', { name: 'Retry', exact: true }));
    const still = this.page.getByRole('dialog', { name: SESSION_STILL_IN_USE_DIALOG, exact: true });
    const outcome = await this.wait(`the product to send ${JSON.stringify(held.text)} after Retry`, async () => {
      if (await still.isVisible()) return 'still' as const;
      if ((await this.notices(SESSION_UPDATED).count()) > updated) return 'updated' as const;
      if (await ask.isVisible()) return undefined;
      return (await this.messageAfter(held.before, held.text)) !== undefined && (await this.turnItems().count()) > 0 ? ('sent' as const) : undefined;
    });
    if (outcome === 'still') throw new Error(`retrySend() chose Retry, but the session was still in use: the product asked whether to take it over.\n${await this.describe()}`);
    if (outcome === 'updated') throw new Error(`retrySend() chose Retry, but the product gave up with ${JSON.stringify(SESSION_UPDATED)} instead of loading the other process's updates and sending.\n${await this.describe()}`);
    this.steered = [];
  }

  async retryStillInUse(): Promise<void> {
    if (this.inUse === undefined) throw new Error('retryStillInUse() answers the "Session in use" prompt that sendWhileInUse() left open; call sendWhileInUse() first.');
    const { text, before } = this.inUse;
    const ask = this.page.getByRole('dialog', { name: SESSION_IN_USE_DIALOG, exact: true });
    if (!(await ask.isVisible())) throw new Error(`retryStillInUse() found no ${JSON.stringify(SESSION_IN_USE_DIALOG)} dialog to answer.\n${await this.describe()}`);
    await this.press('retryStillInUse()', 'Retry', ask.getByRole('button', { name: 'Retry', exact: true }));
    const outcome = await this.wait('the product to say the session is still in use and offer to take it over', async () => {
      if (await this.stillInUse().getByRole('button', { name: TAKE_OVER, exact: true }).isVisible()) return 'still' as const;
      if (await ask.isVisible()) return undefined;
      return (await this.messageAfter(before, text)) !== undefined && (await this.turnItems().count()) > 0 ? ('sent' as const) : undefined;
    });
    if (outcome === 'sent') {
      this.inUse = undefined;
      throw new Error(`retryStillInUse() chose Retry and the product sent ${JSON.stringify(text)}: the session was no longer in use.\n${await this.describe()}`);
    }
  }

  async takeOver(answer?: TakeOverAnswer): Promise<void> {
    const held = this.inUse;
    if (held === undefined || !(await this.stillInUse().isVisible())) {
      throw new Error(`takeOver() answers the ${JSON.stringify(SESSION_STILL_IN_USE_DIALOG)} prompt; call sendWhileInUse() and retryStillInUse() first.\n${await this.describe()}`);
    }
    const failures = this.notices(TAKEOVER_FAILED);
    const failed = await failures.count();
    await this.press('takeOver()', TAKE_OVER, this.stillInUse().getByRole('button', { name: TAKE_OVER, exact: true }));
    this.inUse = undefined;
    const stopping = this.page.getByRole('dialog', { name: STOP_TASKS_DIALOG, exact: true });
    const settled = (label: string, asking: Locator): Promise<'sent' | 'refused' | 'tasks'> =>
      this.wait(label, async () => {
        if (await asking.isVisible()) return undefined;
        if (await stopping.isVisible()) return 'tasks' as const;
        if ((await failures.count()) > failed) return 'refused' as const;
        return (await this.messageAfter(held.before, held.text)) !== undefined && (await this.turnItems().count()) > 0 ? ('sent' as const) : undefined;
      });
    let outcome = await settled(`the other client to answer the request to take the session over`, this.stillInUse());
    const tasks = answer === undefined || 'refusedBecause' in answer ? undefined : 'stopsTasks' in answer ? answer.stopsTasks : answer.keepsTasks;
    if (outcome === 'tasks') {
      const listed = (await stopping.getByRole('listitem').allInnerTexts()).map(squashed);
      if (tasks === undefined || listed.length !== tasks.length || !tasks.every((task) => listed.some((line) => line.startsWith(`Bash · ${task} (running `)))) {
        const page = await this.describe();
        await this.press('takeOver()', CANCEL, stopping.getByRole('button', { name: CANCEL, exact: true }));
        throw new Error(`takeOver() expected the product to list ${JSON.stringify(tasks ?? [])} as background tasks to stop, but it lists ${JSON.stringify(listed)}.\n${page}`);
      }
      if (answer !== undefined && 'keepsTasks' in answer) {
        await this.press('takeOver()', CANCEL, stopping.getByRole('button', { name: CANCEL, exact: true }));
        await stopping.waitFor({ state: 'hidden', timeout: TIMEOUTS.wait });
        await this.expectUnsent('takeOver()', held);
        return;
      }
      await this.press('takeOver()', STOP_TASKS_AND_TAKE_OVER, stopping.getByRole('button', { name: STOP_TASKS_AND_TAKE_OVER, exact: true }));
      outcome = await settled('the other client to stop its background tasks and hand the session over', stopping);
    } else if (tasks !== undefined) {
      throw new Error(`takeOver() expected the product to ask before it stops ${JSON.stringify(tasks)}, but it did not: ${outcome}.\n${await this.describe()}`);
    }
    if (answer !== undefined && 'refusedBecause' in answer) {
      const said = (await failures.allTextContents()).map(squashed);
      if (outcome !== 'refused' || !said.some((notice) => notice.includes(answer.refusedBecause))) {
        throw new Error(`takeOver() expected the other client to refuse because ${JSON.stringify(answer.refusedBecause)}, but the outcome was ${JSON.stringify(outcome)} and the product says ${JSON.stringify(said)}.\n${await this.describe()}`);
      }
      await this.expectUnsent('takeOver()', held);
      await this.closeNotices('the notice about the refused takeover', failures);
      return;
    }
    if (outcome !== 'sent') throw new Error(`takeOver() did not get the session, so ${JSON.stringify(held.text)} was not sent.\n${await this.describe()}`);
    this.steered = [];
  }

  private stillInUse(): Locator {
    return this.page.getByRole('dialog', { name: SESSION_STILL_IN_USE_DIALOG, exact: true });
  }

  private async expectUnsent(verb: string, held: { readonly text: string; readonly before: number }): Promise<void> {
    await this.wait(`${verb} to leave ${JSON.stringify(held.text)} in the message input and out of the conversation`, async () =>
      (await this.composerText()) === held.text && (await this.messageAfter(held.before, held.text)) === undefined ? true : undefined,
    );
  }

  private readOnlyBanner(): Locator {
    return this.page.getByRole('status').and(this.page.locator(SHOWN)).filter({ has: this.page.getByRole('button', { name: TAKE_OVER_HERE, exact: true }) });
  }

  private readOnlyBadge(): Locator {
    return this.page.getByText(READ_ONLY, { exact: true }).and(this.page.locator(SHOWN));
  }

  async expectTakenOver(owner: string, draft: string): Promise<void> {
    const verb = 'expectTakenOver()';
    let said = '';
    await this.wait(`the window to say ${owner} took the session over and that it is read-only`, async () => {
      if ((await this.readOnlyBadge().count()) !== 1 || (await this.readOnlyBanner().count()) !== 1) return undefined;
      said = squashed(await this.readOnlyBanner().innerText({ timeout: TIMEOUTS.wait }));
      return true;
    });
    if (!said.startsWith(`Taken over by ${owner} (PID `)) throw new Error(`${verb} expected the window to name ${owner}, but it says ${JSON.stringify(said)}.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const before = await this.conversationSize();
    await this.typeMessage(verb, draft);
    await this.page.keyboard.press('Enter');
    const settled = await this.settle(`the read-only window to send ${JSON.stringify(draft)} or ask about it`, async () =>
      (await this.composerText()) !== draft || (await this.messageAfter(before, draft)) !== undefined || (await this.page.getByRole('dialog').and(this.page.locator(SHOWN)).count()) > 0,
      [this.composer()],
    );
    if (settled === 'found') throw new Error(`${verb} pressed Enter in a read-only window, but ${JSON.stringify(draft)} did not simply stay in the message input.\n${await this.describe()}`);
  }

  async takeOverHere(): Promise<void> {
    const verb = 'takeOverHere()';
    const banner = this.readOnlyBanner();
    if ((await banner.count()) !== 1) throw new Error(`${verb} needs a window that another client made read-only.\n${await this.describe()}`);
    const draft = await this.composerText();
    const failures = this.notices(TAKEOVER_FAILED);
    const failed = await failures.count();
    await this.press(verb, TAKE_OVER_HERE, banner.getByRole('button', { name: TAKE_OVER_HERE, exact: true }));
    const outcome = await this.wait('the window to take the session back', async () => {
      if ((await failures.count()) > failed) return 'refused' as const;
      return (await banner.count()) === 0 && (await this.readOnlyBadge().count()) === 0 ? ('writable' as const) : undefined;
    });
    if (outcome === 'refused') throw new Error(`${verb} pressed ${JSON.stringify(TAKE_OVER_HERE)}, but the other client did not hand the session over.\n${await this.describe()}`);
    const kept = await this.composerText();
    if (kept !== draft) throw new Error(`${verb} took the session back, but the message input holds ${JSON.stringify(kept)} instead of the draft ${JSON.stringify(draft)}.\n${await this.describe()}`);
  }

  private async cancelGate(verb: string, text: string, dialog: string, wanted: string): Promise<void> {
    const { ask, before } = await this.sendIntoGate(verb, text, dialog, wanted);
    await this.press(verb, `the ${CANCEL} button of ${JSON.stringify(dialog)}`, ask.getByRole('button', { name: CANCEL, exact: true }));
    await this.wait(`the dialog to close and the message input to hold ${JSON.stringify(text)} again`, async () =>
      !(await ask.isVisible()) && (await this.composerText()) === text ? true : undefined,
    );
    const after = await this.conversationSize();
    if (after !== before) {
      throw new Error(`${verb} saw the conversation grow from ${before} to ${after} entries although the product asked for ${wanted}.\n${await this.describe()}`);
    }
  }

  private async sendIntoGate(verb: string, text: string, dialog: string, wanted: string): Promise<{ readonly ask: Locator; readonly before: number }> {
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput(verb);
    const before = await this.conversationSize();
    await this.typeMessage(verb, text);
    await this.pressSend();
    const ask = this.page.getByRole('dialog', { name: dialog, exact: true });
    const outcome = await this.wait(`the product to ask for ${wanted} instead of sending ${JSON.stringify(text)}`, async () => {
      if (await ask.isVisible()) return 'asked';
      return (await this.messageAfter(before, text)) === undefined ? undefined : 'sent';
    });
    if (outcome === 'sent') {
      throw new Error(`${verb} expected the product to ask for ${wanted}, but it sent ${JSON.stringify(text)} to the conversation.\n${await this.describe()}`);
    }
    const held = await this.composerText();
    if (held !== text) {
      throw new Error(`${verb} saw the message input lose ${JSON.stringify(text)} while the product asked for ${wanted}: it holds ${JSON.stringify(held)}.\n${await this.describe()}`);
    }
    return { ask, before };
  }

  async sendFeedback(text: string, options: FeedbackOptions): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`sendFeedback() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('sendFeedback()');
    const earlier = await this.feedbackReceipts();
    if (options.closeEarlierReceipts === true) await this.closeNotices('the receipts of earlier feedback', this.notices(FEEDBACK_SUBMITTED));
    await this.pickCommand('sendFeedback()', FEEDBACK_COMMAND, FEEDBACK_LABEL);
    const dialog = this.page.getByRole('dialog', { name: FEEDBACK_DIALOG, exact: true });
    const signIn = this.page.getByRole('dialog', { name: SIGN_IN_DIALOG, exact: true });
    const opened = await this.wait(`the ${JSON.stringify(FEEDBACK_DIALOG)} dialog to open`, async () => {
      if (await signIn.isVisible()) return 'sign-in' as const;
      return (await dialog.isVisible()) ? ('feedback' as const) : undefined;
    });
    if (opened === 'sign-in') throw new Error(`sendFeedback() opened ${FEEDBACK_COMMAND}, but the product asked the user to sign in first; call signIn() before.\n${await this.describe()}`);
    const description = dialog.getByRole('textbox', { name: FEEDBACK_DESCRIPTION, exact: true });
    try {
      await description.fill(text, { timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`sendFeedback() could not type into the ${JSON.stringify(FEEDBACK_DESCRIPTION)} box: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    const conversation = dialog.getByRole('checkbox', { name: FEEDBACK_CONVERSATION, exact: true });
    const offered = (await conversation.count()) > 0;
    if (offered && (await conversation.isChecked())) {
      throw new Error(`sendFeedback() found ${JSON.stringify(FEEDBACK_CONVERSATION)} ticked before the user chose it; the conversation must only go out when the user opts in.\n${await this.describe()}`);
    }
    if (options.conversation === true) {
      if (!offered) throw new Error(`sendFeedback() was asked to submit the conversation, but the dialog offers no ${JSON.stringify(FEEDBACK_CONVERSATION)} option.\n${await this.describe()}`);
      await this.press('sendFeedback()', `the ${JSON.stringify(FEEDBACK_CONVERSATION)} option`, dialog.getByText(FEEDBACK_CONVERSATION, { exact: true }));
      await this.wait(`${JSON.stringify(FEEDBACK_CONVERSATION)} to be ticked`, async () => ((await conversation.isChecked()) ? true : undefined));
    }
    for (const path of options.media ?? []) await this.addFeedbackMedia(dialog, path);
    const diagnostics = dialog.getByRole('checkbox', { name: FEEDBACK_DIAGNOSTICS, exact: true });
    const logsOffered = (await diagnostics.count()) > 0;
    if (logsOffered && (await diagnostics.isChecked())) {
      throw new Error(`sendFeedback() found ${JSON.stringify(FEEDBACK_DIAGNOSTICS)} ticked before the user chose it; diagnostic logs must only go out when the user opts in.\n${await this.describe()}`);
    }
    if (options.diagnostics === true) {
      if (!logsOffered) throw new Error(`sendFeedback() was asked to submit diagnostic logs, but the dialog offers no ${JSON.stringify(FEEDBACK_DIAGNOSTICS)} option.\n${await this.describe()}`);
      await this.press('sendFeedback()', `the ${JSON.stringify(FEEDBACK_DIAGNOSTICS)} option`, dialog.getByText(FEEDBACK_DIAGNOSTICS, { exact: true }));
      await this.wait(`${JSON.stringify(FEEDBACK_DIAGNOSTICS)} to be ticked`, async () => ((await diagnostics.isChecked()) ? true : undefined));
    }
    await this.press('sendFeedback()', `the ${JSON.stringify(SUBMIT_FEEDBACK)} button`, dialog.getByRole('button', { name: SUBMIT_FEEDBACK, exact: true }));
    const failure = dialog.getByRole('alert');
    const outcome = await this.wait('the feedback dialog to close and a receipt with the feedback ID to show', async () => {
      if ((await failure.count()) > 0) return 'failed' as const;
      return !(await dialog.isVisible()) && (await this.feedbackReceipts()).some((receipt) => !earlier.includes(receipt)) ? ('submitted' as const) : undefined;
    });
    if (outcome === 'failed') {
      throw new Error(`sendFeedback() submitted the feedback, but the dialog says it failed: ${JSON.stringify((await failure.allTextContents()).join(' '))}\n${await this.describe()}`);
    }
  }

  private async addFeedbackMedia(dialog: Locator, path: string): Promise<void> {
    const file = join(this.workspace, path);
    if (!existsSync(file)) throw new Error(`sendFeedback() found no file ${JSON.stringify(path)} in the workspace to pick.\n${await this.describe()}`);
    const name = basename(path);
    const chooser = this.page.waitForEvent('filechooser', { timeout: TIMEOUTS.wait });
    await this.press('sendFeedback()', `the ${JSON.stringify(ADD_FEEDBACK_MEDIA)} button`, dialog.getByRole('button', { name: ADD_FEEDBACK_MEDIA, exact: true }));
    await (await chooser).setFiles(file);
    const remove = dialog.getByRole('button', { name: `Remove ${name}`, exact: true });
    const errors = dialog.getByRole('alert');
    const outcome = await this.wait(`the feedback dialog to show ${JSON.stringify(name)}`, async () => {
      if ((await errors.count()) > 0) return 'rejected' as const;
      return (await remove.count()) === 1 ? ('added' as const) : undefined;
    });
    if (outcome === 'rejected') {
      throw new Error(`sendFeedback() picked ${JSON.stringify(path)}, but the dialog says: ${JSON.stringify((await errors.allTextContents()).join(' '))}\n${await this.describe()}`);
    }
  }

  async rateReply(reply: string, rating: ReplyRating, feedback?: ReplyFeedback): Promise<void> {
    const verb = `rateReply(${JSON.stringify(reply)}, ${JSON.stringify(rating)})`;
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product: a reply gets its rating buttons only after its turn ends.\n${await this.describe()}`);
    const rows = this.conversation()
      .locator(`:scope > ${ROW}`)
      .filter({ hasText: containing(reply) })
      .filter({ has: this.page.getByRole('button', { name: RATING_BUTTON }) });
    const found = await this.wait(`the reply ${JSON.stringify(reply)} to show its rating buttons`, async () => {
      const count = await rows.count();
      if (count > 0) return count;
      const view = await this.readView();
      if (!allRatingRowsVisible(view)) return undefined;
      if (!(await this.conversation().getByRole('button', { name: RATING_BUTTON }).first().isVisible())) return undefined;
      const mentions = this.conversation().locator(`:scope > ${ROW}`).filter({ hasText: containing(reply) });
      return (await mentions.count()) === 0 ? 0 : undefined;
    });
    if (found === 0) throw new Error(`${verb} found no such reply in the conversation.\n${await this.describe()}`);
    if (found > 1) throw new Error(`${verb} found ${found} replies that say ${JSON.stringify(reply)}; rate a reply whose text is unique.\n${await this.describe()}`);
    const row = rows.first();
    const button = (name: string): Locator => row.getByRole('button', { name, exact: true });
    const settledButton = async (name: string): Promise<boolean> => (await button(name).count()) === 1 && (await button(name).isEnabled());
    const failures = this.notices(RATING_FAILED);
    const failed = async (): Promise<string | undefined> => ((await failures.count()) > 0 ? squashed((await failures.allTextContents()).join(' ')) : undefined);
    if (rating === 'none') {
      const undo = (await button(UNDO_RATE_UP).count()) > 0 ? UNDO_RATE_UP : (await button(UNDO_RATE_DOWN).count()) > 0 ? UNDO_RATE_DOWN : undefined;
      if (undo === undefined) throw new Error(`${verb} found no rating on this reply to remove.\n${await this.describe()}`);
      await this.press(verb, `the ${JSON.stringify(undo)} button`, button(undo));
      const outcome = await this.wait('both rating buttons to come back', async () => (await failed()) ?? ((await settledButton(RATE_UP)) && (await settledButton(RATE_DOWN)) ? true : undefined));
      if (outcome !== true) throw new Error(`${verb} pressed ${JSON.stringify(undo)}, but the product says: ${JSON.stringify(outcome)}\n${await this.describe()}`);
      return;
    }
    if ((await button(RATE_UP).count()) === 0 || (await button(RATE_DOWN).count()) === 0) {
      throw new Error(`${verb} found the reply already rated; remove the rating with rateReply(reply, 'none') first.\n${await this.describe()}`);
    }
    const signIn = this.page.getByRole('dialog', { name: SIGN_IN_DIALOG, exact: true });
    const dialog = this.page.getByRole('dialog', { name: REPLY_FEEDBACK_DIALOG, exact: true });
    const pressedAs = rating === 'up' ? UNDO_RATE_UP : UNDO_RATE_DOWN;
    const rated = async (): Promise<boolean> => (await settledButton(pressedAs)) && (await button(pressedAs).getAttribute('aria-pressed')) === 'true';
    await this.press(verb, `the ${JSON.stringify(rating === 'up' ? RATE_UP : RATE_DOWN)} button`, button(rating === 'up' ? RATE_UP : RATE_DOWN));
    const opened = await this.wait(rating === 'up' ? 'the reply to show it is liked' : `the ${JSON.stringify(REPLY_FEEDBACK_DIALOG)} dialog to open`, async () => {
      if (await signIn.isVisible()) return 'sign-in' as const;
      const failure = await failed();
      if (failure !== undefined) return failure;
      if (rating === 'down') return (await dialog.isVisible()) ? ('rated' as const) : undefined;
      return (await rated()) ? ('rated' as const) : undefined;
    });
    if (opened === 'sign-in') throw new Error(`${verb} pressed the rating button, but the product asked the user to sign in first; call signIn() before.\n${await this.describe()}`);
    if (opened !== 'rated') throw new Error(`${verb} pressed the rating button, but the product says: ${JSON.stringify(opened)}\n${await this.describe()}`);
    if (rating === 'down') await this.answerReplyFeedback(verb, dialog, feedback);
    const outcome = await this.wait('the reply to show it is disliked', async () => (await failed()) ?? ((await rated()) ? true : undefined));
    if (outcome !== true) throw new Error(`${verb} rated the reply, but the product says: ${JSON.stringify(outcome)}\n${await this.describe()}`);
  }

  private async answerReplyFeedback(verb: string, dialog: Locator, feedback: ReplyFeedback | undefined): Promise<void> {
    if (feedback === undefined) {
      await this.page.keyboard.press('Escape');
      await this.wait(`the ${JSON.stringify(REPLY_FEEDBACK_DIALOG)} dialog to close`, async () => ((await dialog.isVisible()) ? undefined : true));
      return;
    }
    for (const reason of feedback.reasons) {
      const pill = dialog.getByRole('button', { name: REPLY_FEEDBACK_REASONS[reason], exact: true });
      await this.press(verb, `the reason ${JSON.stringify(REPLY_FEEDBACK_REASONS[reason])}`, pill);
      await this.wait(`the reason ${JSON.stringify(REPLY_FEEDBACK_REASONS[reason])} to be picked`, async () => ((await pill.getAttribute('aria-pressed')) === 'true' ? true : undefined));
    }
    if (feedback.text !== undefined) await this.fill(verb, `the ${JSON.stringify(REPLY_FEEDBACK_DETAILS)} box`, dialog.getByRole('textbox', { name: REPLY_FEEDBACK_DETAILS, exact: true }), feedback.text);
    const conversation = dialog.getByRole('checkbox', { name: REPLY_FEEDBACK_CONVERSATION, exact: true });
    if (await conversation.isChecked({ timeout: TIMEOUTS.wait })) {
      throw new Error(`${verb} found ${JSON.stringify(REPLY_FEEDBACK_CONVERSATION)} ticked before the user chose it; the conversation must only go out when the user opts in.\n${await this.describe()}`);
    }
    if (feedback.conversation === true) {
      await this.press(verb, `the ${JSON.stringify(REPLY_FEEDBACK_CONVERSATION)} option`, dialog.getByText(REPLY_FEEDBACK_CONVERSATION, { exact: true }));
      await this.wait(`${JSON.stringify(REPLY_FEEDBACK_CONVERSATION)} to be ticked`, async () => ((await conversation.isChecked()) ? true : undefined));
    }
    const earlier = await this.feedbackReceipts();
    if (feedback?.closeEarlierReceipts === true) await this.closeNotices('the receipts of earlier feedback', this.notices(FEEDBACK_SUBMITTED));
    const failures = this.notices(REPLY_FEEDBACK_FAILED);
    await this.press(verb, `the ${JSON.stringify(SUBMIT_FEEDBACK)} button`, dialog.getByRole('button', { name: SUBMIT_FEEDBACK, exact: true }));
    const outcome = await this.wait('the feedback dialog to close and a receipt with the feedback ID to show', async () => {
      if ((await failures.count()) > 0) return 'failed' as const;
      return !(await dialog.isVisible()) && (await this.feedbackReceipts()).some((receipt) => !earlier.includes(receipt)) ? ('submitted' as const) : undefined;
    });
    if (outcome === 'failed') throw new Error(`${verb} submitted the details, but the product says ${JSON.stringify(REPLY_FEEDBACK_FAILED)}.\n${await this.describe()}`);
  }

  async sendWithoutServer(text: string): Promise<void> {
    if (!(await this.idle())) {
      throw new Error(`sendWithoutServer() needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.assertEmptyInput('sendWithoutServer()');
    const before = await this.conversationSize();
    const failures = this.notices(CANNOT_CONNECT).filter({ hasText: NO_SERVICE });
    await this.closeNotices(`the ${JSON.stringify(CANNOT_CONNECT)} notices left from earlier`, failures);
    await this.typeMessage('sendWithoutServer()', text);
    await this.pressSend();
    const outcome = await this.wait(`a ${JSON.stringify(CANNOT_CONNECT)} notice instead of ${JSON.stringify(text)} going out`, async () => {
      if ((await failures.count()) > 0) return 'refused';
      if ((await this.messageAfter(before, text)) === undefined) return undefined;
      return (await this.conversationSize()) > before + 1 ? 'sent' : undefined;
    });
    if (outcome === 'sent') {
      throw new Error(`sendWithoutServer() expected the product to say it cannot connect, but it sent ${JSON.stringify(text)} and the turn went on.\n${await this.describe()}`);
    }
    await this.wait(`${JSON.stringify(text)} to leave the conversation and come back to the message input`, async () =>
      (await this.conversationSize()) === before && (await this.composerText()) === text && (await this.idle()) ? true : undefined,
    );
    await this.wait('the restored draft and connection error to be visible without overlapping', async () => {
      if ((await failures.count()) === 0) return undefined;
      const [draft, error] = await Promise.all([this.composer().boundingBox(), failures.lastBox()]);
      if (!draft || !error) return undefined;
      return error.y + error.height <= draft.y || draft.y + draft.height <= error.y ||
        error.x + error.width <= draft.x || draft.x + draft.width <= error.x || undefined;
    });
  }

  private async openSettings(verb: string, tab: string): Promise<Locator> {
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    await this.press(verb, `the ${SETTINGS} button`, this.page.getByRole('button', { name: SETTINGS, exact: true }).first());
    const settings = this.page.getByRole('dialog', { name: SETTINGS, exact: true });
    await this.press(verb, `the ${tab} tab`, settings.getByRole('tab', { name: tab, exact: true }));
    return settings;
  }

  private async closeSettings(verb: string, settings: Locator): Promise<void> {
    await this.press(verb, `the ${JSON.stringify(CLOSE_SETTINGS)} button`, settings.getByRole('button', { name: CLOSE_SETTINGS, exact: true }));
    await this.wait('the settings to close and the message input to come back', async () => (!(await settings.isVisible()) && (await this.composer().isVisible()) ? true : undefined));
  }

  private async openProviderList(verb: string): Promise<Locator> {
    const settings = await this.openSettings(verb, PROVIDERS_SETTINGS);
    const custom = settings.getByRole('heading', { name: CUSTOM_PROVIDERS, exact: true });
    await this.wait(`the ${JSON.stringify(CUSTOM_PROVIDERS)} list to load`, async () => (await custom.isVisible()) || undefined);
    return settings;
  }

  private providerRow(settings: Locator, name: string): Locator {
    return settings.locator(PROVIDER_ROW).filter({ has: this.page.locator(PROVIDER_ROW_NAME).getByText(name, { exact: true }) });
  }

  private async fill(verb: string, name: string, box: Locator, value: string): Promise<void> {
    try {
      await box.fill(value, { timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} could not fill ${name}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  async resize(viewport: { readonly width: number; readonly height: number }): Promise<void> {
    const area = await this.inputArea();
    const before = await area.boundingBox({ timeout: TIMEOUTS.wait }).catch(() => null);
    if (before === null) throw new Error(`resize() needs the message input, an approval or a question on screen to tell when the page has laid itself out again.\n${await this.describe()}`);
    const widened = this.page.viewportSize()?.width !== viewport.width;
    await this.page.setViewportSize(viewport);
    let previous: string | undefined;
    await this.wait(`the message input, approval or question to settle inside a window of ${viewport.width}×${viewport.height} pixels`, async () => {
      if (!(await area.isVisible())) {
        previous = undefined;
        return undefined;
      }
      const box = await area.boundingBox({ timeout: TIMEOUTS.wait }).catch(() => null);
      if (box === null || box.width <= 0 || box.height <= 0 || (widened ? box.width === before.width : box.y === before.y) || box.x < 0 || box.x + box.width > viewport.width) {
        previous = undefined;
        return undefined;
      }
      const reading = JSON.stringify(box);
      const settled = reading === previous;
      previous = reading;
      return settled ? true : undefined;
    });
  }

  private async pickCommand(verb: string, typed: string, label: string): Promise<void> {
    await this.press(verb, 'the message input', this.composer());
    await this.page.keyboard.type(typed);
    const option = this.page
      .getByRole('option')
      .and(this.page.locator(SHOWN))
      .filter({ has: this.page.getByText(label, { exact: true }) });
    await this.wait(`the slash menu to offer ${typed}`, async () => ((await option.count()) > 0 ? true : undefined));
    await this.press(verb, `${typed} in the slash menu`, option.first());
  }

  private notices(text?: string | RegExp): Notices {
    const shown = new Notices(this.page, this.noticeWindows, (page) => page.getByRole('status').and(page.locator(SHOWN)));
    return text === undefined ? shown : shown.filter({ hasText: text });
  }

  private async feedbackReceipts(): Promise<string[]> {
    return (await this.notices().allTextContents()).flatMap((text) => text.match(FEEDBACK_RECEIPT) ?? []);
  }

  private async closeNotices(label: string, ...notices: readonly Notices[]): Promise<void> {
    await this.wait(`${label} to close`, async () => {
      const [notice] = (await Promise.all(notices.map((each) => each.first()))).filter((each) => each !== undefined);
      if (notice === undefined) return true;
      const [close] = await notice.getByRole('button', { name: CLOSE_NOTICE, exact: true }).elementHandles();
      if (close === undefined) return undefined;
      await (await reach(close)).click({ timeout: TIMEOUTS.wait });
      await close.waitForElementState('hidden', { timeout: TIMEOUTS.server });
      return undefined;
    });
  }

  async expectPluginPages(titles: readonly string[]): Promise<void> {
    const verb = 'expectPluginPages()';
    let shown: string[] = [];
    try {
      await until(`the sidebar to list the plugin pages ${JSON.stringify(titles)}`, async () => {
        shown = await this.pluginPagesListed();
        return JSON.stringify(shown) === JSON.stringify(titles) ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} expected the sidebar to list the plugin pages ${JSON.stringify(titles)}, but it lists ${JSON.stringify(shown)}.\n${await this.describe()}`, { cause });
    }
  }

  private async pluginPagesListed(): Promise<string[]> {
    return (await this.page.locator(PLUGIN_PAGE_ENTRY).filter({ visible: true }).allInnerTexts()).map(squashed);
  }

  async openPluginPage(title: string): Promise<void> {
    const verb = 'openPluginPage()';
    const entry = this.page.locator(PLUGIN_PAGE_ENTRY).filter({ has: this.page.getByText(title, { exact: true }) });
    try {
      await until(`the sidebar to offer ${JSON.stringify(title)}`, async () => ((await entry.count()) === 1 ? true : undefined), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} found no plugin page ${JSON.stringify(title)} in the sidebar; it lists ${JSON.stringify(await this.pluginPagesListed())}.\n${await this.describe()}`, { cause });
    }
    await this.press(verb, title, entry);
    const page = this.page.locator(PLUGIN_PAGE);
    await this.wait(`the page ${JSON.stringify(title)} to open`, async () => ((await page.getByRole('heading', { name: title, exact: true }).isVisible()) ? true : undefined));
    await this.wait(`the plugin to draw its page ${JSON.stringify(title)}`, async () => ((await this.pluginPageText(verb)) === '' ? undefined : true));
  }

  private async leavePluginPage(verb: string): Promise<void> {
    const page = this.page.locator(PLUGIN_PAGE);
    if (!(await page.isVisible())) return;
    await this.press(verb, 'Close on the plugin page', page.getByRole('button', { name: 'Close', exact: true }));
    await this.wait('the plugin page to close', async () => ((await page.isVisible()) || !(await this.composer().isVisible()) ? undefined : true));
  }

  private async pluginPageFrame(verb: string): Promise<FrameLocator> {
    if (!(await this.page.locator(PLUGIN_PAGE).isVisible())) throw new Error(`${verb} found no open plugin page.\n${await this.describe()}`);
    return this.page.locator(PLUGIN_FRAME).filter({ visible: true }).contentFrame();
  }

  private async pluginPageText(verb: string): Promise<string> {
    const frame = await this.pluginPageFrame(verb);
    if ((await this.page.locator(PLUGIN_FRAME).filter({ visible: true }).count()) !== 1) return '';
    return squashed(await frame.locator('body').innerText({ timeout: TIMEOUTS.wait }));
  }

  async pressInPluginPage(button: string): Promise<void> {
    const verb = 'pressInPluginPage()';
    const frame = await this.pluginPageFrame(verb);
    try {
      await frame.getByRole('button', { name: button, exact: true }).click({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} could not press ${JSON.stringify(button)} in the plugin page, which reads ${JSON.stringify(await this.pluginPageText(verb))}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  async expectInPluginPage(text: string): Promise<void> {
    const verb = 'expectInPluginPage()';
    let shown = '';
    try {
      await until(`the plugin page to show ${JSON.stringify(text)}`, async () => {
        shown = await this.pluginPageText(verb);
        return shown.includes(text) ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} expected the plugin page to show ${JSON.stringify(text)}, but it reads ${JSON.stringify(shown)}.\n${await this.describe()}`, { cause });
    }
  }

  async expectUiExtensions(state: UiExtensionsState): Promise<void> {
    const verb = 'expectUiExtensions()';
    const settings = await this.openSettings(verb, LAB_SETTINGS);
    await this.wait(`the ${LAB_SETTINGS} settings to show their switches`, async () => ((await settings.getByRole('switch').filter({ visible: true }).count()) > 0 ? true : undefined));
    const offeredInLab = await settings.getByText(UI_EXTENSIONS, { exact: true }).count();
    await this.closeSettings(verb, settings);
    if (offeredInLab > 0) throw new Error(`${verb} found ${JSON.stringify(UI_EXTENSIONS)} in the ${LAB_SETTINGS} settings, where no release offers it.\n${await this.describe()}`);

    const area = this.composerArea();
    const add = area.getByRole('button', { name: ADD_MENU, exact: true });
    await this.press(verb, ADD_MENU, add);
    await this.wait(`the ${ADD_MENU} menu to open`, async () => ((await area.getByRole('menuitem', { name: PLAN_ITEM }).isVisible()) ? true : undefined));
    const offered = await area.getByRole('menuitem', { name: PLUGIN_DEV_ITEM }).isVisible();
    await this.page.keyboard.press('Escape');
    await this.wait(`the ${ADD_MENU} menu to close`, async () => ((await area.getByRole('menuitem', { name: PLAN_ITEM }).isVisible()) ? undefined : true));
    if (offered !== (state === 'on')) {
      throw new Error(`${verb} expected UI extensions to be ${state}, but the ${ADD_MENU} menu ${offered ? 'offers' : 'does not offer'} Plugin Dev, which comes with them.\n${await this.describe()}`);
    }
    if (this.page.url().startsWith(DESKTOP_PAGE)) await this.expectUiExtensionsSwitch(verb, state);
  }

  private async expectUiExtensionsSwitch(verb: string, state: UiExtensionsState): Promise<void> {
    const pill = this.page.locator(DEBUG_PILL);
    const menu = this.page.locator(DEBUG_MENU);
    await this.press(verb, 'the debug pill', pill);
    await this.wait('the debug menu to open', async () => ((await menu.getByRole('menuitem').count()) > 0 ? true : undefined));
    const entry = menu.getByRole('menuitemcheckbox', { name: UI_EXTENSIONS });
    const shown = (await entry.count()) === 0 ? 'absent' : (await entry.getAttribute('aria-checked', { timeout: TIMEOUTS.wait })) === 'true' ? 'on' : 'off';
    await this.press(verb, 'the debug pill', pill);
    await this.wait('the debug menu to close', async () => ((await menu.count()) === 0 ? true : undefined));
    const wanted = state === 'on' ? 'on' : 'absent';
    if (shown !== wanted) throw new Error(`${verb} expected the ${JSON.stringify(UI_EXTENSIONS)} switch in the debug menu to be ${wanted}, but it is ${shown}.\n${await this.describe()}`);
  }

  private async planShown(): Promise<boolean> {
    return (await this.composer().getAttribute('aria-placeholder', { timeout: TIMEOUTS.wait })) === PLAN_PLACEHOLDER;
  }

  private composerArea(): Locator {
    const add = this.page.getByRole('button', { name: ADD_MENU, exact: true });
    return this.composer().locator('xpath=ancestor::*').filter({ has: add }).last();
  }

  private async armPlanMode(): Promise<void> {
    const composerArea = this.composerArea();
    await this.press('setPlanMode()', ADD_MENU, composerArea.getByRole('button', { name: ADD_MENU, exact: true }));
    await this.press('setPlanMode()', PLAN_PILL, composerArea.getByRole('menuitem', { name: PLAN_ITEM }));
  }

  private async leavePlanMode(): Promise<void> {
    const armed = this.composer().locator('xpath=..').getByRole('button', { name: EXIT_MODE, exact: true });
    const pill = this.page.getByRole('button', { name: PLAN_PILL, exact: true });
    const shown = await this.wait(`the ${PLAN_PILL} mode controls to become visible`, async () => {
      if (await armed.isVisible()) return 'armed' as const;
      if (await pill.isVisible()) return 'panel' as const;
      return undefined;
    });
    if (shown === 'armed') {
      await this.press('setPlanMode()', EXIT_MODE, armed);
      return;
    }
    await this.press('setPlanMode()', `the ${PLAN_PILL} pill`, pill);
    const exit = this.page.getByRole('button', { name: EXIT_MODE, exact: true });
    await this.press('setPlanMode()', EXIT_MODE, exit);
    await this.wait(`the plan panel to drop its ${EXIT_MODE} button`, async () => ((await exit.count()) === 0 ? true : undefined));
    const close = this.page.getByRole('button', { name: CLOSE_DOCK_PANEL, exact: true });
    if (await close.isVisible()) await this.press('setPlanMode()', CLOSE_DOCK_PANEL, close);
    await this.wait('the plan panel to close', async () => ((await close.count()) === 0 ? true : undefined));
  }

  private panelTabClose(tab: Locator): Locator {
    const closeTab = this.page.getByRole('button', { name: CLOSE_TAB, exact: true });
    return tab.locator('xpath=ancestor::*').filter({ has: closeTab }).last().getByRole('button', { name: CLOSE_TAB, exact: true });
  }

  private async closeSideChat(verb: string, panel: Locator, tab: Locator): Promise<void> {
    await this.press(verb, CLOSE_TAB, this.panelTabClose(tab));
    const confirm = this.page.getByRole('dialog', { name: CLOSE_SIDE_CHAT_DIALOG, exact: true }).getByRole('button', { name: CLOSE_SIDE_CHAT, exact: true });
    const sideChats = panel.getByRole('tab', { name: SIDE_CHAT });
    const closed = await this.wait('the side chat to ask before closing, or to close', async () => {
      if ((await sideChats.count()) === 0) return true;
      return (await confirm.isVisible()) ? false : undefined;
    });
    if (!closed) await this.press(verb, CLOSE_SIDE_CHAT, confirm);
    await this.wait('the side chat to close and leave one message input', async () =>
      (await sideChats.count()) === 0 && (await this.page.getByRole('combobox', { name: 'Message input' }).count()) === 1 ? true : undefined,
    );
  }

  private async inputArea(): Promise<Locator> {
    if (await this.approvalShown()) return this.approvalCard();
    if (await this.questionShown()) return this.questionCard();
    return this.composer();
  }

  private approvalCard(): Locator {
    return this.minimizeButton().locator('xpath=ancestor::*').filter({ has: this.approveButton() }).last();
  }

  private composer(): Locator {
    return this.page.getByRole('combobox', { name: 'Message input' }).and(this.page.locator(OUTSIDE_THREADS));
  }

  private sidebar(): Locator {
    return this.page.getByRole('complementary').filter({ has: this.newSessionButton() });
  }

  private newSessionButton(): Locator {
    return this.page.getByRole('button', { name: new RegExp(`^${NEW_SESSION}`) });
  }

  private failureCards(): Locator {
    return this.page
      .getByRole('alert')
      .and(this.page.locator(SHOWN))
      .filter({ has: this.page.getByRole('button', { name: CONTINUE, exact: true }) });
  }

  private continueButton(): Locator {
    return this.page.getByRole('button', { name: CONTINUE, exact: true });
  }

  private interruptButton(): Locator {
    return this.page.getByRole('button', { name: INTERRUPT }).and(this.page.locator(OUTSIDE_THREADS));
  }

  private approveButton(): Locator {
    return this.page.getByRole('button', { name: 'Approve', exact: true });
  }

  private approveForSessionButton(): Locator {
    return this.page.getByRole('button', { name: 'Approve for session', exact: true });
  }

  private minimizeButton(): Locator {
    return this.page.getByRole('button', { name: 'Minimize', exact: true });
  }

  private expandButton(): Locator {
    return this.page.getByRole('button', { name: 'Expand', exact: true });
  }

  private async openPinChoice(verb: string): Promise<typeof PIN | typeof UNPIN> {
    const synced = this.page.locator(UI_PREFERENCES_SYNCED);
    await this.wait('the page to finish loading its UI preferences', async () => ((await synced.count()) > 0 ? true : undefined));
    const options = this.page.getByRole('button', { name: SESSION_OPTIONS, exact: true }).and(this.page.locator(OUTSIDE_SIDEBARS));
    await this.press(verb, `the ${SESSION_OPTIONS} button of the conversation`, options);
    const menus = await this.menus();
    const pin = menus.getByRole('menuitem', { name: PIN, exact: true });
    const unpin = menus.getByRole('menuitem', { name: UNPIN, exact: true });
    return this.wait(`the ${SESSION_OPTIONS} menu to offer ${PIN} or ${UNPIN}`, async () => {
      if (await pin.isVisible()) return PIN;
      if (await unpin.isVisible()) return UNPIN;
      return undefined;
    });
  }

  private async closeSessionMenu(): Promise<void> {
    const menus = await this.menus();
    await menus.keyboard.press('Escape');
    const items = menus.getByRole('menuitem', { name: new RegExp(`^(?:${PIN}|${UNPIN})$`) });
    await this.wait(`the ${SESSION_OPTIONS} menu to close`, async () => ((await items.isVisible()) ? undefined : true));
  }

  private pinnedSection(): Locator {
    return this.page.getByRole('button', { name: PINNED_SECTION });
  }

  private modeButton(name: string): Locator {
    return this.page.getByRole('button', { name, exact: true });
  }

  private modelPill(): Locator {
    return this.page
      .getByRole('button', { name: SEND, exact: true })
      .locator('xpath=ancestor::*')
      .filter({ has: this.page.locator(MENU_BUTTON) })
      .last()
      .locator(MENU_BUTTON);
  }

  private async modelName(): Promise<string | undefined> {
    const pill = this.modelPill();
    if (!(await pill.isVisible())) return undefined;
    const name = squashed((await pill.getAttribute('aria-label')) ?? (await pill.textContent()));
    return name === '' ? undefined : name;
  }

  private async shownModel(verb: string): Promise<string> {
    if (!(await this.idle())) {
      throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    }
    return this.wait('the model button to show the current model', () => this.modelName());
  }

  private thinkingRow(menu: Page): Locator {
    return menu.getByRole('menuitem', { name: startingWith(THINKING_ROW) });
  }

  private async thinkingShown(row: Locator): Promise<string> {
    return squashed(await row.textContent()).slice(THINKING_ROW.length).trim();
  }

  private async showModelOfAnotherProvider(menu: Page, choice: Locator): Promise<string[]> {
    const switcher = menu.getByRole('menuitem', { name: startingWith(PROVIDER_SWITCH) });
    if ((await switcher.count()) === 0) return [];
    try {
      await (await reach(switcher)).hover({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`switchModel() could not point at the ${PROVIDER_SWITCH} row: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    await this.wait('the providers to open beside the model menu', async () => ((await switcher.getAttribute('aria-expanded')) === 'true' ? true : undefined));
    const providers = menu.locator(PROVIDER_FLYOUT).getByRole('menuitemradio');
    const tried: string[] = [];
    for (const provider of (await providers.allTextContents()).map(squashed)) {
      const option = providers.filter({ has: menu.getByText(provider, { exact: true }) });
      if ((await option.getAttribute('aria-checked', { timeout: TIMEOUTS.wait })) === 'true') continue;
      await this.press('switchModel()', `${provider} in the provider list`, option);
      await this.wait(`the model menu to list the models of ${provider}`, async () => ((await option.getAttribute('aria-checked')) === 'true' ? true : undefined));
      tried.push(provider);
      if ((await choice.count()) > 0) break;
    }
    return tried;
  }

  private async openModelMenu(verb: string): Promise<Page> {
    const unavailable = this.page.getByRole('dialog', { name: MODEL_UNAVAILABLE_DIALOG, exact: true });
    if (await unavailable.isVisible()) await this.press(verb, `the ${JSON.stringify(CHANGE_MODEL)} button the product offers for a session whose model is gone`, unavailable.getByRole('button', { name: CHANGE_MODEL, exact: true }));
    else await this.press(verb, 'the model button', this.modelPill());
    const menu = await this.menus();
    await this.wait('the model menu to open', async () => ((await this.thinkingRow(menu).isVisible()) ? true : undefined));
    return menu;
  }

  private async closeModelMenu(verb: string, shownInMenu: Locator): Promise<void> {
    await this.press(verb, 'the model button', this.modelPill());
    await this.wait('the model menu to close', async () => ((await shownInMenu.isVisible()) ? undefined : true));
  }

  private async shownMode(): Promise<string | undefined> {
    for (const name of Object.values(PERMISSION_MODE_NAMES)) {
      if (await this.modeButton(name).isVisible()) return name;
    }
    return undefined;
  }

  private stoppedMarks(): Promise<number> {
    return this.turnItems().locator(STATE).filter({ hasText: MANUALLY_STOPPED }).count();
  }

  private async stoppedMarkOutcome(): Promise<'found' | 'over'> {
    let previous: string | undefined;
    let quietSince = 0;
    return this.wait(`the ${JSON.stringify(MANUALLY_STOPPED)} mark of the latest turn`, async () => {
      if ((await this.stoppedMarks()) > 0) return 'found';
      const items = this.turnItems();
      if (!(await this.idle()) || (await items.locator(`${STATE}[aria-label="running"]${SHOWN}`).count()) > 0) {
        previous = undefined;
        return undefined;
      }
      const shown = (await items.allTextContents()).join('\n');
      if (shown !== previous) {
        previous = shown;
        quietSince = Date.now();
        return undefined;
      }
      return Date.now() - quietSince >= STOP_MARK_QUIET_MS ? 'over' : undefined;
    });
  }

  private async stopWhileAsking(evidence?: DriverEvidence): Promise<void> {
    const rejections = await this.turnItems().getByText(REJECTION_NOTICE).count();
    await this.press('stop()', 'Minimize', this.minimizeButton());
    await this.wait('the approval to fold away', async () =>
      (await this.expandButton().isVisible()) && !(await this.minimizeButton().isVisible()) && !(await this.approvalShown()) ? true : undefined,
    );
    await this.page.keyboard.press('Escape');
    await this.page.keyboard.press('Escape');
    if (evidence) evidence.input = 'escape';
    await this.wait('the turn to stop', async () => ((await this.idle()) ? true : undefined));
    if ((await this.turnItems().getByText(REJECTION_NOTICE).count()) > rejections) {
      throw new Error(`stop() was meant to leave the approval unanswered, but the approval was rejected.\n${await this.describe()}`);
    }
    if ((await this.stoppedMarkOutcome()) === 'over') {
      throw new Error(`stop() folded the approval away and pressed Esc twice, but the turn ended without being stopped.\n${await this.describe()}`);
    }
  }

  private rejectButton(): Locator {
    return this.page.getByRole('button', { name: 'Reject', exact: true });
  }

  private queueShown(): Promise<boolean> {
    return this.page.getByText(QUEUE_WAITING).first().isVisible();
  }

  private queuePanel(): Locator {
    return this.page
      .getByText(QUEUE_WAITING)
      .first()
      .locator('xpath=ancestor::*')
      .filter({ has: this.page.getByRole('button', { name: 'Remove', exact: true }) })
      .last();
  }

  private async queuedTexts(): Promise<string[]> {
    const labels = await this.queuePanel().locator('button:not([aria-expanded])').allTextContents();
    return labels.map((label) => label.trim()).filter((label) => label !== '' && label !== QUEUE_REMOVE);
  }

  private queuedMessage(text: string): Locator {
    return this.queuePanel().getByRole('button', { name: text, exact: true });
  }

  private async assertTurnRunning(verb: string): Promise<void> {
    if (await this.questionShown()) throw new Error(`${verb} cannot send a message: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (await this.approvalShown()) {
      throw new Error(`${verb} cannot send a message while an approval is pending; answer it with approve() or reject() first.\n${await this.describe()}`);
    }
    if (await this.idle()) throw new Error(`${verb} needs a running turn, but the product is idle.\n${await this.describe()}`);
  }

  private conversation(): Locator {
    return this.page
      .locator(LIST)
      .and(this.page.locator(OUTSIDE_THREADS))
      .filter({ has: this.page.getByRole('button', { name: 'Copy', exact: true }) })
      .first();
  }

  async conversationSize(): Promise<number> {
    const sizes = await attributesOf(this.conversation().locator(`:scope > ${ROW}`), 'aria-setsize');
    if (sizes.length === 0) return 0;
    const size = Number(sizes.at(-1));
    if (!Number.isInteger(size) || size < 1) {
      throw new Error(`send() could not tell how many messages the conversation holds.\n${await this.describe()}`);
    }
    return size;
  }

  private async startCutOff(): Promise<boolean> {
    const rows = this.conversation().locator(`:scope > ${ROW}`);
    if ((await rows.count()) === 0) return false;
    return (await this.rowAt(1).count()) === 0 || (await this.earlierPages()) !== 'none';
  }

  private rowAt(position: number): Locator {
    return this.conversation().locator(`xpath=./*[@role="listitem" and @aria-posinset="${position}"]`);
  }

  private scroller(): Locator {
    return this.page.locator(SCROLLER).filter({ has: this.conversation() }).first();
  }

  private earlierButton(): Locator {
    return this.scroller().getByRole('button', { name: LOAD_EARLIER, exact: true });
  }

  private async earlierPages(): Promise<ConversationView['earlier']> {
    if ((await this.scroller().getByText(LOADING_EARLIER, { exact: true }).count()) > 0) return 'loading';
    return (await this.earlierButton().count()) > 0 ? 'button' : 'none';
  }

  private async emptyConversationReady(): Promise<boolean> {
    if (!(await this.composer().isVisible())) return false;
    const draft = this.page.locator(`${SCROLLER} .empty-composer`).filter({ has: this.composer() });
    return (await draft.isVisible()) || (await this.page.locator(`${SCROLLER} .chat-empty`).isVisible());
  }

  private async scrollerBox(verb: string): Promise<NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>> {
    const box = await this.scroller().boundingBox({ timeout: TIMEOUTS.wait });
    if (box === null) throw new Error(`${verb} could not find the scrolling conversation on the page.\n${await this.describe()}`);
    return box;
  }

  private async readView(): Promise<ConversationView | undefined> {
    const rows = this.conversation().locator(`:scope > ${ROW}`);
    const count = await rows.count();
    const earlier = await this.earlierPages();
    if (count === 0) {
      if (!(await this.emptyConversationReady())) return undefined;
      return { count, earlier };
    }
    const sightings = await sightingsOf(rows);
    const first = sightings[0] ?? undefined;
    const last = sightings.at(-1) ?? undefined;
    if (first === undefined || last === undefined || sightings.length !== count) return undefined;
    return { count, first, last, earlier };
  }

  private async steadyView(label: string, before?: ConversationView): Promise<ConversationView> {
    const moved = before === undefined ? undefined : JSON.stringify(before);
    let previous: string | undefined;
    return this.wait(label, async () => {
      const view = await this.readView();
      if (view === undefined || view.earlier === 'loading') {
        previous = undefined;
        return undefined;
      }
      const reading = JSON.stringify(view);
      const steady = reading === previous && reading !== moved;
      previous = reading;
      return steady ? view : undefined;
    });
  }

  private async wheel(verb: string, direction: -1 | 1): Promise<void> {
    const box = await this.scrollerBox(verb);
    await this.page.mouse.move(box.x + WHEEL_GUTTER_PX, box.y + box.height * WHEEL_HEIGHT);
    await this.page.mouse.wheel(0, box.height * (direction < 0 ? -WHEEL_UP_STEP : WHEEL_DOWN_STEP));
  }

  private async scrollToStart(verb: string): Promise<void> {
    let view = await this.steadyView(`the conversation to stop changing before ${verb} scrolls it up`);
    for (;;) {
      const top = (await this.scrollerBox(verb)).y;
      if (view.first === undefined) return;
      if (view.earlier === 'none' && view.first.position === 1 && view.first.top >= top) return;
      const button = view.earlier === 'button' ? await this.earlierButton().boundingBox({ timeout: TIMEOUTS.wait }).catch(() => null) : null;
      if (button !== null && button.y >= top) await (await reach(this.earlierButton())).click({ timeout: TIMEOUTS.wait }).catch(() => undefined);
      else await this.wheel(verb, -1);
      view = await this.steadyView(`the conversation to scroll up toward its first message for ${verb}, or to load earlier messages`, view);
    }
  }

  private async recordRows(read: Map<number, readonly string[]>, again: boolean): Promise<void> {
    const positions = await attributesOf(this.conversation().locator(`:scope > ${ROW}`), 'aria-posinset');
    for (const position of positions.map(Number)) {
      if (!Number.isInteger(position) || (read.has(position) && !again)) continue;
      const row = this.rowAt(position);
      if ((await row.count()) !== 1) continue;
      const texts = (await row.locator(REPLY_LIST).count()) > 0 ? await row.locator(`${BLOCK}${REPLY}`).allTextContents() : await row.allTextContents();
      if ((await row.count()) === 1) read.set(position, texts);
    }
  }

  private async returnToLatest(verb: string): Promise<void> {
    const latest = this.page.getByRole('button', { name: LATEST_MESSAGES, exact: true });
    if (await latest.isVisible()) await this.press(verb, `the ${JSON.stringify(LATEST_MESSAGES)} button`, latest);
    else await this.wheel(verb, 1);
    await this.wait(`the conversation to come back to its latest message after ${verb}`, async () => {
      if (await latest.isVisible()) return undefined;
      const last = (await this.readView())?.last;
      if (last === undefined || last.position !== last.size) return undefined;
      const box = await this.scrollerBox(verb);
      return last.top < box.y + box.height ? true : undefined;
    });
  }

  private async wholeConversation(verb: string): Promise<string[]> {
    await this.scrollToStart(verb);
    const read = new Map<number, readonly string[]>();
    let view = await this.steadyView(`the conversation to stop changing at its first message for ${verb}`);
    for (;;) {
      await this.recordRows(read, false);
      if (missingPositions(read, view.last?.size ?? 0).length === 0) break;
      await this.wheel(verb, 1);
      view = await this.steadyView(`the conversation to scroll down toward the messages ${verb} has not read yet`, view);
    }
    await this.returnToLatest(verb);
    view = await this.steadyView(`the conversation to stop changing at its latest message after ${verb}`);
    await this.recordRows(read, true);
    const size = view.last?.size ?? 0;
    const missing = missingPositions(read, size);
    if (missing.length > 0) {
      throw new Error(`${verb} scrolled through the conversation but could not read its messages at positions ${missing.join(', ')} of ${size}.\n${await this.describe()}`);
    }
    return Array.from({ length: size }, (_, index) => read.get(index + 1) ?? []).flat();
  }

  private userRows(): Locator {
    return this.conversation()
      .locator(`:scope > ${ROW}`)
      .filter({ hasNot: this.page.locator(REPLY_LIST) });
  }

  private userMessages(from: number, text: string): Locator {
    return this.conversation()
      .locator(`xpath=./*[@role="listitem" and number(@aria-posinset) >= ${from}]`)
      .filter({ hasNot: this.page.locator(REPLY_LIST) })
      .filter({ has: this.page.getByText(text, { exact: true }) });
  }

  private async waitForSteer(verb: 'steer()' | 'steerQueued()', latest: number, text: string): Promise<void> {
    const message = this.userMessages(latest + 1, text).last().filter({ visible: true });
    const receipt = this.page.getByRole('status')
      .and(this.page.locator(`${STEER_RECEIPT}:is(.is-accepted, .is-injected)${SHOWN}`))
      .filter({ hasText: /^(?:Unread|Read)$/ });
    const confirmed = message.filter({ has: receipt });
    const committed = message.filter({
      has: this.page.locator(COMMITTED_BUBBLE).filter({ visible: true }),
      hasNot: this.page.locator(STEER_RECEIPT),
    });
    const delivered = confirmed.or(committed);
    const reached = async (): Promise<boolean> => {
      const queued = verb === 'steerQueued()' ? await this.queueShown() : (await this.queuedMessage(text).count()) > 0;
      return !queued && (await delivered.count()) === 1;
    };
    if ((await this.settle(`the message ${JSON.stringify(text)} to reach the running turn`, reached)) === 'over') {
      throw new Error(`${verb} did not see ${JSON.stringify(text)} reach the turn before it ended.\n${await this.describe()}`);
    }
    this.steered.push(text);
  }

  private async latestUserPosition(): Promise<number> {
    const positions = await attributesOf(this.userRows(), 'aria-posinset');
    if (positions.length === 0) return 0;
    const position = Number(positions.at(-1));
    if (!Number.isInteger(position) || position < 1) {
      throw new Error(`steer() could not tell where the latest user message sits in the conversation.\n${await this.describe()}`);
    }
    return position;
  }

  private async messageAfter(size: number, text: string): Promise<number | undefined> {
    const [found] = await attributesOf(this.userMessages(size + 1, text), 'aria-posinset');
    if (found === undefined) return undefined;
    const position = Number(found);
    return Number.isInteger(position) ? position : undefined;
  }

  private async shownTranscript(): Promise<string[]> {
    const users = await this.userRows().allTextContents();
    const replies = await this.conversation().locator(`${ROW} ${BLOCK}${REPLY}`).allTextContents();
    return [...users, ...replies];
  }

  private turnItems(): Locator {
    return this.userRows().last().locator('xpath=following-sibling::*[@role="listitem"]');
  }

  private async latestPromptId(): Promise<string | undefined> {
    const [id] = await attributesOf(this.userRows().last().locator('[data-turn-id]'), 'data-turn-id');
    return id ?? undefined;
  }

  private async replyTexts(): Promise<string[]> {
    return (await this.replies().allTextContents()).map(squashed).filter(Boolean);
  }

  private replies(): Locator {
    return this.turnItems().locator(`${BLOCK}${REPLY}`);
  }

  private toolCards({ name, target }: { readonly name: Exclude<ToolName, 'AskUserQuestion'>; readonly target: string }): Locator {
    const onCard = this.page.locator(ON_A_CARD);
    const labelled = this.turnItems()
      .locator(`${BLOCK}:not(${REPLY})`)
      .filter({ has: this.page.getByText(TOOL_LABELS[name], { exact: true }).and(onCard) });
    if (name === 'Bash') return labelled.filter({ has: this.page.getByText(target, { exact: true }).and(onCard) });
    const file = this.page
      .getByRole('button', { name: target.slice(target.lastIndexOf('/') + 1), exact: true })
      .and(this.page.locator(`[data-file-path=${quoted(target)}], [data-file-path=${quoted(`${this.workspace}/${target}`)}]`))
      .and(onCard);
    return labelled.filter({ has: file });
  }

  private async expectRunSummary(expectation: ToolExpectation): Promise<void> {
    if (expectation.name === 'TaskOutput' || expectation.name === 'AskUserQuestion') return;
    const clause = SUMMARY_CLAUSES[expectation.name];
    if (clause === undefined || !(await this.idle())) return;
    const label = this.page.getByText(TOOL_LABELS[expectation.name], { exact: true }).and(this.page.locator(ON_A_CARD));
    const runs = this.turnItems().locator(ACTIVITY_RUN).filter({ has: label });
    let problem = '';
    const counts = async (run: Locator): Promise<string> => {
      const summary = squashed((await run.locator(ACTIVITY_SUMMARY).allTextContents()).at(0) ?? '');
      const grouped = await run.locator(`${BLOCK}:not(${REPLY})`).count();
      if (summary === '') return grouped > 1 ? `its group of ${grouped} cards shows no summary above them` : '';
      const cards = run.locator(`${BLOCK}:not(${REPLY})`).filter({ has: label });
      const count = await cards.count();
      const failed = await cards.filter({ has: this.page.locator(`${STATE}[aria-label="error"]${SHOWN}`) }).count();
      const shown = summary.split(' · ').map((part) => clause.exec(part)).find((match) => match !== null);
      if (Number(shown?.[1] ?? 0) === count && Number(shown?.[2] ?? 0) === failed) return '';
      return `its group lists ${count} ${TOOL_LABELS[expectation.name]} call(s) with ${failed} failed while the summary above them says ${JSON.stringify(summary)}`;
    };
    try {
      await until(`the summary of ${describeTool(expectation)} to count its group`, async () => {
        problem = '';
        for (const run of await runs.all()) problem ||= await counts(run);
        return problem === '' ? true : undefined;
      }, { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`expectTool() found ${describeTool(expectation)}, but ${problem}.\n${await this.describe()}`, { cause });
    }
  }


  private async toolStatus(card: Locator): Promise<ToolStatus | undefined> {
    if ((await card.locator(`${STATE}${SHOWN}`).count()) === 0) return 'done';
    if ((await card.locator(`${STATE}[aria-label="running"]${SHOWN}`).count()) > 0) return 'running';
    if ((await card.locator(`${STATE}[aria-label="cancelled"]${SHOWN}`).count()) > 0) return 'failed';
    if ((await card.locator(`${STATE}[aria-label="error"]${SHOWN}`).count()) === 0) return undefined;
    return (await card.getByText(REJECTION_NOTICE).count()) > 0 ? 'rejected' : 'failed';
  }

  private async showsTool(expectation: ToolExpectation, stuck: string[]): Promise<boolean> {
    if (expectation.name === 'TaskOutput') return this.showsWait(expectation);
    if (expectation.name === 'AskUserQuestion') {
      const asked = [...(await this.askedAnswers()).map((row) => row.question), ...(await this.unansweredQuestions())];
      return asked.includes(expectation.target);
    }
    const cards = this.toolCards(expectation);
    const output = wantedOutput(expectation);
    const count = await cards.count();
    for (let index = 0; index < count; index += 1) {
      const card = cards.nth(index);
      if ((await this.toolStatus(card)) !== expectation.status) continue;
      if (output === undefined || (await this.showsOutput(card, output, stuck))) return true;
    }
    return false;
  }

  private turnWithSteered(): Locator {
    const sent = this.steered.reduce((rows, text) => rows.filter({ hasNotText: containing(text) }), this.userRows());
    return sent.last().locator('xpath=following-sibling::*[@role="listitem"]');
  }

  private async showsWait(expectation: WaitExpectation): Promise<boolean> {
    const outcome = waitOutcome(expectation);
    const labelled = this.turnWithSteered()
      .locator(`${BLOCK}:not(${REPLY})`)
      .filter({ has: this.page.getByText(TOOL_LABELS.TaskOutput, { exact: true }).and(this.page.locator(ON_A_CARD)) });
    const cards = outcome === undefined ? labelled : labelled.filter({ has: this.page.getByText(WAIT_SHOWS[outcome]) });
    const count = await cards.count();
    for (let index = 0; index < count; index += 1) {
      if ((await this.toolStatus(cards.nth(index))) === expectation.status) return true;
    }
    return false;
  }

  private async showsOutput(card: Locator, output: string, stuck: string[]): Promise<boolean> {
    const shown = await card.elementHandle({ timeout: TIMEOUTS.wait });
    const details = await shown?.$(`${DISCLOSURE}${SHOWN}`);
    if (shown === null || details === null || details === undefined) return false;
    let printed: string[] = [];
    try {
      await this.setDetails(details, true);
      printed = await this.outputPanelLines(shown);
    } catch (error) {
      stuck.push(`opening command details: ${reasonOf(error)}`);
    }
    try {
      await this.setDetails(details, false);
    } catch (cause) {
      throw new Error(`expectTool() opened the details of a command to read its output and could not close them again: ${reasonOf(cause)}`, { cause });
    }
    return printed.includes(output);
  }

  private async setDetails(details: CardHandle, open: boolean): Promise<void> {
    const wanted = String(open);
    if ((await details.getAttribute('aria-expanded')) === wanted) return;
    await press(details);
    await until(`the details of a command to ${open ? 'open' : 'close'}`, async () => ((await details.getAttribute('aria-expanded')) === wanted ? true : undefined), {
      timeoutMs: TIMEOUTS.wait,
    });
  }

  private async outputPanelLines(card: CardHandle): Promise<string[]> {
    const titles = await card.$$(`:text-is("${OUTPUT_PANEL}")${SHOWN}`);
    for (const title of titles.toReversed()) {
      const body = await title.$(PANEL_BODY);
      if (body !== null) return (await body.innerText()).split('\n').map((line) => line.trim());
    }
    return [];
  }

  private async unfoldGroups(scope: Locator = this.turnItems()): Promise<string[]> {
    const folded = scope
      .locator(`${FOLDED}${SHOWN}`)
      .filter({ has: this.page.locator(STATE) });
    const failures: string[] = [];
    for (const head of await folded.elementHandles()) {
      try {
        await press(head);
      } catch (error) {
        failures.push(`expanding a tool group: ${reasonOf(error)}`);
      }
    }
    return failures;
  }

  private async askedAnswers(): Promise<{ readonly question: string; readonly answer: string }[]> {
    const receipts = this.turnItems()
      .locator(`${BLOCK}:not(${REPLY})`)
      .filter({ has: this.page.getByText(ASKED, { exact: true }).and(this.page.locator(SHOWN)) })
      .filter({ hasNot: this.page.locator('[inert]') });
    return (await receipts.allInnerTexts()).flatMap((text) => {
      const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');
      const rows = lines.slice(lines.indexOf(ASKED) + 1);
      return rows.flatMap((question, index) => {
        const answer = rows[index + 1];
        return index % 2 === 0 && answer !== undefined ? [{ question, answer }] : [];
      });
    });
  }

  private async collectedAnswers(answer: string): Promise<number> {
    await this.unfoldGroups();
    return (await this.askedAnswers()).filter((row) => row.answer === answer).length;
  }

  private async dismissedQuestions(): Promise<number> {
    await this.unfoldGroups();
    return (await this.unansweredQuestions()).length;
  }

  private async unansweredQuestions(): Promise<string[]> {
    const notes = this.turnItems()
      .locator(`${BLOCK}:not(${REPLY})`)
      .getByText(new RegExp(`${containing(UNANSWERED).source}$`))
      .and(this.page.locator(SHOWN));
    return (await notes.allInnerTexts()).map((note) => note.trim().slice(0, -UNANSWERED.length));
  }

  private questionCard(): Locator {
    return this.page.getByRole('button', { name: QUESTION_MAIN }).first().locator('xpath=ancestor::*').filter({ has: this.minimizeButton() }).last();
  }

  private async questionShown(): Promise<boolean> {
    return (await this.page.getByRole('button', { name: QUESTION_MAIN }).first().isVisible()) && (await this.questionCard().count()) > 0;
  }

  private async cardLines(card: Locator): Promise<string> {
    return (await card.innerText({ timeout: TIMEOUTS.wait }))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .join('\n');
  }

  private async pendingAsk(label: string): Promise<Ask | undefined> {
    let ask: Ask | undefined;
    const settled = await this.settleConversation(label, async () => {
      ask = await this.askShown();
      return ask !== undefined;
    });
    return settled === 'over' ? undefined : ask;
  }

  private async askShown(): Promise<Ask | undefined> {
    if (await this.approvalShown()) return 'approval';
    if (await this.planReviewShown()) return 'plan';
    return (await this.questionShown()) ? 'question' : undefined;
  }

  private async pendingApproval(verb: string): Promise<void> {
    const ask = await this.pendingAsk('an approval request');
    if (ask === undefined) throw new Error(`${verb} found no approval: the turn ended without asking for one.\n${await this.describe()}`);
    if (ask === 'question') throw new Error(`${verb} found no approval: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (ask === 'plan') throw new Error(`${verb} found no approval: ${PLAN_REVIEW_PENDING}.\n${await this.describe()}`);
  }

  private async pendingPlanReview(verb: string): Promise<Locator> {
    const ask = await this.pendingAsk('a plan review');
    if (ask === undefined) throw new Error(`${verb} found no plan review: the turn ended without asking for one.\n${await this.describe()}`);
    if (ask === 'question') throw new Error(`${verb} found no plan review: ${QUESTION_PENDING}.\n${await this.describe()}`);
    if (ask === 'approval') throw new Error(`${verb} found no plan review: ${APPROVAL_PENDING}.\n${await this.describe()}`);
    return this.planReviewCard();
  }

  private planReviewCard(): Locator {
    return this.minimizeButton().locator('xpath=ancestor::*').filter({ has: this.rejectAndExitButton() }).last();
  }

  private rejectAndExitButton(): Locator {
    return this.page.getByRole('button', { name: REJECT_AND_EXIT, exact: true });
  }

  private async planReviewShown(): Promise<boolean> {
    const rejectAndExit = this.page.getByRole('button', { name: REJECT_AND_EXIT, exact: true, disabled: false });
    return (await rejectAndExit.isVisible()) && (await this.page.getByText(PLAN_REVIEW_TITLE, { exact: true }).isVisible());
  }

  private async answerPlanReview(verb: string, button: Locator): Promise<void> {
    const pressed = await button.elementHandle({ timeout: TIMEOUTS.wait });
    if (pressed === null) throw new Error(`${verb} lost the plan review before it could answer it.\n${await this.describe()}`);
    await (await reach(pressed)).click({ timeout: TIMEOUTS.wait });
    await pressed.waitForElementState('hidden', { timeout: TIMEOUTS.server });
  }

  private async pendingQuestion(verb: string): Promise<Locator> {
    const ask = await this.pendingAsk('a question');
    if (ask === undefined) throw new Error(`${verb} found no question: the turn ended without asking one.\n${await this.describe()}`);
    if (ask === 'approval') throw new Error(`${verb} found no question: ${APPROVAL_PENDING}.\n${await this.describe()}`);
    return this.questionCard();
  }

  private async singleQuestion(verb: string): Promise<Locator> {
    const card = await this.pendingQuestion(verb);
    if ((await card.getByRole('button', { name: QUESTION_STEPS }).count()) > 0) {
      throw new Error(`${verb} answers one question at a time, but the model asked several at once; dismiss them with dismissQuestion().\n${await this.describe()}`);
    }
    return card;
  }

  private async submitAnswer(verb: string, card: Locator, answer: string, recorded: number): Promise<void> {
    const submit = await card.getByRole('button', { name: SUBMIT, exact: true }).elementHandle({ timeout: TIMEOUTS.wait });
    if (submit === null) throw new Error(`${verb} lost the question before it could submit the answer.\n${await this.describe()}`);
    await (await reach(submit)).click({ timeout: TIMEOUTS.wait });
    await submit.waitForElementState('hidden', { timeout: TIMEOUTS.server });
    await this.wait(`the conversation to record the answer ${JSON.stringify(answer)}`, async () => ((await this.collectedAnswers(answer)) > recorded ? true : undefined));
  }

  private async approvalShown(): Promise<boolean> {
    const approve = this.page.getByRole('button', { name: 'Approve', exact: true, disabled: false });
    const reject = this.page.getByRole('button', { name: 'Reject', exact: true, disabled: false });
    return (await approve.isVisible()) && (await reject.isVisible());
  }

  private async answerApproval(verb: string, button: Locator): Promise<void> {
    await this.pendingApproval(verb);
    const pressed = await button.elementHandle({ timeout: TIMEOUTS.wait });
    if (pressed === null) throw new Error(`${verb} lost the approval before it could answer it.\n${await this.describe()}`);
    const answer = async () => {
      await (await reach(pressed)).click({ timeout: TIMEOUTS.wait });
      await pressed.waitForElementState('hidden', { timeout: TIMEOUTS.server });
    };
    try {
      if (this.originalTab) await this.originalTab.followApproval(this, answer);
      else await answer();
    } finally {
      await pressed.dispose();
    }
  }

  async newProject(folder: string, ...more: readonly string[]): Promise<void> {
    const verb = 'newProject()';
    if ((await this.projectGroup(folder).count()) > 0) throw new Error(`${verb} found the project ${JSON.stringify(folder)} already in the sidebar.\n${await this.describe()}`);
    await this.press(verb, NEW_PROJECT, this.sidebar().getByRole('button', { name: NEW_PROJECT, exact: true }));
    await this.createProject(verb, join(this.workspace, folder), ...more.map((one) => join(this.workspace, one)));
  }

  async chooseDraftProject(project: string): Promise<void> {
    const verb = 'chooseDraftProject()';
    if ((await this.conversationSize()) !== 0) throw new Error(`${verb} needs a new, empty conversation; the project of a conversation that has messages is fixed.\n${await this.describe()}`);
    const chosen = this.page.locator(`button.ws-chip${SHOWN}`);
    const current = (await chosen.innerText({ timeout: TIMEOUTS.wait })).trim();
    if (current === project) throw new Error(`${verb} asked for ${JSON.stringify(project)}, but the new conversation is already in that project.\n${await this.describe()}`);
    await this.press(verb, `the project button ${JSON.stringify(current)}`, chosen);
    const projects = this.page.getByRole('dialog', { name: SWITCH_PROJECT, exact: true });
    await this.press(verb, project, projects.getByRole('option').filter({ has: this.page.getByText(project, { exact: true }) }));
    await this.wait(`the new conversation to be in the project ${JSON.stringify(project)}`, async () =>
      !(await projects.isVisible()) && (await chosen.innerText({ timeout: TIMEOUTS.wait })).trim() === project && (await this.emptyConversationReady()) ? true : undefined,
    );
  }

  async newSessionIn(project: string): Promise<void> {
    const verb = 'newSessionIn()';
    const group = this.projectGroup(project);
    if ((await group.count()) !== 1) throw new Error(`${verb} needs one project named ${JSON.stringify(project)} in the sidebar.\n${await this.describe()}`);
    await (await reach(group.getByText(project, { exact: true }).first())).hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, 'New session in this project', group.getByRole('button', { name: 'New session in this project', exact: true }));
    await this.wait('a new, empty conversation', async () => ((await this.conversationSize()) === 0 && (await this.emptyConversationReady()) ? true : undefined));
  }

  async showMoreSessions(project: string): Promise<void> {
    const verb = 'showMoreSessions()';
    const { shown } = await this.projectRows(project);
    const more = this.projectGroup(project).getByRole('button', { name: 'Show more', exact: true });
    if (!(await more.isVisible())) throw new Error(`${verb} needs a project with more sessions than the ${String(shown)} it lists.\n${await this.describe()}`);
    await this.press(verb, 'Show more', more);
    await this.wait('the project to list more sessions', async () => ((await this.projectRows(project)).shown > shown ? true : undefined));
  }

  async newSessionByKey(): Promise<void> {
    const verb = 'newSessionByKey()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    if ((await this.conversationSize()) === 0) throw new Error(`${verb} needs an open conversation to leave, but it is already empty.\n${await this.describe()}`);
    await this.page.keyboard.press('ControlOrMeta+n');
    await this.wait('a new, empty conversation', async () => ((await this.conversationSize()) === 0 && (await this.emptyConversationReady()) ? true : undefined));
  }

  async switchSessionByKey(direction: 'previous' | 'next', title: string): Promise<void> {
    const verb = 'switchSessionByKey()';
    const target = await this.otherSessionTitled(verb, title);
    await this.page.keyboard.press(direction === 'next' ? 'ControlOrMeta+Shift+BracketRight' : 'ControlOrMeta+Shift+BracketLeft');
    await this.showOpenedSession(verb, title, target.id);
  }

  async renameListedSession(from: string, to: string): Promise<void> {
    const verb = 'renameListedSession()';
    const { rows, current } = await this.titledRows(from);
    const named = rows.filter((row) => row.title === from);
    if (named.length !== 1) throw new Error(`${verb} needs one session titled ${JSON.stringify(from)} in the sidebar.\n${await this.describe()}`);
    const row = this.sessionRow(named[0]!.id);
    await row.locator(SESSION_TITLE).dblclick({ timeout: TIMEOUTS.wait });
    const input = row.getByRole('textbox');
    await this.wait('the name of the session to become editable, all of it selected', async () => ((await input.inputValue({ timeout: TIMEOUTS.wait })) === from && (await input.and(this.page.locator(':focus')).count()) === 1 ? true : undefined));
    await this.page.keyboard.type(to);
    await this.page.keyboard.press('Enter');
    await this.wait(`the sidebar to list the session as ${JSON.stringify(to)}`, async () => ((await input.count()) === 0 && (await row.locator(SESSION_TITLE).innerText()).trim() === to ? true : undefined));
    if (named[0]!.id === current) await this.wait(`the heading of the conversation to read ${JSON.stringify(to)}`, async () => ((await this.page.locator(OUTSIDE_SIDEBARS).getByText(to, { exact: true }).first().isVisible()) ? true : undefined));
  }

  private async sessionListView(): Promise<SessionListView | undefined> {
    if (await this.sidebar().getByRole('button', { name: /^(Collapse|Expand) sessions$/ }).isVisible()) return 'flat';
    if (await this.sidebar().getByRole('button', { name: /^(Collapse|Expand) projects$/ }).isVisible()) return 'grouped';
    return undefined;
  }

  async setSessionListView(view: SessionListView): Promise<void> {
    const verb = 'setSessionListView()';
    if ((await this.sessionListView()) === view) throw new Error(`${verb} found the session list already ${view}.\n${await this.describe()}`);
    await this.press(verb, 'List options', this.sidebar().getByRole('button', { name: 'List options', exact: true }));
    const choice = view === 'flat' ? 'Flat list' : 'Group by project';
    await this.press(verb, choice, this.page.getByRole('menuitem', { name: choice, exact: true }));
    await this.expectSessionListView(view);
  }

  async expectSessionListView(view: SessionListView): Promise<void> {
    await this.wait(`the session list to be ${view}`, async () => ((await this.sessionListView()) === view ? true : undefined));
  }

  private async projectRows(name: string): Promise<{ readonly shown: number; readonly hidden: number }> {
    const group = this.projectGroup(name);
    if ((await group.count()) !== 1) throw new Error(`The sidebar needs one project named ${JSON.stringify(name)}.\n${await this.describe()}`);
    const titles = group.locator(SESSION_TITLE);
    const inside = await titles.count();
    const list = await group.locator('.group-sessions').boundingBox();
    const open = list !== null && list.height > 1;
    return { shown: open ? inside : 0, hidden: open ? 0 : inside };
  }

  async foldProject(name: string): Promise<void> {
    const verb = 'foldProject()';
    if ((await this.projectRows(name)).shown === 0) throw new Error(`${verb} needs the project ${JSON.stringify(name)} open with its sessions listed.\n${await this.describe()}`);
    await this.press(verb, `the project ${JSON.stringify(name)}`, this.projectGroup(name).getByText(name, { exact: true }).first());
    await this.expectProjectFolded(name, true);
  }

  async expectProjectFolded(name: string, folded: boolean): Promise<void> {
    await this.wait(`the project ${JSON.stringify(name)} to be ${folded ? 'folded with its sessions out of sight' : 'open with its sessions listed'}`, async () => {
      const { shown, hidden } = await this.projectRows(name);
      return (folded ? shown === 0 && hidden > 0 : shown > 0) ? true : undefined;
    });
  }

  private async pinnedTitles(): Promise<readonly string[]> {
    return (await this.pinnedRows().locator(SESSION_TITLE).allInnerTexts()).map((text) => text.trim());
  }

  private pinnedRows(): Locator {
    return this.sidebar().locator('[data-pin-key]');
  }

  async dragPinnedSession(title: string, place: 'above' | 'below', other: string): Promise<void> {
    const verb = 'dragPinnedSession()';
    await this.titledRows(title);
    const order = await this.pinnedTitles();
    if (!order.includes(title) || !order.includes(other)) throw new Error(`${verb} needs both sessions pinned, but the Pinned section lists ${JSON.stringify(order)}.\n${await this.describe()}`);
    const row = (wanted: string) => this.pinnedRows().filter({ has: this.page.locator(SESSION_TITLE).getByText(wanted, { exact: true }) });
    const target = await row(other).boundingBox();
    if (target === null) throw new Error(`${verb} cannot see ${JSON.stringify(other)} in the Pinned section.\n${await this.describe()}`);
    await row(title).dragTo(row(other), { targetPosition: { x: 40, y: place === 'above' ? 3 : target.height - 3 }, timeout: TIMEOUTS.wait });
    await this.expectPinnedOrder(order.filter((entry) => entry !== title).flatMap((entry) => (entry !== other ? [entry] : place === 'above' ? [title, other] : [other, title])));
  }

  async expectPinnedOrder(titles: readonly string[]): Promise<void> {
    let shown: readonly string[] = [];
    try {
      await this.wait(`the Pinned section to list ${JSON.stringify(titles)}`, async () => {
        shown = await this.pinnedTitles();
        return JSON.stringify(shown) === JSON.stringify(titles) ? true : undefined;
      });
    } catch (cause) {
      throw new Error(`expectPinnedOrder() wanted the Pinned section to list ${JSON.stringify(titles)}, but it lists ${JSON.stringify(shown)}.\n${await this.describe()}`, { cause });
    }
  }

  private detailPanel(): Locator {
    return this.page.getByRole('complementary', { name: DETAIL_PANEL });
  }

  async expectOpenFile(line: string): Promise<void> {
    const lines = this.detailPanel().locator('[data-line] .hl-text:visible');
    await this.wait(`the open file to show the line ${JSON.stringify(line)}`, async () => ((await lines.allInnerTexts()).includes(line) ? true : undefined));
  }

  async switchPanelTab(title: string, line: string): Promise<void> {
    const tab = this.detailPanel().getByRole('tab', { name: title, exact: true });
    await this.press('switchPanelTab()', `the tab ${JSON.stringify(title)}`, tab);
    await this.wait(`the tab ${JSON.stringify(title)} to be the current one`, async () => ((await tab.getAttribute('aria-selected', { timeout: TIMEOUTS.wait })) === 'true' ? true : undefined));
    await this.expectOpenFile(line);
  }

  async closePanelTab(title: string): Promise<void> {
    await this.closeBrowserTab(title);
  }

  async expectPanelTabs(titles: readonly string[], active?: string): Promise<void> {
    const tabs = this.detailPanel().getByRole('tablist').first().getByRole('tab');
    let shown = '';
    let closed = 0;
    try {
      await this.wait('the panel to show the expected tabs', async () => {
        if (!(await this.detailPanel().isVisible())) {
          shown = 'no panel';
          closed = (await this.page.getByRole('button', { name: 'Open right panel', exact: true }).isVisible()) ? closed + 1 : 0;
          return titles.length === 0 && closed > 2 ? true : undefined;
        }
        closed = 0;
        const reading = await tabs.evaluateAll((elements) => elements.map((element) => ({ title: element.getAttribute('aria-label') ?? '', selected: element.getAttribute('aria-selected') === 'true' })));
        shown = JSON.stringify(reading);
        const current = reading.filter((tab) => tab.selected).map((tab) => tab.title);
        return JSON.stringify(reading.map((tab) => tab.title)) === JSON.stringify(titles) && titles.length > 0 && (active === undefined || (current.length === 1 && current[0] === active)) ? true : undefined;
      });
    } catch (cause) {
      throw new Error(`expectPanelTabs() wanted ${titles.length === 0 ? 'no open panel' : `the tabs ${JSON.stringify(titles)}`}${active === undefined ? '' : ` with ${JSON.stringify(active)} in front`}, but found ${shown}.\n${await this.describe()}`, { cause });
    }
  }

  async expandPanel(): Promise<void> {
    await this.press('expandPanel()', 'Expand panel', this.detailPanel().getByRole('button', { name: 'Expand panel', exact: true }));
    await this.wait('the panel to cover the conversation', async () => ((await this.detailPanel().getByRole('button', { name: 'Restore panel', exact: true }).first().isVisible()) && !(await this.conversation().first().isVisible()) ? true : undefined));
  }

  async restorePanelByKey(): Promise<void> {
    const verb = 'restorePanelByKey()';
    if (!(await this.detailPanel().getByRole('button', { name: 'Restore panel', exact: true }).first().isVisible())) throw new Error(`${verb} needs an expanded panel.\n${await this.describe()}`);
    await this.page.keyboard.press('Escape');
    await this.wait('the panel to go back beside the conversation', async () => ((await this.detailPanel().getByRole('button', { name: 'Expand panel', exact: true }).isVisible()) && (await this.conversation().first().isVisible()) ? true : undefined));
  }

  async searchTreeFile(query: string, path: string, line: string): Promise<void> {
    const verb = 'searchTreeFile()';
    const panel = this.filesPanel();
    if (!(await panel.isVisible())) {
      await this.focusComposer(verb);
      await this.page.keyboard.press('ControlOrMeta+Shift+e');
      await panel.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    }
    await this.press(verb, 'the file search', panel.getByPlaceholder('Search files', { exact: true }));
    await this.page.keyboard.type(query);
    await this.wait(`the results for ${JSON.stringify(query)} to replace the file tree`, async () => ((await panel.getByRole('listitem').count()) === 0 ? true : undefined));
    const result = panel.getByRole('button').and(panel.locator(`[data-file-path=${quoted(path)}]`));
    await this.press(verb, `the result ${path}`, result);
    await this.expectOpenFile(line);
  }

  async findInConversation(query: string, matches: readonly string[]): Promise<void> {
    await this.page.keyboard.press('ControlOrMeta+f');
    const bar = this.page.getByRole('search');
    const input = bar.getByPlaceholder('Search chat…', { exact: true });
    await this.wait('the search bar of the conversation to take the keyboard', async () => ((await input.and(this.page.locator(':focus')).count()) === 1 ? true : undefined));
    await this.page.keyboard.type(query);
    const ring = this.page.locator('.tsearch-ring').first();
    const current = async () => {
      const count = /^(\d+)\/(\d+)/.exec((await bar.getByRole('status').innerText()).trim());
      return count === null || Number(count[2]) !== matches.length ? undefined : Number(count[1]);
    };
    const inView = async (at: number) => {
      const expected = matches[at - 1]!;
      await this.wait(`the match ${String(at)} in ${JSON.stringify(expected)} to be marked in view`, async () => {
        const mark = await ring.boundingBox();
        const view = await this.page.locator(SCROLLER).first().boundingBox();
        if (mark === null || view === null || mark.y < view.y || mark.y + mark.height > view.y + view.height) return undefined;
        const text = this.conversation().getByText(expected, { exact: true });
        const around = (await text.count()) === 1 ? await text.boundingBox() : null;
        return around !== null && mark.y + mark.height / 2 >= around.y && mark.y + mark.height / 2 <= around.y + around.height ? true : undefined;
      });
    };
    const start = await this.wait(`the search to show one of ${String(matches.length)} matches`, current);
    await inView(start);
    const wrap = (at: number) => ((at - 1 + matches.length) % matches.length) + 1;
    let next = start;
    for (const [key, direction] of [['Enter', 1], ['Shift+Enter', -1]] as const) {
      for (let step = 1; step < matches.length; step += 1) {
        next = wrap(next + direction);
        await this.page.keyboard.press(key);
        await this.wait(`${key} to go to match ${String(next)} of ${String(matches.length)}`, async () => ((await current()) === next ? true : undefined));
        await inView(next);
      }
    }
    await this.page.keyboard.press('Escape');
    await this.wait('the search bar to close', async () => ((await bar.count()) === 0 ? true : undefined));
  }

  async approveByKey(options?: ApproveOptions): Promise<void> {
    const session = options?.for === 'session';
    await this.answerApprovalByKey('approveByKey()', session ? this.approveForSessionButton() : this.approveButton(), session ? 'ControlOrMeta+Enter' : 'Enter');
  }

  async rejectByKey(): Promise<void> {
    await this.answerApprovalByKey('rejectByKey()', this.page.getByRole('button', { name: 'Reject', exact: true }), 'Escape');
  }

  private async answerApprovalByKey(verb: string, button: Locator, key: string): Promise<void> {
    await this.pendingApproval(verb);
    const waiting = await button.elementHandle({ timeout: TIMEOUTS.wait });
    if (waiting === null) throw new Error(`${verb} lost the approval before it could answer it.\n${await this.describe()}`);
    await this.page.keyboard.press(key);
    try {
      await waiting.waitForElementState('hidden', { timeout: TIMEOUTS.server });
    } catch (cause) {
      throw new Error(`${verb} pressed ${key}, but the approval is still waiting.\n${await this.describe()}`, { cause });
    } finally {
      await waiting.dispose();
    }
  }

  async stopByKey(): Promise<void> {
    const verb = 'stopByKey()';
    if ((await this.questionShown()) || (await this.approvalShown())) throw new Error(`${verb} needs a turn that waits for nothing: Esc answers the card instead of stopping the turn.\n${await this.describe()}`);
    if (await this.idle()) throw new Error(`${verb} needs a running turn, but the product is idle.\n${await this.describe()}`);
    await this.page.keyboard.press('Escape');
    await this.page.keyboard.press('Escape');
    await this.wait('the turn to stop', async () => ((await this.idle()) ? true : undefined));
    if ((await this.stoppedMarkOutcome()) === 'over') throw new Error(`${verb} pressed Esc twice, but the turn ended without being stopped.\n${await this.describe()}`);
  }

  async answerByKey(options: readonly string[]): Promise<void> {
    const verb = 'answerByKey()';
    const card = await this.singleQuestion(verb);
    const choices = (await card.locator('label').allInnerTexts()).map((text) => text.split('\n').map((line) => line.trim()));
    const keys = options.map((option) => choices.findIndex((lines) => lines.includes(option)) + 1);
    if (keys.includes(0)) throw new Error(`${verb} did not find every option of ${JSON.stringify(options)} on the question card. The card shows:\n${await this.cardLines(card)}\n${await this.describe()}`);
    const answer = new Intl.ListFormat('en-US', { type: 'conjunction' }).format(options);
    const recorded = await this.collectedAnswers(answer);
    for (const key of keys) await this.page.keyboard.press(String(key));
    await this.page.keyboard.press('Enter');
    await this.wait(`the conversation to record the answer ${JSON.stringify(answer)}`, async () => ((await this.collectedAnswers(answer)) > recorded ? true : undefined));
  }

  async dropFile(path: string, text: string): Promise<void> {
    const verb = 'dropFile()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const file = join(this.workspace, path);
    if (!existsSync(file)) throw new Error(`${verb} found no file ${JSON.stringify(path)} in the workspace to drop.\n${await this.describe()}`);
    const before = await this.conversationSize();
    await dropFile(this.page, this.composer(), file);
    const shown = await this.shownAttachment(basename(path));
    await this.focusComposer(verb);
    await this.page.keyboard.type(text);
    await this.enter(shown === 'inline' ? `${basename(path)} ${text}` : text, before);
    this.steered = [];
  }

  async submitPastes(text: string, times: number): Promise<void> {
    const verb = 'submitPastes()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product, but a turn is running, a message is queued or an approval is pending.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const pasted = this.composer().locator('.pasted-text-pill');
    const before = await this.conversationSize();
    await usingClipboard(async () => {
      await this.pastePlainText(verb, text);
      for (let shown = 1; ; shown += 1) {
        await this.wait(`the message input to hold ${String(shown)} pasted block(s)`, async () => ((await pasted.count()) === shown ? true : undefined));
        if (shown === times) return;
        await this.page.keyboard.press('ControlOrMeta+v');
      }
    });
    await this.pressSend();
    await this.wait('the pasted message to appear in the conversation, or to come back to the message input', async () => {
      if (!(await this.composer().isEnabled())) return undefined;
      return (await this.conversationSize()) > before || ((await pasted.count()) > 0 && (await this.notices(/\S/).count()) > 0) ? true : undefined;
    });
    this.steered = [];
  }

  async resendFewerPastes(kept: number): Promise<void> {
    const verb = 'resendFewerPastes()';
    const pasted = this.composer().locator('.pasted-text-pill');
    const before = await this.conversationSize();
    const held = await pasted.count();
    if (held <= kept) throw new Error(`${verb} needs more than ${String(kept)} pasted block(s) still in the message input, but it holds ${String(held)}.\n${await this.describe()}`);
    await this.focusComposer(verb);
    await this.page.keyboard.press('ControlOrMeta+End');
    for (let left = held; left > kept; ) {
      await this.page.keyboard.press('Backspace');
      left = await pasted.count();
    }
    await this.pressSend();
    await this.wait('the shortened message to appear in the conversation', async () => ((await this.conversationSize()) > before ? true : undefined));
    this.steered = [];
  }

  async openLinkedFile(link: string, line: string): Promise<void> {
    const verb = 'openLinkedFile()';
    const shown = this.replies().locator('.md-file-link, a').filter({ hasText: link });
    if ((await shown.count()) !== 1) throw new Error(`${verb} needs one file link ${JSON.stringify(link)} in the replies, but found ${String(await shown.count())}.\n${await this.describe()}`);
    await this.press(verb, `the file link ${JSON.stringify(link)}`, shown);
    const lines = this.page.getByRole('complementary', { name: DETAIL_PANEL }).locator('[data-line] .hl-text:visible');
    await this.wait(`the file behind ${JSON.stringify(link)} to open beside the conversation with the line ${JSON.stringify(line)}`, async () => ((await lines.allInnerTexts()).includes(line) ? true : undefined));
  }

  async openSentAttachment(name: string, line: string): Promise<void> {
    const verb = 'openSentAttachment()';
    const sent = this.userRows().locator(`[data-attachment-name=${quoted(name)}]`);
    if ((await sent.count()) !== 1) throw new Error(`${verb} needs one attachment ${JSON.stringify(name)} in the sent messages, but found ${String(await sent.count())}.\n${await this.describe()}`);
    const opened = this.page.waitForEvent('popup', { timeout: TIMEOUTS.wait }).catch((cause: unknown) => reasonOf(cause));
    await this.press(verb, `the attachment ${JSON.stringify(name)}`, sent);
    const file = await opened;
    if (typeof file === 'string') throw new Error(`${verb} pressed the attachment ${JSON.stringify(name)}, but nothing opened: ${file}\n${await this.describe()}`);
    try {
      await this.wait(`the opened attachment to show ${JSON.stringify(line)}`, async () => ((await file.locator('body').innerText({ timeout: TIMEOUTS.wait }).catch(() => '')).includes(line) ? true : undefined));
    } finally {
      await file.close();
    }
  }

  private async followApproval(other: RendererSurface, answer: () => Promise<void>): Promise<void> {
    const session = this.openSessionId();
    const prompt = await this.latestPromptId();
    const checkTabs = async () => {
      if (this.page.isClosed() || other.page.isClosed()) throw new Error('A tab closed while answering an approval.');
      if (!session || this.openSessionId() !== session || other.openSessionId() !== session) {
        throw new Error('Both tabs must stay in the same session while answering an approval.');
      }
      if (!prompt || (await this.latestPromptId()) !== prompt || (await other.latestPromptId()) !== prompt) {
        throw new Error('Both tabs must show the same turn while answering an approval.');
      }
    };
    await checkTabs();
    const card = await this.approvalCard().elementHandle({ timeout: TIMEOUTS.wait });
    if (!card) throw new Error('The original tab lost the pending approval.');
    try {
      const [first, second] = await Promise.all([
        card.innerText(),
        other.approvalCard().innerText({ timeout: TIMEOUTS.wait }),
      ]);
      if (first !== second) throw new Error('Both tabs must show the same approval before answering it.');
      await answer();
      try {
        await card.waitForElementState('hidden', { timeout: TIMEOUTS.wait });
      } catch (cause) {
        throw new ApprovalCardWaitError(this.page, other.page, cause);
      }
      await checkTabs();
    } finally {
      await card.dispose();
    }
  }

  private async press(verb: string, name: string, control: Locator): Promise<void> {
    try {
      await (await reach(control)).click({ timeout: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${verb} could not press ${name}: ${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
  }

  private async shows(areas: Locator | Notices, hasText: string | RegExp, text: string): Promise<boolean> {
    const wanted = squashed(text).toLowerCase();
    const matching = areas.filter({ hasText });
    return (await (matching instanceof Notices ? matching.visibleTexts() : visibleTexts(matching))).some((shown) => squashed(shown).toLowerCase().includes(wanted));
  }

  private async revealed(verb: string, areas: Locator | Notices, hasText: string | RegExp, text: string, evidence?: DriverEvidence): Promise<boolean> {
    if ((await areas.filter({ hasText }).count()) === 0) return false;
    try {
      return await until(`${JSON.stringify(text)} to become visible`, () => this.shows(areas, hasText, text), { timeoutMs: REVEAL_MS });
    } catch (cause) {
      if (evidence) evidence.observed = 'reply-hidden';
      throw new Error(`${verb} found ${JSON.stringify(text)} on the page, but the user cannot see it: it is transparent, hidden or has no size.\n${await this.describe()}`, { cause });
    }
  }

  private settleConversation(label: string, evidence: () => Promise<boolean>, watched: readonly Locator[] = []): Promise<'found' | 'over'> {
    return this.settle(label, evidence, watched, async (reports) => reports.running === 0 && reports.unreported === 0 && (await this.idle()));
  }

  private async trackReports(): Promise<BackgroundReports> {
    const session = this.openSessionId();
    const notices = await this.backgroundNotices().count();
    const running = await this.backgroundRunning();
    const last = this.reports?.session === session ? this.reports : undefined;
    const ended = Math.max(0, (last?.running ?? running) - running);
    const reported = Math.max(0, notices - (last?.notices ?? notices));
    this.reports = { session, running, notices, unreported: Math.max(0, (last?.unreported ?? 0) + ended - reported) };
    return this.reports;
  }

  private async backgroundRunning(): Promise<number> {
    const shown = await this.page.locator(`.dock-workbar${SHOWN}`).getByRole('button', { name: BACKGROUND_WORK }).allTextContents();
    return shown.reduce((sum, text) => {
      const count = RUNNING_COUNT.exec(text)?.[1];
      if (count === undefined) throw new Error(`The background work button ${JSON.stringify(text)} shows no running count.`);
      return sum + Number(count);
    }, 0);
  }

  private backgroundNotices(): Locator {
    return this.conversation().locator(STATE).filter({ hasText: BACKGROUND_NOTICE });
  }

  async startProject(name: string): Promise<void> {
    const verb = 'startProject()';
    if ((await this.kimiProjectRow(name).count()) > 0) throw new Error(`${verb} found the project ${JSON.stringify(name)} already in the sidebar.\n${await this.describe()}`);
    await this.press(verb, 'New Tower Project', this.sidebar().getByRole('button', { name: 'New Tower Project', exact: true }).first());
    const dialog = this.page.getByRole('dialog', { name: 'New Tower Project', exact: true });
    const create = dialog.getByRole('button', { name: 'Create', exact: true });
    await this.wait('the New Tower Project dialog', async () => ((await create.isVisible()) ? true : undefined));
    if (await create.isEnabled()) throw new Error(`${verb} could create a project without a name.\n${await this.describe()}`);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name, { timeout: TIMEOUTS.wait });
    await this.pictureDialog('新建项目对话框');
    await this.press(verb, 'Create', create);
    await this.wait(`the project ${JSON.stringify(name)} to open with its welcome message`, async () =>
      !(await dialog.isVisible()) && (await this.projectIsOpen(name)) && (await this.conversation().getByText('What should we work on first?').isVisible()) ? true : undefined,
    );
  }

  async openProject(name: string): Promise<void> {
    const verb = 'openProject()';
    const row = this.kimiProjectRow(name);
    if ((await row.count()) !== 1) throw new Error(`${verb} needs one project named ${JSON.stringify(name)} in the sidebar.\n${await this.describe()}`);
    await this.press(verb, name, row);
    await this.wait(`the project ${JSON.stringify(name)} to open`, async () => ((await this.projectIsOpen(name)) ? true : undefined));
  }

  async expectThreads(threads: readonly ThreadExpectation[], control?: Control<readonly ThreadExpectation[]>): Promise<void> {
    const verb = 'expectThreads()';
    await this.showThreadList(verb);
    const rows = (list: readonly ThreadExpectation[]): string[] => list.map(({ title, status }) => `${title}: ${status}`).toSorted();
    const wanted = rows(threads);
    await observe('the sub-sessions in the list', {
      read: async () => (await this.listedThreads()).toSorted(),
      matches: (shown) => sameRows(shown, wanted),
      alternative: control && ((shown) => sameRows(shown, rows(control.against))),
      difference: async (shown) => `The Sub-sessions tab lists ${JSON.stringify(shown)} instead of ${JSON.stringify(wanted)}.\n${await this.describe()}`,
      timeoutMs: TIMEOUTS.server,
    });
  }

  async sendInThread(title: string, text: string, reply: string): Promise<void> {
    const verb = 'sendInThread()';
    const view = await this.openThreadView(verb, title);
    const input = view.locator('[contenteditable="true"]').first();
    await input.click({ timeout: TIMEOUTS.wait });
    await this.page.keyboard.type(text);
    await this.wait(`the message to be ready in the thread ${title}`, async () => ((await view.getByRole('button', { name: SEND, exact: true, disabled: false }).isVisible()) ? true : undefined));
    await this.page.keyboard.press('Enter');
    await this.wait(`the thread ${title} to answer ${JSON.stringify(reply)}`, async () =>
      (await view.getByText(reply, { exact: false }).first().isVisible()) && !(await view.getByRole('button', { name: INTERRUPT }).isVisible()) ? true : undefined,
    );
  }

  async answerThread(title: string, option: string, from: ThreadAnswerPlace): Promise<void> {
    const verb = 'answerThread()';
    if (from === 'thread') {
      const card = this.projectQuestionCard(await this.openThreadView(verb, title));
      await this.press(verb, option, this.questionOption(card, option));
      await this.wait(`the question of ${title} to close`, async () => ((await this.questionOption(card, option).count()) === 0 ? true : undefined));
      return;
    }
    await this.showThreadList(verb);
    const dock = this.page.locator('.project-dock');
    const card = this.projectQuestionCard(dock).filter({ has: this.page.getByRole('button', { name: title, exact: true }) });
    await this.wait('a question in the project chat', async () => ((await dock.locator('.qs').isVisible()) ? true : undefined));
    const folded = dock.locator('.qs-closed');
    if (await folded.isVisible()) await this.press(verb, 'the folded question', folded);
    const next = dock.getByRole('button', { name: 'Next sub-session that asks', exact: true });
    while (!(await card.isVisible()) && (await next.isVisible()) && (await next.isEnabled())) await this.press(verb, 'Next sub-session that asks', next);
    await this.press(verb, option, this.questionOption(card, option));
    await this.wait(`the question of ${title} to leave the project chat`, async () => ((await this.questionOption(card, option).count()) === 0 ? true : undefined));
  }

  async expectProjectLine(text: string, control?: Control<string>): Promise<void> {
    const shows = (lines: readonly string[], wanted: string): boolean => lines.some((line) => line.includes(wanted));
    await observe(`the project chat to show the line ${JSON.stringify(text)}`, {
      read: () => this.projectLines(),
      matches: (lines) => shows(lines, text),
      alternative: control && ((lines) => shows(lines, control.against)),
      difference: async (lines) => `expectProjectLine() wanted the line ${JSON.stringify(text)}, but the project chat has the lines ${JSON.stringify(lines)}.\n${await this.describe()}`,
      timeoutMs: TIMEOUTS.server,
    });
  }

  async followProjectLine(text: string, thread: string): Promise<void> {
    const verb = 'followProjectLine()';
    const line = this.conversation().locator(PROJECT_LINE).filter({ hasText: text }).last();
    while ((await line.count()) === 0) {
      const view = await this.steadyView('the project chat to stop moving');
      if ((await line.count()) > 0) break;
      if (view.earlier === 'none' && view.first?.position === 1) throw new Error(`${verb} found no line with ${JSON.stringify(text)}, also after scrolling up to the start. Lines: ${JSON.stringify(await this.projectLines())}\n${await this.describe()}`);
      await this.wheel(verb, -1);
    }
    await this.press(verb, thread, line.getByRole('button', { name: thread, exact: true }).first());
    await this.wait(`the thread ${thread} to open`, async () => ((await this.threadView(thread).isVisible()) ? true : undefined));
  }

  async continueThreads(): Promise<void> {
    const verb = 'continueThreads()';
    const button = this.page.locator('.project-dock').getByRole('button', { name: 'Continue all', exact: true });
    await this.wait('the notice about interrupted threads', async () => ((await button.isVisible()) ? true : undefined));
    await this.press(verb, 'Continue all', button);
    await this.wait('the notice about interrupted threads to close', async () => ((await button.count()) === 0 ? true : undefined));
  }

  async addProjectFolder(folder: string, how: 'drop' | 'path' = 'path'): Promise<void> {
    const verb = 'addProjectFolder()';
    const details = await this.showProjectDetails(verb);
    if (how === 'drop') {
      await dropFile(this.page, details.locator('[data-empty="files"]').or(details.getByRole('button', { name: /^Associated Files/ })).first(), folder);
    } else {
      await this.press(verb, 'Add to Associated Files', details.getByRole('button', { name: 'Add to Associated Files', exact: true }));
      await this.press(verb, 'Folder', this.page.getByRole('menuitem', { name: 'Folder', exact: true }));
      const dialog = this.page.getByRole('dialog', { name: 'Add a folder', exact: true });
      await this.fill(verb, 'Path', dialog.getByRole('textbox', { name: 'Path', exact: true }), folder);
      await this.press(verb, 'Add', dialog.getByRole('button', { name: 'Add', exact: true }));
    }
    const ask = this.page.getByRole('dialog', { name: 'Let this project read it?' });
    const listed = details.getByRole('button', { name: new RegExp(`^${escaped(basename(folder))}, `) });
    const outcome = await this.wait(`the folder ${JSON.stringify(folder)} to be added, or the question whether the project may read it`, async () =>
      (await ask.isVisible()) ? 'asked' as const : (await listed.isVisible()) ? 'added' as const : undefined,
    );
    if (outcome === 'asked') await this.allowFolder(verb, folder, ask);
    await this.wait(`the folder ${JSON.stringify(folder)} in Associated Files`, async () => ((await listed.isVisible()) ? true : undefined));
    await this.wait('the hint about dropping files to go away', async () => ((await this.page.locator('.drop-overlay.show').count()) === 0 ? true : undefined));
  }

  private async allowFolder(verb: string, folder: string, ask: Locator): Promise<void> {
    const said = await ask.innerText({ timeout: TIMEOUTS.wait });
    if (!said.includes(`${folder} is outside the project folder.`)) throw new Error(`${verb} was asked to let the project read something else than ${folder}:\n${said}`);
    await this.pictureDialog('读取文件夹的提问');
    await this.press(verb, 'Allow', ask.getByRole('button', { name: 'Allow', exact: true }));
  }

  async expectProjectFiles(files: readonly ProjectFileRow[], control?: Control<readonly ProjectFileRow[]>): Promise<void> {
    const verb = 'expectProjectFiles()';
    const details = (await this.showProjectDetails(verb)).getByRole('region', { name: 'Associated Files', exact: true });
    const rows = (list: readonly ProjectFileRow[]): string[] => list.map(({ name, note }) => `${name}, ${note}`).toSorted();
    const wanted = rows(files);
    const modes = details.getByRole('group', { name: 'View', exact: true });
    if (files.length === 0) {
      await this.wait('Associated Files to be empty', async () => ((await details.locator('[data-empty="files"]').isVisible()) ? true : undefined));
      return;
    }
    for (const [view, item] of [['Gallery', '.file-tile'], ['List', '.file-row']] as const) {
      const mode = modes.getByRole('button', { name: view, exact: true });
      await this.wait('the Associated Files views', async () => ((await mode.isVisible()) ? true : undefined));
      if ((await mode.getAttribute('aria-pressed')) !== 'true') await this.press(verb, view, mode);
      await observe(`the ${view} of Associated Files`, {
        read: async () => (await attributesOf(details.locator(`${item} .dt-main`), 'aria-label')).map(String).toSorted(),
        matches: (shown) => sameRows(shown, wanted),
        alternative: control && ((shown) => sameRows(shown, rows(control.against))),
        difference: async (shown) => `The ${view} of Associated Files shows ${JSON.stringify(shown)} instead of ${JSON.stringify(wanted)}.\n${await this.describe()}`,
      });
    }
  }

  async createRole(role: ProjectRole): Promise<void> {
    const verb = 'createRole()';
    const settings = await this.openProjectSettings(verb, 'Sub-sessions');
    const add = settings.getByRole('button', { name: 'Add a template', exact: true });
    await this.wait('the sub-session templates', async () => ((await add.isVisible()) ? true : undefined));
    const row = this.roleRow(settings, role.name);
    if ((await row.count()) > 0) throw new Error(`${verb} found the template ${JSON.stringify(role.name)} already in the list.\n${await this.describe()}`);
    await this.press(verb, 'Add a template', add);
    await this.press(verb, 'Create it yourself', this.page.getByRole('menuitem', { name: 'Create it yourself', exact: true }));
    const dialog = this.page.getByRole('dialog', { name: 'New template', exact: true });
    await this.fill(verb, 'Name', dialog.getByRole('textbox', { name: 'Name', exact: true }), role.name);
    const look = dialog.getByRole('button', { name: 'Icon and colour', exact: true });
    await this.press(verb, 'Icon and colour', look);
    const picker = this.page.getByRole('group', { name: 'Icon and colour', exact: true });
    await this.press(verb, role.colour, picker.getByRole('button', { name: role.colour, exact: true }));
    await this.press(verb, role.icon, picker.getByRole('button', { name: role.icon, exact: true }));
    await this.pictureDialog('图标和颜色选择器');
    await this.press(verb, 'Icon and colour', look);
    await this.fill(verb, 'When to use it', dialog.getByRole('textbox', { name: 'When to use it', exact: true }), role.whenToUse);
    await this.fill(verb, 'Instructions', dialog.getByRole('textbox', { name: 'Instructions', exact: true }), role.instructions);
    await this.pictureDialog('子会话模板对话框');
    await this.press(verb, 'Save', dialog.getByRole('button', { name: 'Save', exact: true }));
    await this.wait(`the template ${JSON.stringify(role.name)} in the list`, async () => (!(await dialog.isVisible()) && (await row.isVisible()) ? true : undefined));
    await this.closeProjectSettings(verb, settings);
  }

  async expectRole(role: ProjectRole, control?: Control<ProjectRole>): Promise<void> {
    const verb = 'expectRole()';
    const settings = await this.openProjectSettings(verb, 'Sub-sessions');
    const row = this.roleRow(settings, role.name);
    await this.wait(`the template ${JSON.stringify(role.name)} in the list`, async () => ((await row.isVisible()) ? true : undefined));
    await this.press(verb, role.name, row);
    const dialog = this.page.getByRole('dialog', { name: 'Edit template', exact: true });
    const text = (name: string): Promise<string> => dialog.getByRole('textbox', { name, exact: true }).inputValue({ timeout: TIMEOUTS.wait });
    const look = dialog.getByRole('button', { name: 'Icon and colour', exact: true });
    await this.press(verb, 'Icon and colour', look);
    const chosen = this.page.getByRole('group', { name: 'Icon and colour', exact: true }).locator('button[aria-pressed="true"]');
    const same = (shown: ProjectRole, wanted: ProjectRole): boolean => (Object.keys(wanted) as (keyof ProjectRole)[]).every((key) => shown[key] === wanted[key]);
    try {
      await observe(`the template ${JSON.stringify(role.name)}`, {
        read: async (): Promise<ProjectRole> => {
          const [colour = '', icon = ''] = (await attributesOf(chosen, 'aria-label')).map(String);
          return { name: await text('Name'), whenToUse: await text('When to use it'), instructions: await text('Instructions'), icon, colour };
        },
        matches: (shown) => same(shown, role),
        alternative: control && ((shown) => same(shown, control.against)),
        difference: (shown) => `The template dialog shows ${JSON.stringify(shown)} instead of ${JSON.stringify(role)}.`,
      });
    } finally {
      await this.press(verb, 'Icon and colour', look);
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel', exact: true }));
    }
    await this.wait('the template dialog to close', async () => ((await dialog.count()) === 0 ? true : undefined));
    await this.closeProjectSettings(verb, settings);
  }

  async changeRoleByPrompt(name: string, text: string): Promise<void> {
    const verb = 'changeRoleByPrompt()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const settings = await this.openProjectSettings(verb, 'Sub-sessions');
    const main = this.roleRow(settings, name);
    await this.wait(`the template ${JSON.stringify(name)} in the list`, async () => ((await main.isVisible()) ? true : undefined));
    const row = main.locator('xpath=..');
    if ((await row.count()) !== 1) throw new Error(`${verb} found no template ${JSON.stringify(name)}.\n${await this.describe()}`);
    await row.hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, `the menu of ${name}`, row.getByRole('button', { name: 'More', exact: true }));
    await this.press(verb, 'Change with a prompt', this.page.getByRole('menuitem', { name: 'Change with a prompt', exact: true }));
    await this.wait('the project settings to close', async () => ((await settings.count()) === 0 ? true : undefined));
    const start = `Change the sub-session template ${name}:`;
    await this.wait(`the message input to begin with ${JSON.stringify(start)}`, async () => ((await this.composerText()) === start ? true : undefined));
    const before = await this.conversationSize();
    await this.page.keyboard.type(text);
    await this.enter(`${start} ${text}`, before);
  }

  async expectRoleChange(role: string, change: RoleChange, control?: Control<RoleChange>): Promise<void> {
    const verb = 'expectRoleChange()';
    const title = `Changed the template ${role}`;
    await this.expectProjectLine(title);
    const line = this.conversation().locator('.act').filter({ hasText: title }).last();
    const toggle = line.locator('.act-toggle');
    if ((await toggle.getAttribute('aria-expanded', { timeout: TIMEOUTS.wait })) !== 'true') await this.press(verb, title, toggle);
    const same = (shown: readonly string[], wanted: RoleChange): boolean => sameRows(shown, [wanted.field, 'Before', wanted.before, 'After', wanted.after]);
    await observe(`what changed in the template ${JSON.stringify(role)}`, {
      read: async () => {
        const section = line.locator('.role-change').filter({ has: this.page.locator('.role-change-field').getByText(change.field, { exact: true }) });
        if ((await section.count()) !== 1) return [];
        return [change.field, ...(await section.locator('.role-change-grid > *').allInnerTexts()).map((text) => text.trim())];
      },
      matches: (shown) => same(shown, change),
      alternative: control && ((shown) => same(shown, control.against)),
      difference: async (shown) => `The line ${JSON.stringify(title)} shows ${JSON.stringify(shown)} instead of ${JSON.stringify(change)}.\n${await this.describe()}`,
    });
  }

  async writeMemoryNote(file: string, text: string): Promise<void> {
    const verb = 'writeMemoryNote()';
    const settings = await this.openProjectSettings(verb, 'Memory');
    const add = settings.getByRole('button', { name: 'Add a note', exact: true });
    await this.wait('the memory notes', async () => ((await add.isVisible()) ? true : undefined));
    const note = settings.getByRole('button').filter({ has: this.page.getByText(file, { exact: true }) }).and(settings.locator('.note'));
    if ((await note.count()) > 0) {
      await this.press(verb, file, note);
      await this.fill(verb, file, settings.getByRole('textbox', { name: file, exact: true }), text);
    } else {
      await this.press(verb, 'Add a note', add);
      await this.fill(verb, 'Name', settings.getByRole('textbox', { name: 'Name', exact: true }), file);
      await this.fill(verb, 'Note', settings.getByRole('textbox', { name: 'Note', exact: true }), text);
    }
    const save = settings.getByRole('button', { name: 'Save', exact: true });
    await this.pictureDialog('项目设置的 Memory 页');
    await this.press(verb, 'Save', save);
    const saved = settings.getByRole('textbox', { name: file, exact: true });
    await this.wait(`the note ${JSON.stringify(file)} to be saved`, async () =>
      (await saved.isVisible()) && (await saved.inputValue()) === text && (await save.isDisabled()) ? true : undefined,
    );
    await this.closeProjectSettings(verb, settings);
  }

  async changeProjectSettings(change: ProjectSettings): Promise<void> {
    const verb = 'changeProjectSettings()';
    const settings = await this.openProjectSettings(verb, 'General');
    if (change.name !== undefined) {
      const box = settings.getByRole('textbox', { name: 'Name', exact: true });
      await this.fill(verb, 'Name', box, change.name);
      await box.press('Enter');
      await this.wait(`the sidebar to show the project as ${JSON.stringify(change.name)}`, async () => ((await this.kimiProjectRow(change.name!).count()) === 1 ? true : undefined));
    }
    if (change.goal !== undefined) await this.fill(verb, 'Description', settings.getByRole('textbox', { name: 'Description', exact: true }), change.goal);
    if (change.threadsAtOnce !== undefined) await this.pickSetting(verb, settings, 'Sub-sessions at once', String(change.threadsAtOnce));
    if (change.notifyMe !== undefined || change.notifyThreads !== undefined) await this.press(verb, 'Notifications', settings.getByRole('button', { name: 'Notifications', exact: true }));
    if (change.notifyThreads !== undefined) await this.pickSetting(verb, settings, 'Sub-sessions', change.notifyThreads);
    if (change.notifyMe !== undefined || change.notifyThreads !== undefined) await this.pictureDialog('项目设置的 Notifications 页');
    if (change.notifyMe !== undefined) {
      const notify = settings.getByRole('switch', { name: 'Notify me about this project', exact: true });
      if ((await notify.getAttribute('aria-checked', { timeout: TIMEOUTS.wait })) !== String(change.notifyMe)) await this.press(verb, 'Notify me about this project', notify);
      await this.wait('the notification switch to change', async () => ((await notify.getAttribute('aria-checked')) === String(change.notifyMe) ? true : undefined));
    }
    await this.closeProjectSettings(verb, settings);
  }

  async expectProjectSettings(wanted: ProjectSettings, control?: Control<ProjectSettings>): Promise<void> {
    const verb = 'expectProjectSettings()';
    const settings = await this.openProjectSettings(verb, 'General');
    const same = (shown: ProjectSettings, other: ProjectSettings): boolean => (Object.keys(other) as (keyof ProjectSettings)[]).every((key) => shown[key] === other[key]);
    const notifies = wanted.notifyMe !== undefined || wanted.notifyThreads !== undefined;
    try {
      await observe('the project settings', {
        read: async (): Promise<ProjectSettings> => {
          await this.press(verb, 'General', settings.getByRole('button', { name: 'General', exact: true }));
          const limit = (await settings.getByRole('combobox', { name: 'Sub-sessions at once', exact: true }).innerText({ timeout: TIMEOUTS.wait })).trim();
          const general: ProjectSettings = {
            name: await settings.getByRole('textbox', { name: 'Name', exact: true }).inputValue({ timeout: TIMEOUTS.wait }),
            goal: await settings.getByRole('textbox', { name: 'Description', exact: true }).inputValue({ timeout: TIMEOUTS.wait }),
            threadsAtOnce: limit === 'No limit' ? limit : Number(limit),
          };
          await this.pictureOnce('项目设置的 General 页');
          if (!notifies) return general;
          await this.press(verb, 'Notifications', settings.getByRole('button', { name: 'Notifications', exact: true }));
          return {
            ...general,
            notifyMe: (await settings.getByRole('switch', { name: 'Notify me about this project', exact: true }).getAttribute('aria-checked', { timeout: TIMEOUTS.wait })) === 'true',
            notifyThreads: (await settings.getByRole('combobox', { name: 'Sub-sessions', exact: true }).innerText({ timeout: TIMEOUTS.wait })).trim() as ProjectSettings['notifyThreads'],
          };
        },
        matches: (shown) => same(shown, wanted),
        alternative: control && ((shown) => same(shown, control.against)),
        difference: (shown) => `Project settings show ${JSON.stringify(shown)} instead of ${JSON.stringify(wanted)}.`,
      });
    } finally {
      await this.closeProjectSettings(verb, settings);
    }
  }

  async expectProjects(names: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    const section = this.sidebar().getByRole('region', { name: 'Tower Projects', exact: true });
    await observe('the projects in the sidebar', {
      read: async () => {
        const shown = (await section.locator('.project-name').allInnerTexts()).map((name) => name.trim());
        return shown.length === 0 && !(await section.locator('[data-empty="projects"]').isVisible()) ? undefined : shown;
      },
      matches: (shown) => sameRows(shown, names),
      alternative: control && ((shown) => sameRows(shown, control.against)),
      difference: async (shown) => `The sidebar lists the projects ${JSON.stringify(shown)} instead of ${JSON.stringify(names)}.\n${await this.describe()}`,
    });
  }

  async archiveProject(name: string): Promise<void> {
    const verb = 'archiveProject()';
    await this.chooseInProjectMenu(verb, name, 'Archive');
    await this.wait(`the project ${JSON.stringify(name)} to leave the sidebar`, async () => ((await this.kimiProjectRow(name).count()) === 0 ? true : undefined));
  }

  async deleteProject(name: string, says: ProjectDeletion): Promise<void> {
    const verb = 'deleteProject()';
    await this.chooseInProjectMenu(verb, name, 'Delete');
    const dialog = this.page.getByRole('dialog', { name: `Delete “${name}”?`, exact: true });
    const remove = dialog.getByRole('button', { name: 'Delete Tower Project', exact: true });
    await this.wait('the dialog that says what is deleted', async () => ((await remove.isVisible()) && (await remove.isEnabled()) ? true : undefined));
    const lists = async (title: string): Promise<string[]> =>
      (await dialog.locator('.lists > div').filter({ has: this.page.getByRole('heading', { name: title, exact: true }) }).getByRole('listitem').allInnerTexts()).map((text) => text.replaceAll(/\s+/g, ' ').trim());
    const shown: ProjectDeletion = { deleted: await lists('This is deleted'), stays: await lists('This stays') };
    if (!sameRows(shown.deleted, says.deleted) || !sameRows(shown.stays, says.stays)) {
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel', exact: true }));
      throw new Error(`${verb} read ${JSON.stringify(shown)} in the dialog instead of ${JSON.stringify(says)}, so it cancelled.`);
    }
    await this.pictureDialog('删除项目对话框');
    await this.press(verb, 'Delete Tower Project', remove);
    await this.wait(`the project ${JSON.stringify(name)} to leave the sidebar`, async () => (!(await dialog.isVisible()) && (await this.kimiProjectRow(name).count()) === 0 ? true : undefined));
  }

  private roleRow(place: Locator, name: string): Locator {
    return place.getByRole('button', { name: new RegExp(`^${escaped(name)}, `) });
  }

  private async pickSetting(verb: string, settings: Locator, name: string, option: string): Promise<void> {
    const box = settings.getByRole('combobox', { name, exact: true });
    await this.press(verb, name, box);
    await this.press(verb, option, this.page.getByRole('option', { name: option, exact: true }));
    await this.wait(`${name} to show ${option}`, async () => ((await box.innerText({ timeout: TIMEOUTS.wait })).trim() === option ? true : undefined));
  }

  private async chooseInProjectMenu(verb: string, name: string, item: string): Promise<void> {
    const row = this.kimiProjectRow(name);
    if ((await row.count()) !== 1) throw new Error(`${verb} needs one project named ${JSON.stringify(name)} in the sidebar.\n${await this.describe()}`);
    await row.hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, `the menu of ${name}`, row.getByRole('button', { name: 'More', exact: true }));
    const choice = this.page.getByRole('menuitem', { name: item, exact: true });
    if (item !== 'Tower Project settings') await this.pictureDialog('项目菜单');
    await this.press(verb, item, choice);
  }

  private async openProjectSettings(verb: string, tab: 'General' | 'Sub-sessions' | 'Notifications' | 'Memory' | 'Worktrees'): Promise<Locator> {
    const current = this.sidebar().getByRole('region', { name: 'Tower Projects', exact: true }).locator('.project-row[aria-current="page"] .project-name');
    if ((await current.count()) !== 1) throw new Error(`${verb} needs an open project.\n${await this.describe()}`);
    const name = (await current.innerText({ timeout: TIMEOUTS.wait })).trim();
    await this.chooseInProjectMenu(verb, name, 'Tower Project settings');
    const settings = this.page.getByRole('dialog', { name: `Project settings, ${name}`, exact: true });
    await this.press(verb, tab, settings.getByRole('button', { name: tab, exact: true }));
    return this.page.getByRole('dialog', { name: /^Project settings, / });
  }

  private async closeProjectSettings(verb: string, settings: Locator): Promise<void> {
    await this.press(verb, 'Close', settings.getByRole('button', { name: 'Close', exact: true }));
    await this.wait('the project settings to close', async () => ((await settings.count()) === 0 ? true : undefined));
  }

  private async showProjectDetails(verb: string): Promise<Locator> {
    const panel = await this.showProjectTab(verb, 'Details');
    await this.wait('the Details view', async () => {
      if (await panel.getByRole('region', { name: 'Instructions', exact: true }).isVisible()) return true;
      const back = panel.getByRole('button', { name: 'Back to Details', exact: true });
      if (await back.isVisible()) await this.press(verb, 'Back to Details', back);
      return undefined;
    });
    return panel;
  }

  async forwardToThread(title: string, text: string): Promise<void> {
    const verb = 'forwardToThread()';
    if (!(await this.idle())) throw new Error(`${verb} needs an idle product.\n${await this.describe()}`);
    await this.assertEmptyInput(verb);
    const before = await this.conversationSize();
    await this.press(verb, 'the message input', this.composer());
    const typed = title.split(' ')[0] ?? title;
    await this.page.keyboard.type(`@${typed}`);
    const option = this.page.getByRole('option').and(this.page.locator(SHOWN)).filter({ has: this.page.locator(MENTION_NAME).filter({ hasText: exactly(title) }) });
    try {
      await this.wait(`the @ menu to offer the thread ${JSON.stringify(title)}`, async () => ((await option.count()) === 1 ? true : undefined));
    } catch (cause) {
      const offered = await this.page.getByRole('option').and(this.page.locator(SHOWN)).allTextContents();
      throw new Error(`${verb} typed @${typed}, but the @ menu does not offer the thread ${JSON.stringify(title)}. It offers: ${JSON.stringify(offered)}.`, { cause });
    }
    await this.pictureDialog('@ 菜单');
    await this.press(verb, `${title} in the @ menu`, option);
    await this.wait(`the message input to hold the thread ${JSON.stringify(title)}`, async () => ((await this.composerText()).includes(title) ? true : undefined));
    await this.page.keyboard.type(text);
    await this.enter(`${title} ${text}`, before);
  }

  async queueInThread(title: string, text: string): Promise<void> {
    const verb = 'queueInThread()';
    const view = await this.openThreadView(verb, title);
    if (!(await view.getByRole('button', { name: INTERRUPT }).isVisible())) throw new Error(`${verb} needs the thread ${JSON.stringify(title)} to be working.\n${await this.describe()}`);
    await view.locator('[contenteditable="true"]').first().click({ timeout: TIMEOUTS.wait });
    await this.page.keyboard.type(text);
    await this.page.keyboard.press('ControlOrMeta+Enter');
    await this.wait(`the message ${JSON.stringify(text)} to wait in the thread ${title}`, async () => ((await this.queuedInThread(view, text).count()) === 1 ? true : undefined));
  }

  async commandInThread(title: string, command: string): Promise<void> {
    const verb = 'commandInThread()';
    const view = await this.openThreadView(verb, title);
    const input = view.locator('[contenteditable="true"]').first();
    await input.click({ timeout: TIMEOUTS.wait });
    const [name = '', ...rest] = command.split(' ');
    await this.page.keyboard.type(name);
    const known = view.locator('.slash-item').filter({ has: this.page.locator('.slash-name').filter({ hasText: exactly(name.slice(1)) }) });
    await this.wait(`the menu of the thread ${title} to offer ${name}`, async () => ((await known.count()) === 1 ? true : undefined));
    await this.page.keyboard.type(` ${rest.join(' ')}`);
    await this.page.keyboard.press('Enter');
    await this.wait(`the command ${JSON.stringify(command)} to leave the message box of ${title}`, async () => ((await input.innerText()).trim() === '' ? true : undefined));
  }

  async expectThreadCommands(title: string, names: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    const view = await this.openThreadView('expectThreadCommands()', title);
    await view.locator('[contenteditable="true"]').first().click({ timeout: TIMEOUTS.wait });
    await this.page.keyboard.type('/');
    try {
      await observe(`the commands in the message box of the thread ${title}`, {
        read: async () => (await view.locator('.slash-item:not(.is-skill) .slash-name').allInnerTexts()).map((text) => text.trim()),
        matches: (shown) => sameRows(shown, names),
        alternative: control && ((shown) => sameRows(shown, control.against)),
        difference: async (shown) => `The thread ${JSON.stringify(title)} offers the commands ${JSON.stringify(shown)} instead of ${JSON.stringify(names)}.\n${await this.describe()}`,
      });
      await this.pictureOnce('thread-commands');
    } finally {
      await this.page.keyboard.press('Backspace');
    }
  }

  async sendNowInThread(title: string, text: string): Promise<void> {
    const verb = 'sendNowInThread()';
    const view = await this.openThreadView(verb, title);
    const queued = this.queuedInThread(view, text);
    if ((await queued.count()) !== 1) throw new Error(`${verb} found no waiting message ${JSON.stringify(text)} in the thread ${JSON.stringify(title)}.\n${await this.describe()}`);
    await queued.hover({ timeout: TIMEOUTS.wait });
    await this.press(verb, 'Send now', queued.getByRole('button', { name: 'Send now', exact: true }));
    await this.wait(`the message ${JSON.stringify(text)} to leave the queue`, async () => ((await queued.count()) === 0 ? true : undefined));
  }

  async expectThreadAt(title: string, text: string): Promise<void> {
    const view = this.threadView(title);
    await this.wait(`the thread ${JSON.stringify(title)} to show the message ${JSON.stringify(text)}`, async () =>
      (await view.isVisible()) && (await this.onScreen(view.locator('.thread-view-scroll'), view.getByText(text).first())) ? true : undefined,
    );
  }

  async returnToProjectChat(title: string, text: string): Promise<void> {
    const verb = 'returnToProjectChat()';
    const view = this.threadView(title);
    if (!(await view.isVisible())) throw new Error(`${verb} needs the thread ${JSON.stringify(title)} to be open.\n${await this.describe()}`);
    const message = view.locator('[data-message-id]').filter({ hasText: text });
    if ((await message.count()) === 0) throw new Error(`${verb} found no message from the project chat with ${JSON.stringify(text)} in the thread ${JSON.stringify(title)}.\n${await this.describe()}`);
    await this.press(verb, 'the project chat', message.first().getByRole('button', { name: /^(?:Coordinator|Forwarded from the project chat)$/ }).first());
    await this.wait(`the project chat to show the message ${JSON.stringify(text)}`, async () =>
      (await this.onScreen(this.scroller(), this.conversation().getByText(text).first())) ? true : undefined,
    );
  }

  private queuedInThread(view: Locator, text: string): Locator {
    return view.locator('.q-stack > *').filter({ has: this.page.locator('.q-text').filter({ hasText: exactly(text) }) });
  }

  private async onScreen(area: Locator, item: Locator): Promise<boolean> {
    if ((await item.count()) === 0) return false;
    const [frame, box] = [await area.boundingBox(), await item.boundingBox()];
    return frame !== null && box !== null && box.y < frame.y + frame.height && box.y + box.height > frame.y;
  }

  async openThread(title: string): Promise<void> {
    await this.openThreadView('openThread()', title);
  }

  async expectProjectWorktrees(rows: readonly ProjectWorktreeRow[], control?: Control<readonly ProjectWorktreeRow[]>): Promise<void> {
    const verb = 'expectProjectWorktrees()';
    const settings = await this.openProjectSettings(verb, 'Worktrees');
    const texts = (list: readonly ProjectWorktreeRow[]): string[] => list.map(({ title, status }) => `${title}: ${status}`).toSorted();
    const wanted = texts(rows);
    try {
      await this.wait('the worktrees of the project', async () => ((await settings.getByRole('radiogroup', { name: 'Use worktrees', exact: true }).isVisible()) ? true : undefined));
      await observe('the worktrees of the project', {
        read: async () => {
          const shown: string[] = [];
          for (const row of await settings.locator('.worktree').all()) {
            const title = (await row.locator('.ps-title').innerText({ timeout: TIMEOUTS.wait })).trim();
            shown.push(`${title}: ${(await row.locator('.ps-status').innerText({ timeout: TIMEOUTS.wait })).replaceAll(/\s+/g, ' ').trim()}`);
          }
          return shown.toSorted();
        },
        matches: (shown) => sameRows(shown, wanted),
        alternative: control && ((shown) => sameRows(shown, texts(control.against))),
        difference: async (shown) => `The Worktrees page of the project lists ${JSON.stringify(shown)} instead of ${JSON.stringify(wanted)}.\n${await this.describe()}`,
      });
      await this.pictureDialog('项目设置的 Worktrees 页');
    } finally {
      await this.closeProjectSettings(verb, settings);
    }
  }

  async expectManagedWorktrees(project: string, titles: readonly string[]): Promise<void> {
    const verb = 'expectManagedWorktrees()';
    const settings = await this.openSettings(verb, WORKTREE_SETTINGS);
    try {
      const section = settings.locator('.wtp-project').filter({ has: this.page.getByText(project, { exact: true }) });
      const manage = section.getByRole('button', { name: 'Manage in Tower Project', exact: true });
      await this.wait(`the worktrees of the project ${JSON.stringify(project)}`, async () => ((await manage.isVisible()) ? true : undefined));
      const shown = await section.innerText({ timeout: TIMEOUTS.wait });
      await this.pictureDialog('应用设置的 Worktrees 页');
      const missing = titles.filter((title) => !shown.includes(title));
      if (missing.length > 0) throw new Error(`${verb} did not find ${JSON.stringify(missing)} under the project ${JSON.stringify(project)}; it shows:\n${shown}`);
      const others = (await section.getByRole('button').allTextContents()).map((text) => text.trim()).filter((text) => text !== 'Manage in Tower Project');
      if (others.length > 0) throw new Error(`${verb} found other buttons on worktrees that only the project manages: ${JSON.stringify(others)}.`);
      const deletable = (await settings.locator(WORKTREE_ROW).allTextContents()).filter((row) => titles.some((title) => row.includes(title)));
      if (deletable.length > 0) throw new Error(`${verb} found worktrees of the project among those that can be deleted here: ${JSON.stringify(deletable)}.`);
    } finally {
      await this.closeSettings(verb, settings);
    }
  }

  async markThreadDone(title: string): Promise<void> {
    const verb = 'markThreadDone()';
    await this.chooseInThreadMenu(verb, title, 'Mark done');
    await this.showThreadList(verb);
    await this.wait(`the thread ${JSON.stringify(title)} to be listed as done`, async () => ((await this.listedThreads()).includes(`${title}: done`) ? true : undefined));
  }

  async mergeThreads(titles: readonly string[]): Promise<void> {
    const verb = 'mergeThreads()';
    const option = 'Add to main on this computer';
    const box = this.conversation().locator('.wrap-up-box');
    const plain = box.getByRole('button', { name: option, exact: true });
    await this.wait(`the project chat to offer ${JSON.stringify(option)}`, async () => ((await plain.isVisible()) ? true : undefined));
    if (titles.length > 1) {
      for (const title of titles) await this.press(verb, title, box.locator('.wrap-up-item').filter({ hasText: exactly(title) }));
    }
    const answer = titles.length > 1 ? `${option}: ${titles.join(', ')}` : option;
    await this.press(verb, answer, box.getByRole('button', { name: answer, exact: true, disabled: false }));
    await this.wait('the question to close', async () => ((await box.count()) === 0 ? true : undefined));
    await this.waitIdle();
  }

  async removeProjectWorktree(title: string, files: readonly string[], choice: 'cancel' | 'remove'): Promise<void> {
    const verb = 'removeProjectWorktree()';
    const settings = await this.openProjectSettings(verb, 'Worktrees');
    try {
      const row = settings.locator('.worktree').filter({ has: this.page.locator('.ps-title').filter({ hasText: exactly(title) }) });
      await this.wait(`the worktree of ${JSON.stringify(title)}`, async () => ((await row.count()) === 1 ? true : undefined));
      const menu = row.getByRole('button', { name: 'More', exact: true });
      await this.press(verb, `the menu of ${title}`, menu);
      const remove = this.page.getByRole('menuitem', { name: 'Remove…', exact: true });
      await this.wait('the menu of the worktree', async () => ((await remove.isVisible()) ? true : undefined));
      if (!(await remove.isEnabled())) {
        await this.press(verb, `the menu of ${title}, to close it`, menu);
        throw new Error(`${verb} cannot remove the worktree of ${JSON.stringify(title)}: its thread still uses the folder.`);
      }
      await this.press(verb, 'Remove…', remove);
      const dialog = this.page.getByRole('dialog').filter({ has: this.page.getByText('Remove this worktree?', { exact: true }) }).last();
      await this.answerLoss(verb, dialog, files, choice === 'cancel' ? 'Cancel' : files.length > 0 ? 'Save copies and remove' : 'Remove');
      await this.wait(choice === 'cancel' ? 'the worktree to stay in the list' : 'the worktree to leave the list', async () => ((await row.count()) === (choice === 'cancel' ? 1 : 0) ? true : undefined));
    } finally {
      await this.closeProjectSettings(verb, settings);
    }
  }

  async deleteThread(title: string, files: readonly string[], choice: 'cancel' | 'delete'): Promise<void> {
    const verb = 'deleteThread()';
    await this.chooseInThreadMenu(verb, title, 'Delete');
    await this.answerLoss(verb, this.page.getByRole('dialog', { name: `Delete “${title}”?`, exact: true }), files, choice === 'cancel' ? 'Cancel' : 'Delete');
    await this.showThreadList(verb);
    await this.wait(choice === 'cancel' ? 'the thread to stay in the list' : 'the thread to leave the list', async () => ((await this.listedThreads()).some((row) => row.startsWith(`${title}: `)) === (choice === 'cancel') ? true : undefined));
  }

  async writeSetupScript(text: string): Promise<void> {
    const verb = 'writeSetupScript()';
    const settings = await this.openProjectSettings(verb, 'Worktrees');
    const script = settings.locator('[data-script="setup"]');
    await this.press(verb, 'the setup script', script.getByRole('button', { name: /^(?:Write a setup script|Edit)/ }));
    const dialog = this.page.getByRole('dialog', { name: 'Setup script', exact: true });
    await this.fill(verb, 'Script', dialog.getByRole('textbox', { name: 'Script', exact: true }), text);
    await this.pictureDialog('准备脚本对话框');
    await this.press(verb, 'Save', dialog.getByRole('button', { name: 'Save', exact: true }));
    await this.wait('the setup script to be approved', async () => (!(await dialog.isVisible()) && (await script.getByText('Approved', { exact: true }).isVisible()) ? true : undefined));
    await this.closeProjectSettings(verb, settings);
  }

  async expectSetupScript(status: string, control?: Control<string>): Promise<void> {
    const verb = 'expectSetupScript()';
    const settings = await this.openProjectSettings(verb, 'Worktrees');
    try {
      await observe('the status of the setup script', {
        read: async () => (await settings.locator('[data-script="setup"] .ps-status').innerText({ timeout: TIMEOUTS.wait })).trim(),
        matches: (shown) => shown === status,
        alternative: control && ((shown) => shown === control.against),
        difference: (shown) => `The setup script is shown as ${JSON.stringify(shown)} instead of ${JSON.stringify(status)}.`,
      });
    } finally {
      await this.closeProjectSettings(verb, settings);
    }
  }

  async reviewSetupScript(review: ScriptReview, choice: 'use' | 'keep'): Promise<void> {
    const verb = 'reviewSetupScript()';
    const settings = await this.openProjectSettings(verb, 'Worktrees');
    const script = settings.locator('[data-script="setup"]');
    const open = script.getByRole('button', { name: 'Review change', exact: true });
    try {
      await this.press(verb, 'Review change', open);
      const dialog = this.page.getByRole('dialog', { name: 'Review the setup script', exact: true });
      const changes = dialog.getByRole('table', { name: 'Changes', exact: true });
      await this.wait('the changes of the setup script', async () => ((await changes.isVisible()) ? true : undefined));
      const lines = async (kind: 'del' | 'add'): Promise<string[]> => (await changes.locator(`.line.is-${kind} > span`).allInnerTexts()).map((line) => line.trim());
      const shown = { removed: await lines('del'), added: await lines('add') };
      const said = await dialog.innerText({ timeout: TIMEOUTS.wait });
      await this.pictureDialog('脚本审阅对话框');
      if (!sameRows(shown.removed, review.removed) || !sameRows(shown.added, review.added) || !said.includes(review.changedBy)) {
        await this.page.keyboard.press('Escape');
        await this.wait('the review to close', async () => ((await dialog.count()) === 0 ? true : undefined));
        throw new Error(`${verb} wanted ${JSON.stringify(review)}, but the review says:\n${said}`);
      }
      const answer = choice === 'use' ? 'Use this version' : 'Keep the old one';
      await this.press(verb, answer, dialog.getByRole('button', { name: answer, exact: true }));
      await this.wait('the setup script to be approved', async () => (!(await dialog.isVisible()) && (await script.getByText('Approved', { exact: true }).isVisible()) ? true : undefined));
    } finally {
      await this.closeProjectSettings(verb, settings);
    }
  }

  private async answerLoss(verb: string, dialog: Locator, files: readonly string[], answer: string): Promise<void> {
    const button = dialog.getByRole('button', { name: answer, exact: true });
    const confirm = dialog.getByRole('button', { name: /^(?:Delete|Remove|Save copies and remove)$/ });
    await this.wait('the dialog to say what would be lost', async () => ((await confirm.isVisible()) && (await confirm.isEnabled()) ? true : undefined));
    const shown = (await dialog.locator('.files code').allInnerTexts()).map((file) => file.trim());
    await this.pictureDialog('会丢什么的对话框');
    if (!sameRows(shown.toSorted(), files.toSorted())) {
      await this.press(verb, 'Cancel', dialog.getByRole('button', { name: 'Cancel', exact: true }));
      throw new Error(`${verb} was told about the uncommitted files ${JSON.stringify(shown)} instead of ${JSON.stringify(files)}, so it cancelled.`);
    }
    await this.press(verb, answer, button);
    await this.wait('the dialog to close', async () => ((await dialog.count()) === 0 ? true : undefined));
  }

  private async chooseInThreadMenu(verb: string, title: string, item: string): Promise<void> {
    const view = await this.openThreadView(verb, title);
    await this.press(verb, `the menu of ${title}`, view.locator('.thread-title').getByRole('button', { name: 'More', exact: true }));
    const choice = this.page.getByRole('menuitem', { name: item, exact: true });
    await this.pictureDialog('子会话菜单');
    await this.press(verb, item, choice);
  }

  async takeOverThreadPage(title: string): Promise<void> {
    const verb = 'takeOverThreadPage()';
    const bar = await this.openThreadPage(verb, title);
    const take = bar.getByRole('button', { name: 'Take over', exact: true });
    if (!(await take.isVisible())) throw new Error(`${verb} found that the thread ${JSON.stringify(title)} is not in control of its page: ${JSON.stringify(await bar.innerText({ timeout: TIMEOUTS.wait }))}.`);
    await this.press(verb, 'Take over', take);
    await this.wait('the page to say that the user is in control', async () => ((await bar.getByText('You are in control.', { exact: true }).isVisible()) ? true : undefined));
  }

  async handBackThreadPage(title: string): Promise<void> {
    const verb = 'handBackThreadPage()';
    const bar = await this.openThreadPage(verb, title);
    const back = bar.getByRole('button', { name: 'Hand back', exact: true });
    if (!(await back.isVisible())) throw new Error(`${verb} found that the user is not in control of the page of ${JSON.stringify(title)}: ${JSON.stringify(await bar.innerText({ timeout: TIMEOUTS.wait }))}.`);
    await this.press(verb, 'Hand back', back);
    await this.wait('the user to give up control of the page', async () => ((await back.count()) === 0 ? true : undefined));
  }

  private async openThreadPage(verb: string, title: string): Promise<Locator> {
    await this.showThreadList(verb);
    const row = this.page.locator('.thread-row').filter({ has: this.page.locator('.thread-row-title').filter({ hasText: exactly(title) }) });
    const open = row.getByRole('button', { name: 'Open its browser page', exact: true });
    try {
      await this.wait(`the row of ${JSON.stringify(title)} to offer its browser page`, async () => ((await open.isVisible()) ? true : undefined));
    } catch (cause) {
      throw new Error(`${verb} found no browser page of the thread ${JSON.stringify(title)}.\n${await this.describe()}`, { cause });
    }
    await this.press(verb, 'Open its browser page', open);
    const bar = this.page.locator(`.thread-bar${SHOWN}`).filter({ hasText: title });
    await this.wait(`the page of ${JSON.stringify(title)} to come forward`, async () => ((await bar.isVisible()) ? true : undefined));
    return bar;
  }

  async switchLanguage(language: InterfaceLanguage): Promise<void> {
    const verb = 'switchLanguage()';
    await this.press(verb, 'Settings', this.page.getByRole('button', { name: /^(?:Settings|设置)$/ }).first());
    const settings = this.page.getByRole('dialog', { name: /^(?:Settings|设置)$/ });
    await this.press(verb, 'General', settings.getByRole('tab', { name: /^(?:General|通用)$/ }));
    const choice = settings.locator('.language-row').getByRole('tab', { name: language, exact: true });
    await this.wait('the language setting', async () => ((await choice.isVisible()) ? true : undefined));
    if ((await choice.getAttribute('aria-selected')) === 'true') throw new Error(`${verb} found the interface already in ${language}.`);
    await this.press(verb, language, choice);
    const close = settings.getByRole('button', { name: language === 'English' ? CLOSE_SETTINGS : '关闭 (Esc)', exact: true });
    await this.wait(`the settings to be in ${language}`, async () => ((await close.isVisible()) ? true : undefined));
    await this.press(verb, 'Close', close);
    await this.wait('the settings to close', async () => ((await settings.count()) === 0 ? true : undefined));
  }

  async startChineseProject(name: string): Promise<void> {
    const verb = 'startChineseProject()';
    const projects = this.page.getByRole('region', { name: 'Tower 项目', exact: true });
    const create = projects.getByRole('button', { name: '新建 Tower 项目', exact: true }).first();
    if (!(await create.isVisible())) throw new Error(`${verb} needs the interface in Chinese.\n${await this.describe()}`);
    await this.press(verb, '新建 Tower 项目', create);
    const dialog = this.page.getByRole('dialog', { name: '新建 Tower 项目', exact: true });
    await this.fill(verb, '名称', dialog.getByRole('textbox', { name: '名称', exact: true }), name);
    await this.press(verb, '创建', dialog.getByRole('button', { name: '创建', exact: true }));
    await this.wait('the Chinese welcome message', async () => {
      if (!(await this.page.getByText('我是这个 Tower 项目的协调者').isVisible())) return undefined;
      return (await this.page.getByText('先从哪里开始？', { exact: true }).isVisible()) ? true : undefined;
    });
    await this.press(verb, '详情', this.page.getByRole('button', { name: '详情', exact: true }));
    await this.wait('the panel with the Chinese labels 子会话, 详情 and 角色', async () =>
      (await this.page.getByRole('button', { name: '子会话', exact: true }).isVisible()) && (await this.page.getByRole('button', { name: '详情', exact: true }).isVisible()) && (await this.page.getByRole('region', { name: '角色', exact: true }).isVisible()) ? true : undefined,
    );
  }

  async expectQueuedInThread(title: string, texts: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    const view = await this.openThreadView('expectQueuedInThread()', title);
    await observe(`the messages that wait in the thread ${title}`, {
      read: async () => (await view.locator('.q-stack .q-text').allInnerTexts()).map((text) => text.trim()),
      matches: (shown) => sameRows(shown, texts),
      alternative: control && ((shown) => sameRows(shown, control.against)),
      difference: async (shown) => `The thread ${JSON.stringify(title)} has the messages ${JSON.stringify(shown)} waiting instead of ${JSON.stringify(texts)}.\n${await this.describe()}`,
    });
  }

  private async pictureOnce(name: string): Promise<void> {
    if (this.dialogPictures?.some((picture) => picture.name === name) !== true) await this.pictureDialog(name);
  }

  private async pictureDialog(name: string): Promise<void> {
    if (this.dialogPictures === undefined) return;
    this.dialogPictures.push({ name, png: await this.page.screenshot({ scale: 'css', caret: 'initial', animations: 'disabled', timeout: TIMEOUTS.wait }) });
  }

  private kimiProjectRow(name: string): Locator {
    return this.sidebar().getByRole('region', { name: 'Tower Projects', exact: true }).locator('.project-row').filter({ has: this.page.locator('.project-name').filter({ hasText: exactly(name) }) });
  }

  private async projectIsOpen(name: string): Promise<boolean> {
    return (await this.kimiProjectRow(name).getAttribute('aria-current', { timeout: TIMEOUTS.wait }).catch(() => null)) === 'page' && (await this.composer().isVisible());
  }

  private threadView(title: string): Locator {
    return this.page.locator('[data-thread-view]').and(this.page.getByRole('region', { name: title, exact: true }));
  }

  private expandedThread(): Locator {
    return this.page.locator('[data-thread-view]').filter({ has: this.page.getByRole('button', { name: /^Back to the project chat/ }) });
  }

  private async showProjectTab(verb: string, name: 'Sub-sessions' | 'Details'): Promise<Locator> {
    const panel = this.detailPanel();
    const tab = panel.locator('[aria-pressed]').and(panel.getByRole('button', { name: new RegExp(`^${name}`) }));
    const details = this.page.getByRole('button', { name: 'Details', exact: true });
    await this.wait(`${name} in the panel`, async () => {
      if (!(await tab.isVisible())) {
        if (await details.isVisible()) await this.press(verb, 'Details', details);
        return undefined;
      }
      if ((await tab.getAttribute('aria-pressed')) === 'true') return true;
      await this.press(verb, name, tab);
      return undefined;
    });
    return panel;
  }

  private async showThreadList(verb: string): Promise<void> {
    const panel = await this.showProjectTab(verb, 'Sub-sessions');
    const find = panel.getByRole('textbox', { name: 'Search sub-sessions', exact: true });
    await this.wait('the list of sub-sessions', async () => {
      if (await find.isVisible()) return true;
      const back = panel.getByRole('button', { name: 'Back to sub-sessions', exact: true });
      if (await back.isVisible()) await this.press(verb, 'Back to sub-sessions', back);
      return undefined;
    });
    if ((await find.inputValue({ timeout: TIMEOUTS.wait })) !== '') await find.fill('', { timeout: TIMEOUTS.wait });
    for (const group of ['Working', 'Idle', 'Done']) {
      const head = panel.getByRole('region', { name: group, exact: true }).locator('.thread-group-label');
      const folded = await head.evaluateAll((labels) => labels.length === 1 && labels[0]?.getAttribute('aria-expanded') === 'false');
      if (folded) await this.press(verb, group, head);
    }
  }

  private async listedThreads(): Promise<string[]> {
    const names = await this.page.locator('[data-thread-row]').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label') ?? ''));
    return names.map((name) => {
      const [title = '', status = ''] = name.split(', ');
      return `${title}: ${THREAD_STATUS[status] ?? status}`;
    });
  }

  private async openThreadView(verb: string, title: string): Promise<Locator> {
    const view = this.threadView(title);
    if (!(await view.isVisible())) {
      await this.showThreadList(verb);
      const rows = this.page.locator('[data-thread-row]');
      const at = (await rows.evaluateAll((all) => all.map((row) => row.getAttribute('aria-label') ?? ''))).findIndex((name) => name.startsWith(`${title}, `));
      if (at < 0) throw new Error(`${verb} found no thread ${JSON.stringify(title)}; the list shows ${JSON.stringify(await this.listedThreads())}.\n${await this.describe()}`);
      await this.press(verb, title, rows.nth(at));
    }
    await this.wait(`the thread ${title} to open`, async () => ((await view.locator('[contenteditable="true"]').first().isVisible()) ? true : undefined));
    return view;
  }

  private projectQuestionCard(area: Locator): Locator {
    return area.getByRole('region', { name: 'Question from the agent', exact: true });
  }

  private questionOption(card: Locator, option: string): Locator {
    return card.locator('.pq-option').filter({ has: this.page.getByText(option, { exact: true }) });
  }

  private async projectLines(): Promise<string[]> {
    const texts = await this.conversation().locator(PROJECT_LINE).allInnerTexts();
    return texts.map((text) => text.replaceAll(/\s+/g, ' ').trim());
  }

  private settle(
    label: string,
    evidence: () => Promise<boolean>,
    watched: readonly Pick<Locator, 'allTextContents'>[] = [],
    quiet: (reports: BackgroundReports) => Promise<boolean> = () => this.idle(),
  ): Promise<'found' | 'over'> {
    let settled: string | undefined;
    return this.wait(label, async () => {
      const reports = await this.trackReports();
      if (await evidence()) return 'found';
      if (!(await quiet(reports))) {
        settled = undefined;
        return undefined;
      }
      const shown = (await Promise.all([this.turnItems(), ...watched].map((area) => area.allTextContents()))).flat().join('\n');
      if (settled === shown) return 'over';
      settled = shown;
      return undefined;
    });
  }

  private async wait<T>(label: string, check: () => Promise<T | undefined>): Promise<T> {
    let outcome: { readonly value: T } | { readonly closed: true };
    try {
      outcome = await until(
        label,
        async () => {
          if (this.page.isClosed()) return { closed: true as const };
          const value = await check();
          return value === undefined ? undefined : { value };
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${await this.describe()}`, { cause });
    }
    if ('closed' in outcome) throw new Error(`The page closed while the test waited for ${label}.`);
    return outcome.value;
  }
}
