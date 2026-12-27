import { realpathSync } from 'node:fs';
import { join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import type { TodoItem } from '@moonshot-ai/testkit/model';

import type { Recording } from './replay';
import type { ShutdownResult } from './desktop-shutdown';

export const SURFACES = ['tui', 'acp', 'desktop', 'web'] as const;

export type InteractiveSurface = (typeof SURFACES)[number];

export const ALL_SURFACES = [...SURFACES, 'print'] as const;

export type Surface = (typeof ALL_SURFACES)[number];

export type Platform = 'darwin' | 'linux' | 'win32';

export const VARIANTS = { 'kitty-keyboard': 'tui', regular: 'tui', dom: 'tui', 'bare-editor': 'acp', 'insecure-origin': 'web', webkit: 'web' } as const satisfies Readonly<Record<string, Surface>>;

export type Variant = keyof typeof VARIANTS;

interface VerbSpec {
  readonly on: readonly Surface[];
  readonly absentBecause?: string | Readonly<Partial<Record<Surface, string>>>;
  readonly unavailableOn?: Readonly<Partial<Record<Platform, string>>>;
  readonly checksInterface: boolean;
  readonly bySession?: true;
}

const ONLY_FOR_COMMANDS = 'Only kimi -p is a command that the user types, pipes and scripts in a shell; every other surface is an interface that stays open.';
const NO_INTERFACE_IN_PRINT = 'kimi -p shows no interface: it prints one answer and ends, so the user has only the command line, its output and its exit code.';
const ONLY_IN_A_SHELL = "Only the terminal UI runs inside the user's own shell, so only there does leaving the product hand a terminal back to the user.";
const NO_REASON_OVER_ACP = 'ACP permission options carry only an option id, so an editor cannot send a reason with a rejection.';
const NO_QUEUE_OVER_ACP =
  'ACP has no way to leave a message for the next turn: a second session/prompt is refused while a turn runs (-32600, another turn is already in progress), and _session/steering puts the message into the running turn.';
const NO_SCHEDULED_COMPACTION_OVER_ACP =
  'ACP has no next-turn queue, and /compact there is a prompt that waits until compaction finishes rather than returning as scheduled; packages/acp-server/test/compaction-notices.test.ts covers /compact sent while a turn runs.';
const INPUT_IN_THE_EDITOR = "An editor writes prompts in its own input and keeps its own prompt history; the agent behind ACP never sees the user's input.";
const NO_UNDO_OVER_ACP = '/undo over ACP takes a message out of the conversation, but cannot remove it from the editor or put its text back into the input box.';
const NO_STOP_MARK_OVER_ACP =
  "ACP has no message that marks a turn as stopped: an editor learns it from the cancelled stop reason, which stop() already checks, and a session/load replay carries no trace of it.";
const NO_WINDOW_TO_RESIZE = {
  acp: 'An editor shows the conversation in its own window; the agent behind ACP has no window to resize.',
  desktop: "The Desktop window cannot be made narrower than 900 pixels, so a user cannot give it a phone width, and Playwright can only resize it by running code in Electron's main process.",
};
const NO_BACKGROUNDING_OVER_ACP = 'An editor cannot move a running command to the background over ACP.';
const TASK_LIST_OVER_ACP = 'ACP lists background tasks only in the text reply of the /tasks command, without their output; the driver does not read it yet.';
const NO_ARCHIVE = {
  tui: 'The terminal UI has no archive; a user deletes sessions from /sessions instead.',
  acp: 'ACP has no request to archive a session.',
};
const NO_SESSION_BADGES = {
  tui: 'The terminal UI shows one session at a time; /sessions lists no unread or approval marks.',
  acp: 'An ACP editor keeps its own list of sessions; the agent sends no marks for them.',
};
const NO_TASK_STOP_OVER_ACP = 'An editor cannot stop one background task over ACP; it can only cancel the whole turn.';
const NO_PAGE_TO_RELOAD = {
  tui: 'A terminal shows the CLI itself; there is no page to reload.',
  acp: 'An editor shows the conversation in its own interface; there is no page of the agent to reload.',
  desktop: "Desktop reloads its window only from the Force Reload item of its native View menu, which the driver cannot reach.",
};
const NO_PROJECT_LIST = {
  tui: 'The terminal UI works in the folder it was started in; it has no list of projects.',
  acp: 'An ACP editor opens its own folder; the agent keeps no list of projects for it.',
};
const PROJECTS_ON_THE_WEB = {
  ...NO_PROJECT_LIST,
  desktop: 'Desktop adds a project through the native folder picker; E2E leaves native dialogs to the main process unit tests.',
};
const SESSION_IN_USE_ELSEWHERE = {
  acp: 'kimi acp has no "Session in use" prompt to retry from: it answers session/prompt with an error that names the other process, and the editor decides how to show it.',
};
const NO_READ_ONLY_WINDOW = {
  tui: 'The terminal UI does not mark a session another client took over; it asks again when the user sends the next message.',
  acp: 'kimi acp tells the editor nothing when another client takes the session over; the next session/prompt fails.',
};
const NO_RELOAD_OVER_ACP =
  'ACP has no request to reload a session, and kimi acp does not publish /reload among its commands, so an editor that sends it gets "Unknown ACP command".';
const ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY = {
  desktop: 'These are the keys and window switches of a terminal; the desktop app is driven with its own controls.',
  web: 'These are the keys and window switches of a terminal; the page is driven with its own controls.',
  acp: 'The editor owns the input box and the window, so no key reaches the agent.',
};
const ONLY_THE_TERMINAL_UI_LISTS_MODES = {
  desktop: 'Desktop shows each mode in its own composer control, not in one status line.',
  web: 'The web UI shows each mode in its own composer control, not in one status line.',
  acp: 'The editor draws its own mode picker from the modes ACP reports.',
} as const;

const ONLY_THE_TERMINAL_UI_INITS = {
  acp: 'kimi acp does not publish /init among its commands, so an editor that sends it gets "Unknown ACP command".',
  desktop: 'The Desktop slash menu has no /init, and KAP has no request that generates AGENTS.md.',
  web: 'The Web slash menu has no /init, and KAP has no request that generates AGENTS.md.',
};
const NO_SIDE_QUESTION_OVER_ACP =
  'ACP has no side question: an editor can only send /btw as a prompt, and the agent answers it with "Unknown ACP command: /btw" without asking the model.';
const ONLY_THE_TERMINAL_UI_PASTES_FROM_THE_CLIPBOARD = {
  desktop: 'Desktop reads a pasted image from a browser paste event, which a test can only fake from inside the page; attach() picks the image through the Add menu instead.',
  web: 'Web reads a pasted image from a browser paste event, which a test can only fake from inside the page; attach() picks the image through the Add menu instead.',
  acp: 'An editor reads its own clipboard and sends the image as a content block, which attach() covers.',
};
const NO_NEW_SESSION_KEY = 'The browser keeps these keys for itself, so the product does not offer them on the Web; the terminal UI and an ACP editor have no such keys.';
const PASTES_COVERED_ELSEWHERE = 'editPastedText() and submitPastes() paste into the app window and the page; an ACP editor owns its input.';
const ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY = 'This action presses the keys or uses the mouse of the app window and the page; the terminal UI has its own keys, and an ACP editor owns its input.';
const NO_FILE_PICKER_IN_THE_TERMINAL = 'The terminal UI has no file picker: it attaches only an image pasted from the clipboard, which pasteImage() covers.';
const NO_PLUGINS_OVER_ACP =
  'kimi acp publishes no /plugins command and ACP has no request that installs, turns off or removes a plugin; an editor gets the plugins the user manages in the terminal UI or the app.';
const MCP_AUTHORIZATION_OVER_ACP =
  'kimi acp hands the authorization link of an MCP server to the editor only as text in the title of the authenticate tool call: it opens no browser, and ACP has no request that shows a link or a button to authorize with.';
const PLUGIN_APPS_IN_THE_APP = {
  tui: '/plugins in the terminal UI neither opens the authorization page of a plugin app after the install nor offers Connect for it; the terminal UI authorizes an MCP server only when the model calls its authenticate tool, which authorizeMcp() covers.',
  acp: NO_PLUGINS_OVER_ACP,
};
const ONLY_THE_APP_SHOWS_TURN_CHANGES =
  'Only Desktop and Web put a card of the files a turn changed under its reply; the terminal UI and an ACP editor show each edit on its own tool call and no summary of the turn.';
const ONLY_THE_APP_SHOWS_GIT_CHANGES =
  'Only Desktop and Web have the Changes view of the working tree (Ctrl+Shift+G); the terminal UI and an ACP editor have no view of git changes.';
const NO_ATTACHMENT_LIST = {
  tui: 'The terminal UI has no file picker and no list of attachments: a pasted image is a placeholder in the input text, and only the placeholders the text still holds go with the message.',
  acp: 'An editor builds the prompt itself and sends its attachments in the same session/prompt; the agent never sees an attachment the user adds and takes away before sending.',
};
const NO_GOAL_OVER_ACP =
  'kimi acp does not publish /goal among its commands, and ACP has no request that starts, pauses, resumes or cancels a goal.';
const ONLY_THE_PAGE_IS_BEHIND_A_CONNECTION =
  'Only the Web driver sits between the page and the server, so only there can what the server sends be held back the way a slow connection does.';
const NO_SESSION_LIST =
  'The terminal UI and an ACP editor show one conversation and have no session list to pin it in.';
const ONLY_THE_WEB_UI_HAS_AN_ADDRESS = {
  tui: 'The terminal UI runs in the terminal; there is no address a user opens it at.',
  acp: 'An ACP editor starts the agent over stdio; there is no address a user opens it at.',
  desktop: 'Desktop opens its own window on the server it starts and gives that server a new port on every launch, so restart() already reopens it on another port.',
};
const ONLY_AN_EDITOR_RESUMES = {
  tui: 'The terminal UI shows the conversation it replays itself; there is no editor that keeps it while the agent restarts.',
  desktop: 'Desktop shows the conversation the server replays; there is no editor that keeps it while the agent restarts.',
  web: 'The Web UI shows the conversation the server replays; there is no editor that keeps it while the agent restarts.',
};
const ONLY_THE_TERMINAL_UI_IS_RELAUNCHED_FROM_A_SHELL = {
  acp: 'An ACP editor starts kimi acp itself; the user types no command to reopen a session.',
  desktop: 'Desktop is opened from the system, not from a command the user types with a session ID or --session.',
  web: 'The Web UI reopens a session from its address and session list, not from a command the user types.',
};
const NO_CONTINUE = {
  tui: 'The terminal UI has no way to continue a failed turn; a user sends another message instead.',
  acp: 'ACP has no request to continue a failed turn.',
};
const NO_ADD_DIR = {
  acp: 'ACP has no request that adds a directory to a running session; the agent reads additionalDirectories only from session/new.',
  desktop: 'Desktop has no /add-dir: it adds a directory to the whole project in the project dialog, through the system folder picker that Playwright cannot drive.',
  web: 'The web UI has no /add-dir: it adds a directory to the whole project in the project dialog, which changes every session of the project rather than this one.',
};
const ONLY_THE_APP_HAS_PROJECTS = 'Projects Hub, Project/Overview/Thread side panels, and thread interjection exist only in Desktop and Web.';
const ONLY_THE_APP_SHOWS_SUBAGENTS = {
  tui: 'The terminal UI has no dock of background agents and no view of a sub agent conversation; its /tasks browser lists sub agents with the other tasks and shows their recent activity.',
  acp: 'ACP has no request that lists the background agents or opens the conversation of one.',
};
const ONLY_THE_APP_DRAWS_THE_SWARM_CARD = {
  tui: 'The terminal UI shows Swarm members in an animated progress grid rather than as rows with a status.',
  acp: 'An editor sees AgentSwarm as one tool call without a row per member.',
};
const UI_EXTENSIONS_LIVE_IN_THE_APP = {
  tui: 'UI extensions draw pages and panels in the app window; the terminal UI has no place for them.',
  acp: 'UI extensions draw pages and panels in the app window; an editor over ACP has no place for them.',
};
const ONLY_THE_APP_KEEPS_A_TASK_OPEN = {
  tui: "The terminal UI shows a task's output only in its /tasks dialog, which the user closes before going on with the conversation; nothing stays open beside the conversation or comes back after a restart.",
  acp: 'ACP has no request that opens the output of a background task.',
};
const ONLY_THE_DOCK_HAS_WORK_PILLS = 'Only Desktop and Web show background task pills above the message input; the terminal UI lists tasks elsewhere and an ACP editor draws its own input.';
const NO_PLAN_FEEDBACK_OVER_ACP = 'ACP permission options carry only an option id, so an editor can choose Revise on a plan review but cannot send what to change.';
const NO_REJECT_AND_EXIT_IN_THE_TERMINAL = "Product gap: the terminal UI's plan review offers Approve, Reject and Revise; its Reject keeps plan mode on, and it has no Reject and Exit.";
const ONLY_DESKTOP_HAS_A_TERMINAL_PANEL = {
  tui: 'The terminal UI runs inside a terminal and has no terminal panel; its ! shell mode runs one command into the conversation instead.',
  acp: 'An ACP editor brings its own terminal; ACP has no request that opens a terminal panel in the agent.',
  web: 'The web UI has no terminal panel: it opens a shell only through the Desktop bridge.',
};
const ONLY_THE_TERMINAL_UI_HAS_SHELL_MODE = {
  acp: 'An ACP editor draws its own input box; ACP has no request that runs a user shell command in the conversation.',
  desktop: 'The Desktop message input has no shell mode; the user runs commands in the terminal panel, which stays out of the conversation until quoted.',
  web: 'The web message input has no shell mode and the web UI cannot start a shell.',
};
const ONLY_DESKTOP_HAS_A_BROWSER = 'Only the Desktop app has a built-in browser that agents control, and only its settings have a Browser page that turns that control off.';
const ATTACHMENTS_OPEN_IN_A_TAB = {
  tui: 'The terminal UI has no file picker, so a sent message shows no attachment to press.',
  desktop: 'Desktop hands the attachment to a window outside the app; the page opens it in a tab the driver can read.',
  acp: 'An ACP editor shows the prompt it sent itself.',
};
const ONLY_THE_PAGE_LOSES_ITS_NETWORK = {
  tui: 'The terminal UI runs the engine in its own process, so no network lies between the message input and the turn.',
  desktop: 'Desktop runs its server on the same machine, so losing the network does not come between the window and the turn.',
  acp: 'An ACP editor talks to the agent over stdio, which does not depend on the network.',
};
const NO_SEPARATE_SERVER = {
  tui: 'The terminal UI runs the engine in its own process; stopping it closes the conversation too.',
  acp: 'An ACP editor starts the agent over stdio; stopping the agent closes the connection the editor sends prompts over.',
};
const FEEDBACK_IN_A_DIALOG = {
  tui: 'The driver does not drive the panel the terminal UI opens for /feedback yet.',
  acp: 'ACP has no request that sends feedback; an editor leaves feedback to the agent it starts.',
};
const RATINGS_UNDER_REPLIES = {
  tui: 'The terminal UI has no buttons to rate one reply; it only asks now and then how the whole session went.',
  acp: 'ACP has no request that rates a reply; an editor draws its own conversation.',
};
const ONLY_DESKTOP_STARTS_A_LOCAL_SERVER = {
  tui: 'The terminal UI runs the engine inside kimi itself and starts no local server, so there is no server to fail and no failure page to retry from.',
  acp: 'kimi acp runs the engine inside the process the editor starts and starts no local server, so there is no server to fail and no failure page to retry from.',
  web: 'kimi web is the server: when it cannot start, it prints the error in the terminal and exits before there is a page to show a failure or retry from.',
};
const SIGN_IN_BEFORE_THE_FIRST_MESSAGE = {
  tui: 'Without a model the terminal UI starts in its sign-in state and asks for /login before the user sends anything, so no message waits behind a sign-in.',
  acp: 'Without a model kimi acp answers session/new with authRequired, so the editor signs in before it has a session to send a message to.',
};
const PROVIDERS_IN_SETTINGS = {
  tui: 'The terminal UI adds a provider only from a catalog, its built-in list of known providers or an api.json registry; it has no form where the user types the address and the models of a provider.',
  acp: 'An ACP editor only picks among the models the agent offers; ACP has no request that adds or deletes a provider.',
};

const AT_THE_TERMINAL_CURSOR = {
  absentBecause: {
    acp: INPUT_IN_THE_EDITOR,
    desktop: 'Desktop takes keys, pastes and the mouse in a text field that the browser edits; apps/desktop/tests/renderer/editor covers what the composer adds to it.',
    web: 'Web takes keys, pastes and the mouse in a text field that the browser edits; apps/desktop/tests/renderer/editor covers what the composer adds to it.',
  },
} as const;

const WINDOWS_CONSOLE = {
  absentBecause: ONLY_IN_A_SHELL,
  unavailableOn: { linux: 'This action needs the Windows console.', darwin: 'This action needs the Windows console.' },
} as const;

export const VERBS = {
  pasteWindowsImage: { on: ['tui'], ...WINDOWS_CONSOLE, checksInterface: false },
  expectWindowsConsoleRestored: { on: ['tui'], ...WINDOWS_CONSOLE, checksInterface: true },
  commentOnReply: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: false },
  quoteReply: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: false },
  cancelBusySend: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: true },
  editPastedText: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: false },
  pasteSessionLink: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: false },
  followSessionLink: { on: ['desktop', 'web'], absentBecause: 'This interaction uses the graphical message input and its controls.', checksInterface: false },
  send: { on: SURFACES, checksInterface: false },
  pasteImage: {
    on: ['tui'],
    absentBecause: ONLY_THE_TERMINAL_UI_PASTES_FROM_THE_CLIPBOARD,
    unavailableOn: {
      win32: 'On Windows the terminal UI reads images only through the native clipboard module, and a test cannot stand in for it without taking over the real clipboard.',
    },
    checksInterface: false,
  },
  mention: { on: SURFACES, checksInterface: false },
  attach: { on: ['acp', 'desktop', 'web'], absentBecause: { tui: NO_FILE_PICKER_IN_THE_TERMINAL }, checksInterface: false },
  addAttachment: { on: ['desktop', 'web'], absentBecause: NO_ATTACHMENT_LIST, checksInterface: false },
  removeAttachment: { on: ['desktop', 'web'], absentBecause: NO_ATTACHMENT_LIST, checksInterface: false },
  mentionBy: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  editQueued: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  discardDraft: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  interrupt: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  openSessionList: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  leaveSessionList: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: true },
  approveByClick: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  scrollBack: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: true },
  scrollDown: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: true },
  expectWindowTitle: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: true },
  lookAway: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  lookBack: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: false },
  expectNotifications: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_DRIVEN_THIS_WAY, checksInterface: true },
  queue: { on: ['tui', 'desktop', 'web'], absentBecause: NO_QUEUE_OVER_ACP, checksInterface: false },
  queueSkill: { on: ['tui', 'desktop', 'web'], absentBecause: NO_QUEUE_OVER_ACP, checksInterface: false },
  queueRefused: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  sendSkillWithGoalArmed: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  steer: { on: SURFACES, checksInterface: false },
  steerImage: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_PASTES_FROM_THE_CLIPBOARD, checksInterface: false },
  queueImage: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_PASTES_FROM_THE_CLIPBOARD, checksInterface: false },
  steerQueued: { on: ['tui', 'desktop', 'web'], absentBecause: NO_QUEUE_OVER_ACP, checksInterface: false },
  expectQueued: { on: ['tui', 'desktop', 'web'], absentBecause: NO_QUEUE_OVER_ACP, checksInterface: true },
  background: { on: ['tui', 'desktop', 'web'], absentBecause: NO_BACKGROUNDING_OVER_ACP, checksInterface: false },
  expectTask: { on: ['tui', 'desktop', 'web'], absentBecause: TASK_LIST_OVER_ACP, checksInterface: true },
  openTask: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_KEEPS_A_TASK_OPEN, checksInterface: false },
  expectTaskPanel: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_KEEPS_A_TASK_OPEN, checksInterface: true },
  expectSubagents: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_SUBAGENTS, checksInterface: true },
  setSwarmMode: { on: ['tui', 'desktop', 'web'], absentBecause: { acp: 'ACP has no request that turns Swarm mode on.' }, checksInterface: false },
  expectSwarm: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_DRAWS_THE_SWARM_CARD, checksInterface: true },
  expectPluginPages: { on: ['desktop', 'web'], absentBecause: UI_EXTENSIONS_LIVE_IN_THE_APP, checksInterface: true },
  expectInPluginPage: { on: ['desktop', 'web'], absentBecause: UI_EXTENSIONS_LIVE_IN_THE_APP, checksInterface: true },
  openPluginPage: { on: ['desktop', 'web'], absentBecause: UI_EXTENSIONS_LIVE_IN_THE_APP, checksInterface: false },
  pressInPluginPage: { on: ['desktop', 'web'], absentBecause: UI_EXTENSIONS_LIVE_IN_THE_APP, checksInterface: false },
  expectUiExtensions: { on: ['desktop', 'web'], absentBecause: UI_EXTENSIONS_LIVE_IN_THE_APP, checksInterface: true },
  expectSubagentConversation: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_SUBAGENTS, checksInterface: true },
  expectComposerLayout: { on: ['desktop', 'web'], absentBecause: ONLY_THE_DOCK_HAS_WORK_PILLS, checksInterface: true },
  expectTurnChanges: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_TURN_CHANGES, checksInterface: true },
  expectGitChanges: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  selectChangesScope: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: false },
  expandUnchangedLines: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  expectUnchangedLines: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  startChangesComment: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: false },
  expectChangesComment: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  sendChangesComment: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: false },
  compareChangesWith: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  expectChangesKeptAcrossTabs: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  refreshChanges: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  expectChangesFreshness: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  expectCommitButtonsBesideTree: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  expectChangesLayout: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_SHOWS_GIT_CHANGES, checksInterface: true },
  stopTask: { on: ['tui', 'desktop', 'web'], absentBecause: NO_TASK_STOP_OVER_ACP, checksInterface: false },
  approve: { on: SURFACES, checksInterface: false },
  reject: { on: SURFACES, checksInterface: false },
  rejectWithFeedback: { on: ['tui', 'desktop', 'web'], absentBecause: NO_REASON_OVER_ACP, checksInterface: false },
  expectApproval: { on: SURFACES, checksInterface: true },
  approvePlan: { on: SURFACES, checksInterface: false },
  revisePlan: { on: ['tui', 'desktop', 'web'], absentBecause: NO_PLAN_FEEDBACK_OVER_ACP, checksInterface: false },
  rejectPlanAndExit: { on: ['desktop', 'web', 'acp'], absentBecause: NO_REJECT_AND_EXIT_IN_THE_TERMINAL, checksInterface: false },
  expectPlanReview: { on: SURFACES, checksInterface: true },
  answer: { on: SURFACES, checksInterface: false },
  answerSeveral: { on: SURFACES, checksInterface: false },
  answerEach: { on: SURFACES, checksInterface: false },
  answerOther: { on: SURFACES, checksInterface: false },
  dismissQuestion: { on: SURFACES, checksInterface: false },
  setPermissionMode: { on: SURFACES, checksInterface: false },
  usePermissionShortcut: { on: ['tui'], absentBecause: 'Only the terminal UI opens the permission picker with /auto and /yolo.', checksInterface: true },
  stop: { on: SURFACES, checksInterface: false },
  expectStopped: { on: ['tui', 'desktop', 'web'], absentBecause: NO_STOP_MARK_OVER_ACP, checksInterface: true },
  waitIdle: { on: SURFACES, checksInterface: false },
  expectContextUsage: { on: SURFACES, checksInterface: true },
  expectRetrying: { on: ['tui', 'web', 'acp'], absentBecause: 'Desktop shows the attempt for only about two seconds and has no page sampler that records it, so a test process that stalls that long after sending would miss it and go red; Web reads it from its page samples, the terminal from its output and the editor from its notifications.', checksInterface: true },
  waitForUsageUpdates: { on: ['acp'], absentBecause: 'This action waits for usage updates delivered to an ACP editor.', checksInterface: false },
  listEditorTasks: { on: ['acp'], absentBecause: 'Only the editor receives the /tasks list as an ACP prompt reply.', checksInterface: true },
  expectTool: { on: SURFACES, checksInterface: true },
  expectReply: { on: SURFACES, checksInterface: true },
  expectReplyPicture: { on: ['desktop', 'web'], absentBecause: 'The terminal UI prints the text of a reply without its pictures, and an ACP editor renders the reply itself.', checksInterface: true },
  expectNotice: { on: SURFACES, checksInterface: true },
  expectError: { on: SURFACES, checksInterface: true },
  expectAbsent: { on: SURFACES, checksInterface: false },
  continue: { on: ['desktop', 'web'], absentBecause: NO_CONTINUE, checksInterface: false },
  restart: { on: SURFACES, checksInterface: false, bySession: true },
  restartDuringTurn: { on: SURFACES, checksInterface: false, bySession: true },
  undo: { on: ['tui', 'desktop', 'web'], absentBecause: NO_UNDO_OVER_ACP, checksInterface: false },
  recallPrevious: { on: ['tui', 'desktop', 'web'], absentBecause: INPUT_IN_THE_EDITOR, checksInterface: false },
  recallNext: { on: ['tui'], absentBecause: 'The driver only walks forward through directory-scoped input history in the terminal UI.', checksInterface: false },
  submit: { on: ['tui', 'desktop', 'web'], absentBecause: INPUT_IN_THE_EDITOR, checksInterface: false },
  expectComposer: { on: ['tui', 'desktop', 'web'], absentBecause: INPUT_IN_THE_EDITOR, checksInterface: true },
  typeInComposer: { on: ['tui'], ...AT_THE_TERMINAL_CURSOR, checksInterface: false },
  pressInComposer: { on: ['tui'], ...AT_THE_TERMINAL_CURSOR, checksInterface: false },
  pasteBlock: { on: ['tui'], ...AT_THE_TERMINAL_CURSOR, checksInterface: false },
  selectInComposer: { on: ['tui'], ...AT_THE_TERMINAL_CURSOR, checksInterface: false },
  expectCaret: { on: ['tui'], ...AT_THE_TERMINAL_CURSOR, checksInterface: true },
  reopenOnAnotherPort: { on: ['web'], absentBecause: ONLY_THE_WEB_UI_HAS_AN_ADDRESS, checksInterface: false, bySession: true },
  reconnect: { on: ['acp'], absentBecause: ONLY_AN_EDITOR_RESUMES, checksInterface: false, bySession: true },
  relaunch: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_IS_RELAUNCHED_FROM_A_SHELL, checksInterface: false, bySession: true },
  pinSession: { on: ['desktop', 'web'], absentBecause: NO_SESSION_LIST, checksInterface: false },
  expectPinned: { on: ['desktop', 'web'], absentBecause: NO_SESSION_LIST, checksInterface: true },
  newSession: { on: SURFACES, checksInterface: false },
  renameSession: { on: ['tui'], absentBecause: 'Only the terminal UI sets and reads a session title with /title.', checksInterface: true },
  newWorktreeSession: {
    on: ['tui', 'desktop', 'web'],
    absentBecause: { acp: 'ACP has no request that creates a worktree; an editor can only open a session in a folder that already is one.' },
    checksInterface: false,
  },
  switchWorktree: { on: ['tui'], absentBecause: 'Only the terminal offers /worktree to start a session at an existing checkout.', checksInterface: true },
  sendToBlockedWorktree: { on: ['desktop', 'web'], absentBecause: 'Only window clients hold the first message behind a worktree setup card.', checksInterface: true },
  expectWorktreeWrite: { on: ['desktop', 'web'], absentBecause: 'Only the windows show the absolute target of the pending write during checkout recovery.', checksInterface: true },
  resolveWorktreeFailure: { on: ['desktop', 'web'], absentBecause: 'Only the window clients show checkout failure and recreation cards.', checksInterface: true },
  refreshWorktrees: { on: ['desktop', 'web'], absentBecause: 'Only window clients show checkout disk usage by session in Settings.', checksInterface: true },
  deleteWorktree: {
    on: ['tui', 'desktop', 'web'],
    absentBecause: { acp: 'ACP has no request that deletes a worktree.' },
    checksInterface: true,
  },
  fork: { on: SURFACES, checksInterface: false },
  forkAfter: { on: ['desktop', 'web'], absentBecause: 'The terminal UI and an ACP editor fork a session only as a whole; only the windows have a fork button under each reply.', checksInterface: false },
  deleteSession: { on: SURFACES, checksInterface: false },
  archiveSession: { on: ['desktop', 'web'], absentBecause: NO_ARCHIVE, checksInterface: false },
  undoArchive: { on: ['desktop', 'web'], absentBecause: NO_ARCHIVE, checksInterface: false },
  holdServerMessages: {
    on: ['web'],
    absentBecause: ONLY_THE_PAGE_IS_BEHIND_A_CONNECTION,
    checksInterface: false,
  },
  releaseServerMessages: {
    on: ['web'],
    absentBecause: ONLY_THE_PAGE_IS_BEHIND_A_CONNECTION,
    checksInterface: false,
  },
  restoreSession: { on: ['desktop', 'web'], absentBecause: NO_ARCHIVE, checksInterface: false },
  expectSessions: { on: SURFACES, checksInterface: true },
  expectSessionTarget: { on: ['desktop', 'web'], absentBecause: 'The window exposes the current session and identifies the rendered reply the user selected.', checksInterface: true },
  expectSessionBadge: { on: ['desktop', 'web'], absentBecause: NO_SESSION_BADGES, checksInterface: true },
  removeWorkspace: { on: ['desktop', 'web'], absentBecause: NO_PROJECT_LIST, checksInterface: false },
  renameProject: { on: ['desktop', 'web'], absentBecause: NO_PROJECT_LIST, checksInterface: true },
  setProjectPinned: { on: ['desktop', 'web'], absentBecause: NO_PROJECT_LIST, checksInterface: true },
  importProjectDirectory: { on: ['desktop', 'web'], absentBecause: NO_PROJECT_LIST, checksInterface: true },
  newSessionByKey: { on: ['desktop'], absentBecause: NO_NEW_SESSION_KEY, checksInterface: false },
  switchSessionByKey: { on: ['desktop'], absentBecause: NO_NEW_SESSION_KEY, checksInterface: true },
  renameListedSession: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  setSessionListView: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  expectSessionListView: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  foldProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  expectProjectFolded: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  dragPinnedSession: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  expectPinnedOrder: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  switchPanelTab: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  closePanelTab: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  expectPanelTabs: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  expectOpenFile: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  expandPanel: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  restorePanelByKey: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  searchTreeFile: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  findInConversation: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  sendPasted: { on: ['tui'], absentBecause: PASTES_COVERED_ELSEWHERE, checksInterface: false },
  chooseDraftProject: { on: ['web'], absentBecause: PROJECTS_ON_THE_WEB, checksInterface: true },
  newProject: { on: ['web'], absentBecause: PROJECTS_ON_THE_WEB, checksInterface: false },
  newSessionIn: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  showMoreSessions: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  approveByKey: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  rejectByKey: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  stopByKey: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  answerByKey: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  dropFile: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  submitPastes: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  resendFewerPastes: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: false },
  openSentAttachment: { on: ['web'], absentBecause: ATTACHMENTS_OPEN_IN_A_TAB, checksInterface: true },
  openLinkedFile: { on: ['desktop', 'web'], absentBecause: ONLY_THE_WINDOWS_ARE_DRIVEN_THIS_WAY, checksInterface: true },
  previewTreeFile: { on: ['desktop', 'web'], absentBecause: 'Only the app and Web show a project file tree and preview.', checksInterface: true },
  reopenFilesPanel: { on: ['desktop', 'web'], absentBecause: 'Only the app and Web keep file previews in a side panel.', checksInterface: true },
  sendTreeFile: { on: ['desktop', 'web'], absentBecause: 'Only the app and Web can add a file to chat from the project tree.', checksInterface: false },
  addWorkspace: { on: ['web'], absentBecause: PROJECTS_ON_THE_WEB, checksInterface: false },
  compact: { on: SURFACES, checksInterface: false },
  startCompaction: { on: ['tui', 'desktop', 'web'], absentBecause: NO_QUEUE_OVER_ACP, checksInterface: false },
  compactDuringTurn: { on: ['tui', 'desktop', 'web'], absentBecause: NO_SCHEDULED_COMPACTION_OVER_ACP, checksInterface: false },
  resize: { on: ['tui', 'web'], absentBecause: NO_WINDOW_TO_RESIZE, checksInterface: false },
  reloadPage: { on: ['web'], absentBecause: NO_PAGE_TO_RELOAD, checksInterface: false },
  expectTranscript: { on: SURFACES, checksInterface: true },
  exit: { on: ['tui'], absentBecause: ONLY_IN_A_SHELL, checksInterface: false },
  expectTerminalRestored: { on: ['tui'], absentBecause: ONLY_IN_A_SHELL, checksInterface: true },
  openSession: { on: SURFACES, checksInterface: false },
  openBrokenSession: { on: SURFACES, checksInterface: true },
  searchSession: {
    on: ['tui', 'desktop', 'web'],
    absentBecause: { acp: 'ACP has no search: session/list takes only a folder and a cursor, and the editor filters the list itself.' },
    checksInterface: false,
  },
  reload: { on: ['tui', 'desktop', 'web'], absentBecause: NO_RELOAD_OVER_ACP, checksInterface: false },
  init: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_INITS, checksInterface: false },
  useSkill: { on: SURFACES, checksInterface: false },
  switchModel: { on: SURFACES, checksInterface: false },
  switchModelDuringTurn: { on: SURFACES, checksInterface: false },
  switchModelForSession: { on: ['tui'], absentBecause: 'Only the terminal UI has a separate key (Alt+S) that switches the model without saving it as the default.', checksInterface: true },
  editGlobalInstructions: {
    on: ['desktop', 'web'],
    absentBecause: 'Only Desktop and Web have a settings editor for the global AGENTS.md file.',
    checksInterface: true,
  },
  setSubagentModel: {
    on: ['tui', 'desktop', 'web'],
    absentBecause: 'An ACP editor picks only the model of the session it shows; ACP offers no option for the model subagents use.',
    checksInterface: false,
  },
  setThinkingEffort: { on: SURFACES, checksInterface: false },
  installPlugin: { on: ['tui', 'desktop', 'web'], absentBecause: NO_PLUGINS_OVER_ACP, checksInterface: false },
  setPluginEnabled: { on: ['tui', 'desktop', 'web'], absentBecause: NO_PLUGINS_OVER_ACP, checksInterface: false },
  uninstallPlugin: { on: ['tui', 'desktop', 'web'], absentBecause: NO_PLUGINS_OVER_ACP, checksInterface: false },
  authorizeMcp: { on: ['tui', 'desktop', 'web'], absentBecause: { acp: MCP_AUTHORIZATION_OVER_ACP }, checksInterface: true },
  closeAuthorizationPage: { on: ['desktop', 'web'], absentBecause: PLUGIN_APPS_IN_THE_APP, checksInterface: true },
  connectPluginApp: { on: ['desktop', 'web'], absentBecause: PLUGIN_APPS_IN_THE_APP, checksInterface: true },
  addDir: { on: ['tui'], absentBecause: NO_ADD_DIR, checksInterface: false },
  setBrowserControl: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  setAgentDownloadLimit: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  takeOverBrowser: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  answerUpload: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  expectPageDialog: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: true },
  answerPageDialog: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  closeBrowserTab: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  setSitePermission: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  copyFromLinkedPage: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: true },
  deleteSiteData: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_BROWSER, checksInterface: false },
  runInTerminal: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_TERMINAL_PANEL, checksInterface: false },
  expectTerminal: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_TERMINAL_PANEL, checksInterface: true },
  closeTerminal: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_TERMINAL_PANEL, checksInterface: false },
  quoteTerminalOutput: { on: ['desktop'], absentBecause: ONLY_DESKTOP_HAS_A_TERMINAL_PANEL, checksInterface: false },
  runShell: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_HAS_SHELL_MODE, checksInterface: false },
  expectShellOutput: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_HAS_SHELL_MODE, checksInterface: true },
  setPlanMode: { on: SURFACES, checksInterface: false },
  expectModes: { on: ['tui'], absentBecause: ONLY_THE_TERMINAL_UI_LISTS_MODES, checksInterface: true },
  btw: { on: ['tui', 'desktop', 'web'], absentBecause: NO_SIDE_QUESTION_OVER_ACP, checksInterface: false },
  btwDuringTurn: { on: ['tui', 'desktop', 'web'], absentBecause: NO_SIDE_QUESTION_OVER_ACP, checksInterface: false },
  startGoal: { on: ['tui', 'desktop', 'web'], absentBecause: NO_GOAL_OVER_ACP, checksInterface: false },
  controlGoal: { on: ['tui', 'desktop', 'web'], absentBecause: NO_GOAL_OVER_ACP, checksInterface: false },
  expectGoal: { on: ['tui', 'desktop', 'web'], absentBecause: NO_GOAL_OVER_ACP, checksInterface: true },
  expectTodos: { on: SURFACES, checksInterface: true },
  addProvider: { on: ['desktop', 'web'], absentBecause: PROVIDERS_IN_SETTINGS, checksInterface: false },
  editProvider: { on: ['desktop', 'web'], absentBecause: PROVIDERS_IN_SETTINGS, checksInterface: false },
  deleteProvider: { on: ['desktop', 'web'], absentBecause: PROVIDERS_IN_SETTINGS, checksInterface: false },
  sendWithoutModel: { on: ['desktop', 'web'], absentBecause: PROVIDERS_IN_SETTINGS, checksInterface: true },
  sendWithoutSignIn: { on: ['desktop', 'web'], absentBecause: SIGN_IN_BEFORE_THE_FIRST_MESSAGE, checksInterface: true },
  sendWithoutProject: { on: ['web'], absentBecause: PROJECTS_ON_THE_WEB, checksInterface: true },
  importCliSession: { on: ['desktop'], absentBecause: 'Only Desktop imports CLI sessions from the sidebar.', checksInterface: true },
  sendWhileInUse: { on: ['tui', 'web', 'desktop'], absentBecause: SESSION_IN_USE_ELSEWHERE, checksInterface: true },
  retrySend: { on: ['tui', 'web', 'desktop'], absentBecause: SESSION_IN_USE_ELSEWHERE, checksInterface: false },
  retryStillInUse: { on: ['tui', 'web', 'desktop'], absentBecause: SESSION_IN_USE_ELSEWHERE, checksInterface: true },
  takeOver: { on: ['tui', 'web', 'desktop'], absentBecause: SESSION_IN_USE_ELSEWHERE, checksInterface: true },
  expectTakenOver: { on: ['web', 'desktop'], absentBecause: NO_READ_ONLY_WINDOW, checksInterface: true },
  takeOverHere: { on: ['web', 'desktop'], absentBecause: NO_READ_ONLY_WINDOW, checksInterface: true },
  expectStartupFailure: { on: ['desktop'], absentBecause: ONLY_DESKTOP_STARTS_A_LOCAL_SERVER, checksInterface: true },
  retryConnection: { on: ['desktop'], absentBecause: ONLY_DESKTOP_STARTS_A_LOCAL_SERVER, checksInterface: false },
  stopServer: { on: ['desktop', 'web'], absentBecause: NO_SEPARATE_SERVER, checksInterface: false },
  startServer: { on: ['desktop', 'web'], absentBecause: NO_SEPARATE_SERVER, checksInterface: false },
  steerOffline: { on: ['web'], absentBecause: ONLY_THE_PAGE_LOSES_ITS_NETWORK, checksInterface: true },
  sendWithoutServer: { on: ['desktop', 'web'], absentBecause: NO_SEPARATE_SERVER, checksInterface: true },
  signIn: { on: SURFACES, checksInterface: false },
  signOut: { on: SURFACES, checksInterface: false },
  logOutOfProvider: { on: ['tui'], absentBecause: { desktop: 'Desktop deletes a provider in Settings, with deleteProvider().', web: 'Web deletes a provider in Settings, with deleteProvider().', acp: PROVIDERS_IN_SETTINGS.acp }, checksInterface: false },
  sendFeedback: { on: ['desktop', 'web'], absentBecause: FEEDBACK_IN_A_DIALOG, checksInterface: true },
  rateReply: { on: ['desktop', 'web'], absentBecause: RATINGS_UNDER_REPLIES, checksInterface: true },
  startProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  openProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectThreads: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  sendInThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  answerThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectProjectLine: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  followProjectLine: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  continueThreads: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  addProjectFolder: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectProjectFiles: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  createRole: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectRole: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  changeRoleByPrompt: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectRoleChange: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  writeMemoryNote: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  changeProjectSettings: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectProjectSettings: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectProjects: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  archiveProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  deleteProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  forwardToThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  queueInThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  commandInThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectThreadCommands: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  sendNowInThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectThreadAt: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  returnToProjectChat: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  openThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectProjectWorktrees: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectManagedWorktrees: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  markThreadDone: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  mergeThreads: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  removeProjectWorktree: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  deleteThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  writeSetupScript: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectSetupScript: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  reviewSetupScript: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  takeOverThreadPage: { on: ['desktop'], absentBecause: { web: 'Only the Desktop app has a built-in browser that threads can drive.', tui: ONLY_THE_APP_HAS_PROJECTS, acp: ONLY_THE_APP_HAS_PROJECTS }, checksInterface: true },
  handBackThreadPage: { on: ['desktop'], absentBecause: { web: 'Only the Desktop app has a built-in browser that threads can drive.', tui: ONLY_THE_APP_HAS_PROJECTS, acp: ONLY_THE_APP_HAS_PROJECTS }, checksInterface: true },
  switchLanguage: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  startChineseProject: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  expectQueuedInThread: { on: ['desktop', 'web'], absentBecause: ONLY_THE_APP_HAS_PROJECTS, checksInterface: true },
  typeCommand: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: false },
  pressCtrlC: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: false },
  expectOnTerminal: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: true },
  expectNotOnTerminal: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: false },
  expectStartedProcess: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: false },
  expectExitCode: { on: ['print'], absentBecause: ONLY_FOR_COMMANDS, checksInterface: true },
} as const satisfies Readonly<Record<string, VerbSpec>>;

export type Verb = keyof typeof VERBS;

export const VERB_NAMES = Object.keys(VERBS) as readonly Verb[];

export type SurfacesOf<V extends Verb> = (typeof VERBS)[V]['on'][number];

export function verbSpec(verb: Verb): VerbSpec {
  return VERBS[verb];
}

export function verbOn(verb: Verb, surface: Surface): boolean {
  return verbSpec(verb).on.includes(surface);
}

export function unavailableReason(verb: Verb, platform: string): string | undefined {
  const reasons: Readonly<Partial<Record<string, string>>> = verbSpec(verb).unavailableOn ?? {};
  return reasons[platform];
}

export function absenceReason(verb: Verb, surface: Surface): string {
  if (surface === 'print') return NO_INTERFACE_IN_PRINT;
  const reason = verbSpec(verb).absentBecause;
  return (typeof reason === 'string' ? reason : reason?.[surface]) ?? '';
}

type FileToolName = 'Read' | 'Edit' | 'Write';

export type ToolName = FileToolName | 'Bash' | 'AskUserQuestion' | 'TaskOutput';

export type WaitOutcome = 'finished' | 'interrupted' | 'timed out';

export type ToolStatus = 'done' | 'failed' | 'rejected' | 'running';

interface FileToolExpectation {
  readonly name: FileToolName;
  readonly target: string;
  readonly status: Exclude<ToolStatus, 'running'>;
}

interface QuestionExpectation {
  readonly name: 'AskUserQuestion';
  readonly target: string;
  readonly status: 'done';
}

interface RejectedCommandExpectation {
  readonly name: 'Bash';
  readonly target: string;
  readonly status: 'rejected';
}

interface EndedCommandExpectation {
  readonly name: 'Bash';
  readonly target: string;
  readonly status: 'done' | 'failed';
  readonly output?: string;
}

interface RunningCommandExpectation {
  readonly name: 'Bash';
  readonly target: string;
  readonly status: 'running';
  readonly output: string;
}

interface RunningWaitExpectation {
  readonly name: 'TaskOutput';
  readonly status: 'running';
}

interface EndedWaitExpectation {
  readonly name: 'TaskOutput';
  readonly status: 'done';
  readonly outcome: WaitOutcome;
}

export type WaitExpectation = RunningWaitExpectation | EndedWaitExpectation;

export type TargetedToolExpectation = FileToolExpectation | QuestionExpectation | RejectedCommandExpectation | EndedCommandExpectation | RunningCommandExpectation;

export type ToolExpectation = TargetedToolExpectation | WaitExpectation;

export function waitOutcome(expectation: WaitExpectation): WaitOutcome | undefined {
  return expectation.status === 'done' ? expectation.outcome : undefined;
}

export function wantedOutput(expectation: ToolExpectation): string | undefined {
  return 'output' in expectation ? expectation.output : undefined;
}

export function describeTool(expectation: ToolExpectation): string {
  if (expectation.name === 'TaskOutput') {
    const outcome = waitOutcome(expectation);
    return outcome === undefined ? 'TaskOutput still waiting' : `TaskOutput that ended ${outcome === 'finished' ? 'when a task finished' : outcome}`;
  }
  const output = wantedOutput(expectation);
  const printed = output === undefined ? '' : ` and output ${JSON.stringify(output)}`;
  return `${expectation.name} on ${JSON.stringify(expectation.target)} with status ${expectation.status}${printed}`;
}

const FORK_TITLE = 'Fork: ';
const IMPORTED_TITLE = '[imported] ';

export function firstPromptOf(title: string): string {
  if (title.startsWith(FORK_TITLE)) return firstPromptOf(title.slice(FORK_TITLE.length));
  return title.startsWith(IMPORTED_TITLE) ? title.slice(IMPORTED_TITLE.length) : title;
}

export type SessionListView = 'flat' | 'grouped';

export type SessionBadge = 'working' | 'unread' | 'approval' | 'question' | 'none';

export type TaskStatus = 'running' | 'done' | 'failed' | 'stopped';

export interface TaskExpectation {
  readonly description: string;
  readonly status: TaskStatus;
  readonly output?: string;
}

export interface EditorTask {
  readonly id: string;
  readonly description: string;
}

export interface TaskPanelExpectation {
  readonly description: string;
  readonly output: readonly string[];
}

export interface SubagentExpectation {
  readonly description: string;
  readonly status: TaskStatus;
}

export type SubagentEntry = 'dock' | 'history';

export interface SubagentConversation {
  readonly from: SubagentEntry;
  readonly replies: readonly string[];
}

export type ApprovalToolName = Exclude<ToolName, 'Read' | 'AskUserQuestion' | 'TaskOutput'>;

export const QUESTION_PENDING = 'a question is pending; answer it with answer() or dismissQuestion() first';

export const APPROVAL_PENDING = 'an approval is pending; answer it with approve() or reject() first';

export const PLAN_REVIEW_PENDING = 'a plan review is pending; answer it with approvePlan(), revisePlan() or rejectPlanAndExit() first';

export interface ChangedLines {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface FileChange {
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
}

export type TurnChanges = Readonly<Record<string, FileChange>>;

export type GitFileStatus = 'added' | 'modified' | 'deleted';

export interface GitFileChange extends FileChange {
  readonly status: GitFileStatus;
}

export type GitChanges = Readonly<Record<string, GitFileChange>>;

export type ChangesScope = 'uncommitted' | 'staged' | 'unstaged' | 'branch';

export type ChangesFreshness = 'current' | 'outdated';

export type ChangesCommentLines = string | { readonly from: string; readonly to: string };

export type ChangesBaseAnswer = 'found' | 'not found';

export type ClickBeforeTyping = 'click the input' | 'click the comment' | 'click the comment three times' | 'nudge the comment';
export type ChangesCommentPlace = 'line gone' | { readonly path: string; readonly line: string };

export type ChangesWidth = 'narrow' | 'wide';

export function changedLinesOf({ added, removed }: FileChange): ChangedLines {
  return { added: added ?? [], removed: removed ?? [] };
}

interface CommandOrWriteApproval {
  readonly name: Exclude<ApprovalToolName, 'Edit'>;
  readonly target: string;
  readonly from?: string;
}

interface EditApproval {
  readonly name: 'Edit';
  readonly target: string;
  readonly from?: string;
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
}

export type ApprovalExpectation = CommandOrWriteApproval | EditApproval;

export const APPROVAL_SUBAGENT = 'sub agent · ';

export const LONGEST_SUBAGENT_NAME = 40;

export function wantedChanges(expectation: ApprovalExpectation): ChangedLines {
  return expectation.name === 'Edit' ? { added: expectation.added ?? [], removed: expectation.removed ?? [] } : { added: [], removed: [] };
}

export function wrongSubagent(wanted: string, shown: string | undefined): string {
  return `it does not say that it comes from the sub agent ${JSON.stringify(wanted)}: ${shown === undefined ? 'it names no sub agent' : `it names ${JSON.stringify(shown)}`}`;
}

export function describeApproval(expectation: ApprovalExpectation): string {
  const { added, removed } = wantedChanges(expectation);
  const lines = [...added.map((line) => `+${JSON.stringify(line)}`), ...removed.map((line) => `-${JSON.stringify(line)}`)];
  return `${expectation.name} on ${JSON.stringify(expectation.target)}${lines.length === 0 ? '' : ` changing ${lines.join(' ')}`}`;
}

export function missingChanges(expectation: ApprovalExpectation, shown: ChangedLines): string[] {
  const { added, removed } = wantedChanges(expectation);
  return [
    ...added.filter((line) => !shown.added.includes(line)).map((line) => `${JSON.stringify(line)} as an added line`),
    ...removed.filter((line) => !shown.removed.includes(line)).map((line) => `${JSON.stringify(line)} as a removed line`),
  ];
}

export function describeChanges({ added, removed }: ChangedLines): string {
  const lines = [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
  return lines.length === 0 ? '(no changed lines)' : lines.join('\n');
}

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

export function namesFile(shown: string, target: string, workspace: string): boolean {
  if (shown === target || shown.endsWith(` ${target}`)) return true;
  const roots = [workspace, realpathSync.native(workspace)];
  return roots.some((root) => slashed(shown).endsWith(slashed(join(root, target))));
}

export interface ApproveOptions {
  readonly for: 'session';
}

export type PermissionMode = 'manual' | 'yolo' | 'auto';

export type WindowSize = 'normal' | 'narrow' | 'tall' | 'small';

export type BrowserControl = 'on' | 'off';
export type PageDialogAnswerer = 'agent' | 'user';

export type SitePermissionSetting = 'Ask' | 'Allow' | 'Block';
export type WorktreeRecovery = 'retry' | 'local' | { readonly session: string; readonly branch: string };
export type PlanModeState = 'on' | 'off';

export type SwarmModeState = 'on' | 'off';
export type UiExtensionsState = 'on' | 'off';
export type ReleaseChannel = 'canary' | 'stable';

export type TakeOverAnswer = { readonly refusedBecause: string } | { readonly stopsTasks: readonly string[] } | { readonly keepsTasks: readonly string[] };

export type SessionMode = Exclude<PermissionMode, 'manual'> | 'plan' | 'swarm';

export type SwarmMemberStatus = 'running' | 'finished';
export type GoalAction = 'pause' | 'resume' | 'cancel';
export type GoalControl = 'button' | 'command';
export type GoalState = 'active' | 'paused' | 'blocked' | 'none';

export type TerminalCloseAnswer = 'cancel' | 'terminate';

export type SignInEnding = 'signed-in' | 'declined' | 'cancelled';

export type { TodoItem };

export type TodoStatus = TodoItem['status'];

export function describeTodos(todos: readonly TodoItem[]): string {
  return todos.length === 0 ? 'no to-do list' : `the to-do list ${todos.map(({ title, status }) => `${JSON.stringify(title)} ${status}`).join(', ')}`;
}

export interface ProviderModel {
  readonly id: string;
  readonly contextSize: number;
  readonly displayName?: string;
}

export type ProviderEdit = { readonly displayName: string } | { readonly apiKey: string };

export interface CustomProvider {
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly models: readonly ProviderModel[];
}

export const PERMISSION_MODE_NAMES: Readonly<Record<PermissionMode, string>> = {
  manual: 'Always Ask',
  yolo: 'Ask When Needed',
  auto: 'Never Ask',
};

export type ThreadStatus = 'waiting on you' | 'working' | 'idle' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'queued';

export interface ThreadExpectation {
  readonly title: string;
  readonly status: ThreadStatus;
}

export type ThreadAnswerPlace = 'project chat' | 'thread';

export interface DialogPicture {
  readonly name: string;
  readonly png: Buffer;
}

export interface ProjectFileRow {
  readonly name: string;
  readonly note: string;
}

export interface ProjectRole {
  readonly name: string;
  readonly whenToUse: string;
  readonly instructions: string;
  readonly icon: string;
  readonly colour: string;
}

export interface RoleChange {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

export interface ProjectSettings {
  readonly name?: string;
  readonly goal?: string;
  readonly threadsAtOnce?: number | 'No limit';
  readonly notifyMe?: boolean;
  readonly notifyThreads?: 'When they need you' | 'When they need you or finish' | 'Never';
}

export interface ProjectDeletion {
  readonly deleted: readonly string[];
  readonly stays: readonly string[];
}


export interface ProjectWorktreeRow {
  readonly title: string;
  readonly status: string;
}

export interface ScriptReview {
  readonly changedBy: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
}


export type InterfaceLanguage = 'English' | '简体中文';


export interface Control<T> {
  readonly against: T;
}

export type ComposerKey = 'left' | 'right' | 'up' | 'down' | 'backspace';

export interface CaretExpectation {
  readonly before: string;
  readonly after: string;
  readonly outOfView?: string;
}

export interface CommandEffects {
  readonly newSessions?: number;
  readonly continues?: true;
}

interface VerbSignatures {
  commentOnReply(word: string, comment: string): Promise<void>;
  quoteReply(word: string, text: string): Promise<void>;
  cancelBusySend(): Promise<void>;
  editPastedText(original: string, edited: string, preview: string): Promise<void>;
  pasteSessionLink(title: string, text: string): Promise<void>;
  followSessionLink(title: string): Promise<void>;
  send(text: string): Promise<void>;
  expectWindowsConsoleRestored(): Promise<void>;
  pasteWindowsImage(text: string, width: number, height: number): Promise<void>;
  pasteImage(path: string, text: string): Promise<void>;
  mention(path: string, text: string): Promise<void>;
  mentionBy(typed: string, path: string, text: string): Promise<void>;
  editQueued(text: string, addition: string): Promise<void>;
  discardDraft(draft: string): Promise<void>;
  interrupt(): Promise<void>;
  openSessionList(): Promise<void>;
  leaveSessionList(): Promise<void>;
  approveByClick(): Promise<void>;
  scrollBack(text: string): Promise<void>;
  scrollDown(text: string): Promise<void>;
  expectWindowTitle(title: string): Promise<void>;
  lookAway(): Promise<void>;
  lookBack(): Promise<void>;
  expectNotifications(count: number): Promise<void>;
  attach(path: string, text: string): Promise<void>;
  addAttachment(path: string): Promise<void>;
  removeAttachment(path: string): Promise<void>;
  queue(text: string): Promise<void>;
  queueSkill(name: string, args?: string, entry?: 'picked' | 'typed', file?: string): Promise<void>;
  queueRefused(command: string, notice: string): Promise<void>;
  sendSkillWithGoalArmed(name: string, args?: string): Promise<void>;
  steer(text: string): Promise<void>;
  steerImage(path: string, text: string): Promise<void>;
  queueImage(path: string, text: string): Promise<void>;
  steerQueued(): Promise<void>;
  expectQueued(text: string): Promise<void>;
  background(): Promise<void>;
  expectTask(expectation: TaskExpectation, control?: Control<readonly string[]>): Promise<void>;
  openTask(description: string): Promise<void>;
  expectTaskPanel(expectation: TaskPanelExpectation, control?: Control<readonly string[]>): Promise<void>;
  expectSubagents(agents: readonly SubagentExpectation[], control?: Control<readonly SubagentExpectation[]>): Promise<void>;
  setSwarmMode(state: SwarmModeState): Promise<void>;
  expectSwarm(description: string, members: readonly SwarmMemberStatus[]): Promise<void>;
  expectPluginPages(titles: readonly string[]): Promise<void>;
  expectInPluginPage(text: string): Promise<void>;
  openPluginPage(title: string): Promise<void>;
  pressInPluginPage(button: string): Promise<void>;
  expectUiExtensions(state: UiExtensionsState): Promise<void>;
  expectSubagentConversation(description: string, conversation: SubagentConversation, control?: Control<readonly string[]>): Promise<void>;
  expectComposerLayout(): Promise<void>;
  expectTurnChanges(files: TurnChanges, control?: Control<TurnChanges>): Promise<void>;
  expectGitChanges(files: GitChanges, control?: Control<GitChanges>): Promise<void>;
  selectChangesScope(scope: ChangesScope): Promise<void>;
  expandUnchangedLines(path: string, lines: readonly string[]): Promise<void>;
  expectUnchangedLines(path: string, lines: readonly string[]): Promise<void>;
  startChangesComment(path: string, lines: ChangesCommentLines, text: string): Promise<void>;
  expectChangesComment(text: string, place: ChangesCommentPlace): Promise<void>;
  sendChangesComment(message: string, before?: ClickBeforeTyping): Promise<void>;
  compareChangesWith(ref: string, answer: ChangesBaseAnswer): Promise<void>;
  expectChangesKeptAcrossTabs(path: string): Promise<void>;
  refreshChanges(outcome: ChangesFreshness): Promise<void>;
  expectChangesFreshness(state: ChangesFreshness): Promise<void>;
  expectCommitButtonsBesideTree(subject: string): Promise<void>;
  expectChangesLayout(width: ChangesWidth): Promise<void>;
  stopTask(description: string): Promise<void>;
  approve(options?: ApproveOptions): Promise<void>;
  reject(): Promise<void>;
  rejectWithFeedback(feedback: string): Promise<void>;
  expectApproval(expectation: ApprovalExpectation): Promise<void>;
  approvePlan(approach?: string): Promise<void>;
  revisePlan(feedback: string): Promise<void>;
  rejectPlanAndExit(): Promise<void>;
  expectPlanReview(text: string, control?: Control<readonly string[]>): Promise<void>;
  answer(option: string): Promise<void>;
  answerSeveral(options: readonly string[]): Promise<void>;
  answerEach(options: readonly string[]): Promise<void>;
  answerOther(text: string): Promise<void>;
  dismissQuestion(): Promise<void>;
  setPermissionMode(mode: PermissionMode): Promise<void>;
  usePermissionShortcut(mode: 'auto' | 'yolo', decision: 'confirm' | 'cancel'): Promise<void>;
  stop(): Promise<void>;
  expectStopped(): Promise<void>;
  waitIdle(): Promise<void>;
  waitForUsageUpdates(count: number): Promise<void>;
  expectContextUsage(tokens: number): Promise<void>;
  expectRetrying(attempt: number): Promise<void>;
  listEditorTasks(expected: readonly EditorTask[]): Promise<void>;
  expectTool(expectation: ToolExpectation): Promise<void>;
  expectReply(text: string): Promise<void>;
  expectReplyPicture(alt: string, color: PictureColor): Promise<void>;
  expectNotice(text: string): Promise<void>;
  expectError(text: string): Promise<void>;
  expectAbsent(text: string): Promise<void>;
  continue(): Promise<void>;
  restart(): Promise<void>;
  restartDuringTurn(): Promise<void>;
  undo(prompt?: string): Promise<void>;
  recallPrevious(): Promise<void>;
  recallNext(): Promise<void>;
  submit(text: string): Promise<void>;
  expectComposer(text: string): Promise<void>;
  typeInComposer(text: string): Promise<void>;
  pressInComposer(key: ComposerKey, times?: number): Promise<void>;
  pasteBlock(text: string): Promise<void>;
  selectInComposer(text: string): Promise<void>;
  expectCaret(expectation: CaretExpectation): Promise<void>;
  reopenOnAnotherPort(): Promise<void>;
  reconnect(): Promise<void>;
  relaunch(how: Relaunch): Promise<void>;
  pinSession(): Promise<void>;
  expectPinned(): Promise<void>;
  newSession(): Promise<void>;
  renameSession(title: string): Promise<void>;
  newWorktreeSession(): Promise<void>;
  switchWorktree(name: string): Promise<void>;
  sendToBlockedWorktree(text: string): Promise<void>;
  expectWorktreeWrite(checkout: string, file: string): Promise<void>;
  resolveWorktreeFailure(choice: WorktreeRecovery): Promise<void>;
  refreshWorktrees(sizesMB: Readonly<Record<string, number>>, totalMB: number, open?: string): Promise<void>;
  deleteWorktree(choice: 'keep' | 'delete', uncommittedFiles: number): Promise<void>;
  fork(): Promise<void>;
  forkAfter(reply: string): Promise<void>;
  deleteSession(title: string): Promise<void>;
  archiveSession(title: string): Promise<void>;
  undoArchive(): Promise<void>;
  holdServerMessages(): Promise<void>;
  releaseServerMessages(): Promise<void>;
  restoreSession(title: string): Promise<void>;
  expectSessions(titles: readonly string[], control?: Control<readonly string[]>): Promise<void>;
  expectSessionTarget(reply: string, sessionId: string, replyId?: string): Promise<void>;
  expectSessionBadge(title: string, badge: SessionBadge): Promise<void>;
  removeWorkspace(): Promise<void>;
  renameProject(from: string, to: string): Promise<void>;
  setProjectPinned(name: string, pinned: boolean): Promise<void>;
  importProjectDirectory(directory: string): Promise<void>;
  newSessionByKey(): Promise<void>;
  switchSessionByKey(direction: 'previous' | 'next', title: string): Promise<void>;
  renameListedSession(from: string, to: string): Promise<void>;
  setSessionListView(view: SessionListView): Promise<void>;
  expectSessionListView(view: SessionListView): Promise<void>;
  foldProject(name: string): Promise<void>;
  expectProjectFolded(name: string, folded: boolean): Promise<void>;
  dragPinnedSession(title: string, place: 'above' | 'below', other: string): Promise<void>;
  expectPinnedOrder(titles: readonly string[]): Promise<void>;
  switchPanelTab(title: string, line: string): Promise<void>;
  closePanelTab(title: string): Promise<void>;
  expectPanelTabs(titles: readonly string[], active?: string): Promise<void>;
  expectOpenFile(line: string): Promise<void>;
  expandPanel(): Promise<void>;
  restorePanelByKey(): Promise<void>;
  searchTreeFile(query: string, path: string, line: string): Promise<void>;
  findInConversation(query: string, matches: readonly string[]): Promise<void>;
  sendPasted(pasted: string, question: string): Promise<void>;
  chooseDraftProject(project: string): Promise<void>;
  newProject(folder: string, ...more: readonly string[]): Promise<void>;
  newSessionIn(project: string): Promise<void>;
  showMoreSessions(project: string): Promise<void>;
  approveByKey(options?: ApproveOptions): Promise<void>;
  rejectByKey(): Promise<void>;
  stopByKey(): Promise<void>;
  answerByKey(options: readonly string[]): Promise<void>;
  dropFile(path: string, text: string): Promise<void>;
  submitPastes(text: string, times: number): Promise<void>;
  resendFewerPastes(kept: number): Promise<void>;
  openSentAttachment(name: string, line: string): Promise<void>;
  openLinkedFile(link: string, line: string): Promise<void>;
  previewTreeFile(path: string, line: string, switchTo?: string): Promise<void>;
  reopenFilesPanel(line: string): Promise<void>;
  sendTreeFile(path: string, text: string): Promise<void>;
  addWorkspace(): Promise<void>;
  compact(instruction?: string): Promise<void>;
  startCompaction(): Promise<void>;
  compactDuringTurn(instruction?: string): Promise<void>;
  resize(size: WindowSize): Promise<void>;
  reloadPage(): Promise<void>;
  expectTranscript(text: string, expectedCount?: 0 | 1): Promise<void>;
  exit(): Promise<void>;
  expectTerminalRestored(): Promise<void>;
  openSession(title: string): Promise<void>;
  openBrokenSession(title: string, problem: string): Promise<void>;
  searchSession(query: string, title: string, open?: 'click' | 'keyboard', firstPrompt?: string): Promise<void>;
  reload(): Promise<void>;
  init(): Promise<void>;
  useSkill(name: string, args?: string): Promise<void>;
  switchModel(name: string): Promise<void>;
  switchModelDuringTurn(name: string): Promise<void>;
  switchModelForSession(name: string): Promise<void>;
  editGlobalInstructions(previous: string, draft: string, action: 'save' | 'discard'): Promise<void>;
  setSubagentModel(name: string): Promise<void>;
  setThinkingEffort(effort: string): Promise<void>;
  installPlugin(name: string, options?: InstallPluginOptions): Promise<void>;
  setPluginEnabled(name: string, enabled: boolean): Promise<void>;
  uninstallPlugin(name: string): Promise<void>;
  authorizeMcp(server: string): Promise<void>;
  closeAuthorizationPage(app: string): Promise<void>;
  connectPluginApp(plugin: string, app: string): Promise<void>;
  addDir(path: string): Promise<void>;
  setBrowserControl(state: BrowserControl): Promise<void>;
  setAgentDownloadLimit(limit: '100 MB' | '500 MB' | '1.0 GB' | '5.0 GB' | 'No limit'): Promise<void>;
  takeOverBrowser(): Promise<void>;
  answerUpload(choice: 'allow' | 'deny', file: string): Promise<void>;
  expectPageDialog(message: string, answerer: PageDialogAnswerer): Promise<void>;
  answerPageDialog(message: string, button: string): Promise<void>;
  closeBrowserTab(title: string): Promise<void>;
  setSitePermission(permission: string, setting: SitePermissionSetting): Promise<void>;
  copyFromLinkedPage(link: string, button: string, copied: string): Promise<void>;
  deleteSiteData(): Promise<void>;
  runInTerminal(command: string): Promise<void>;
  expectTerminal(line: string): Promise<void>;
  runShell(command: string): Promise<void>;
  expectShellOutput(command: string, line: string): Promise<void>;
  closeTerminal(answer?: TerminalCloseAnswer): Promise<void>;
  quoteTerminalOutput(line: string, text: string): Promise<void>;
  setPlanMode(state: PlanModeState): Promise<void>;
  expectModes(modes: readonly SessionMode[]): Promise<void>;
  btw(question: string, reply: string): Promise<void>;
  btwDuringTurn(question: string, reply: string): Promise<void>;
  startGoal(objective: string, by?: GoalControl): Promise<void>;
  controlGoal(action: GoalAction, by?: GoalControl): Promise<void>;
  expectGoal(state: GoalState): Promise<void>;
  expectTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void>;
  addProvider(provider: CustomProvider): Promise<void>;
  editProvider(name: string, change: ProviderEdit): Promise<void>;
  deleteProvider(name: string): Promise<void>;
  sendWithoutModel(text: string): Promise<void>;
  sendWithoutSignIn(text: string): Promise<void>;
  sendWithoutProject(text: string): Promise<void>;
  importCliSession(title: string): Promise<void>;
  sendWhileInUse(text: string, holder: string): Promise<void>;
  retrySend(): Promise<void>;
  retryStillInUse(): Promise<void>;
  takeOver(answer?: TakeOverAnswer): Promise<void>;
  expectTakenOver(owner: string, draft: string): Promise<void>;
  takeOverHere(): Promise<void>;
  expectStartupFailure(reason: string): Promise<void>;
  retryConnection(): Promise<void>;
  stopServer(): Promise<void>;
  startServer(): Promise<void>;
  steerOffline(text: string, attachment?: string): Promise<void>;
  sendWithoutServer(text: string): Promise<void>;
  signIn(ending?: SignInEnding): Promise<void>;
  signOut(): Promise<void>;
  logOutOfProvider(name: string): Promise<void>;
  sendFeedback(text: string, options?: FeedbackOptions): Promise<void>;
  rateReply(reply: string, rating: ReplyRating, feedback?: ReplyFeedback): Promise<void>;
  startProject(name: string): Promise<void>;
  openProject(name: string): Promise<void>;
  expectThreads(threads: readonly ThreadExpectation[], control?: Control<readonly ThreadExpectation[]>): Promise<void>;
  sendInThread(title: string, text: string, reply: string): Promise<void>;
  answerThread(title: string, option: string, from: ThreadAnswerPlace): Promise<void>;
  expectProjectLine(text: string, control?: Control<string>): Promise<void>;
  followProjectLine(text: string, thread: string): Promise<void>;
  continueThreads(): Promise<void>;
  expectQueuedInThread(title: string, texts: readonly string[], control?: Control<readonly string[]>): Promise<void>;
  switchLanguage(language: InterfaceLanguage): Promise<void>;
  startChineseProject(name: string): Promise<void>;
  takeOverThreadPage(title: string): Promise<void>;
  handBackThreadPage(title: string): Promise<void>;
  openThread(title: string): Promise<void>;
  expectProjectWorktrees(rows: readonly ProjectWorktreeRow[], control?: Control<readonly ProjectWorktreeRow[]>): Promise<void>;
  expectManagedWorktrees(project: string, titles: readonly string[]): Promise<void>;
  markThreadDone(title: string): Promise<void>;
  mergeThreads(titles: readonly string[]): Promise<void>;
  removeProjectWorktree(title: string, files: readonly string[], choice: 'cancel' | 'remove'): Promise<void>;
  deleteThread(title: string, files: readonly string[], choice: 'cancel' | 'delete'): Promise<void>;
  writeSetupScript(text: string): Promise<void>;
  expectSetupScript(status: string, control?: Control<string>): Promise<void>;
  reviewSetupScript(review: ScriptReview, choice: 'use' | 'keep'): Promise<void>;
  forwardToThread(title: string, text: string): Promise<void>;
  queueInThread(title: string, text: string): Promise<void>;
  commandInThread(title: string, command: string): Promise<void>;
  expectThreadCommands(title: string, names: readonly string[], control?: Control<readonly string[]>): Promise<void>;
  sendNowInThread(title: string, text: string): Promise<void>;
  expectThreadAt(title: string, text: string): Promise<void>;
  returnToProjectChat(title: string, text: string): Promise<void>;
  addProjectFolder(folder: string): Promise<void>;
  expectProjectFiles(files: readonly ProjectFileRow[], control?: Control<readonly ProjectFileRow[]>): Promise<void>;
  createRole(role: ProjectRole): Promise<void>;
  expectRole(role: ProjectRole, control?: Control<ProjectRole>): Promise<void>;
  changeRoleByPrompt(name: string, text: string): Promise<void>;
  expectRoleChange(role: string, change: RoleChange, control?: Control<RoleChange>): Promise<void>;
  writeMemoryNote(file: string, text: string): Promise<void>;
  changeProjectSettings(settings: ProjectSettings): Promise<void>;
  expectProjectSettings(settings: ProjectSettings, control?: Control<ProjectSettings>): Promise<void>;
  expectProjects(names: readonly string[], control?: Control<readonly string[]>): Promise<void>;
  archiveProject(name: string): Promise<void>;
  deleteProject(name: string, says: ProjectDeletion): Promise<void>;
  typeCommand(line: string, effects?: CommandEffects): Promise<void>;
  pressCtrlC(): Promise<void>;
  expectOnTerminal(text: string): Promise<void>;
  expectNotOnTerminal(text: string): Promise<void>;
  expectStartedProcess(text: string): Promise<void>;
  expectExitCode(code: number): Promise<void>;
}

export type Actions = { readonly [Name in Verb]: VerbSignatures[Name] };

export type ProductOn<S extends Surface> = { readonly [Name in Verb as [S] extends [SurfacesOf<Name>] ? Name : never]: VerbSignatures[Name] };

export type Product = ProductOn<InteractiveSurface>;

const SHARED_CLIENT_VERBS = [
  'send',
  'queue',
  'expectApproval',
  'approve',
  'reject',
  'stop',
  'expectStopped',
  'waitIdle',
  'expectTool',
  'expectReply',
  'expectTranscript',
  'restoreSession',
] as const satisfies readonly Verb[];

export const SECOND_CLIENT_VERBS = [...SHARED_CLIENT_VERBS, 'archiveSession', 'expectPinnedOrder'] as const satisfies readonly Verb[];

export type SecondClientVerb = (typeof SECOND_CLIENT_VERBS)[number];

export type SecondClient = Pick<Actions, SecondClientVerb>;

export const SECOND_TERMINAL_VERBS = [...SHARED_CLIENT_VERBS, 'exit', 'newSession', 'openSession', 'sendWhileInUse', 'retryStillInUse', 'takeOver'] as const satisfies readonly Verb[];

export type SecondTerminalVerb = (typeof SECOND_TERMINAL_VERBS)[number];

export type SecondTerminal = Pick<Actions, SecondTerminalVerb>;

export interface SecondClientDriver extends SecondClient {
  frame(): Promise<Frame>;
  describe(): Promise<string>;
  close(): Promise<void>;
}

export type PictureColor = readonly [red: number, green: number, blue: number];

export interface InstallPluginOptions {
  readonly grants?: readonly string[];
  readonly asksToAuthorize?: string;
}

export type Diagnostic = { readonly name: string; readonly body: string } | { readonly name: string; readonly path: string };

export class UnexpectedTranscriptText extends Error {
  readonly text: string;
  readonly count: number;

  constructor(text: string, count: number, details: string) {
    super(`expectTranscript() expected no occurrences of ${JSON.stringify(text)}, found ${count}.\n${details}`);
    this.text = text;
    this.count = count;
  }
}

export class StartupFailure extends Error {
  readonly diagnostics: readonly Diagnostic[];
  readonly recordings: readonly Recording[];

  constructor(cause: unknown, diagnostics: readonly Diagnostic[], message = cause instanceof Error ? cause.message : String(cause), recordings: readonly Recording[] = []) {
    super(message, { cause });
    this.diagnostics = diagnostics;
    this.recordings = recordings;
  }
}

export type Frame = { readonly kind: 'image'; readonly png: Buffer } | { readonly kind: 'text'; readonly text: string };

type SessionVerb = { [Name in Verb]: (typeof VERBS)[Name] extends { readonly bySession: true } ? Name : never }[Verb];

export interface SessionPick {
  readonly pick: string;
  readonly model?: string;
  readonly firstPrompt?: string;
}

export type Relaunch = 'printed-resume-command' | SessionPick;

export interface ReopenState {
  readonly sessionId?: string;
  readonly resumeCommand?: readonly string[];
  readonly port?: string;
  readonly size?: WindowSize;
  readonly models?: readonly string[];
}

export interface Reopen {
  readonly launch: number;
  readonly lastPrompt: string | undefined;
  readonly state: ReopenState;
  readonly anotherPort?: true;
  readonly resume?: true;
  readonly relaunch?: Relaunch;
}

export interface SurfaceControls {
  readonly processExit?: Promise<number>;
  idle(): Promise<boolean>;
  reopenState(): ReopenState;
  frame(): Promise<Frame>;
  keepDialogPictures?(): void;
  takeDialogPictures?(): readonly DialogPicture[];
  close(): Promise<void>;
  quitDuringTurn(): Promise<void>;
  finishShutdown?(): Promise<ShutdownResult | undefined>;
  kill(): Promise<void>;
  processId(): number | undefined;
  networkViolations(): Promise<readonly string[]>;
  diagnostics(): Promise<readonly Diagnostic[]>;
  openSecondClient?(): Promise<SecondClientDriver>;
  mark(label: string): Promise<void>;
  recordings(): Promise<readonly Recording[]>;
}

export type DriverActionsOn<S extends Surface> = Omit<ProductOn<S>, SessionVerb>;

export type SurfaceDriver<S extends Surface> = DriverActionsOn<S> & SurfaceControls;

export interface EditorMcpServer {
  readonly name: string;
  readonly url: string;
}

export interface FeedbackOptions {
  readonly conversation?: boolean;
  readonly media?: readonly string[];
  readonly diagnostics?: boolean;
  readonly closeEarlierReceipts?: true;
}

export type ReplyRating = 'up' | 'down' | 'none';

export type ReplyFeedbackReason = 'incorrect' | 'missed_instructions' | 'off_topic' | 'lost_context' | 'slow' | 'other';

export interface ReplyFeedback {
  readonly reasons: readonly ReplyFeedbackReason[];
  readonly text?: string;
  readonly conversation?: boolean;
  readonly closeEarlierReceipts?: true;
}

export interface KimiSignIn {
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly state: 'pending' | 'approved' | 'denied' | 'signed-in';
}

export interface KimiAccount {
  readonly baseUrl: string;
  readonly oauthHost: string;
  readonly modelName: string;
  readonly modelDisplayName: string;
  readonly nickname: string;
  readonly only: boolean;
  signIns(): readonly KimiSignIn[];
}

export interface SurfaceLaunch {
  readonly home: TestHome;
  readonly kimiAccount?: KimiAccount;
  readonly workspaceTrust?: 'trust' | 'exit';
  readonly args?: readonly string[];
  readonly reopen?: Reopen;
  readonly variant?: Variant;
  readonly editorMcpServers?: readonly EditorMcpServer[];
  readonly mcpAuthorization?: true;
  readonly terminalLagMs?: number;
  readonly sessionLoadLagMs?: number;
  readonly serverMessageGapMs?: number;
  readonly serverMessagesCanBeHeld?: boolean;
  readonly configuredModel?: string;
  readonly serverToken?: 'typed' | 'corrected';
  readonly kimiCliMigration?: 'with-sessions';
  readonly withoutProject?: true;
  readonly serverFolderTaken?: true;
  readonly releaseChannel?: ReleaseChannel;
  readonly secondTerminal?: true;
  readonly windowsConsole?: true;
  readonly windowsClipboard?: string;
  readonly localPages?: true;
}
