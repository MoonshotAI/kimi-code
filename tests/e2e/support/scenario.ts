import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  childProcessTree,
  contentDigest,
  createGitRepository,
  createTestHome,
  gate,
  directoryChanges,
  installCorpus,
  installKimiCliSession,
  installNewerReleaseSession,
  installedCorpusText,
  type KimiCliSession,
  latestRichCorpus,
  recipeOf,
  releasedCorpus,
  RELEASED_ANSWER,
  RELEASED_PROMPT,
  NEWER_RELEASE_SESSION_PROBLEM,
  RICH_CONTINUE_ANSWER,
  RICH_CONTINUE_PROMPT,
  RICH_FINAL_ANSWER,
  TOOL_INTERACTIVE_LAST_ANSWER,
  mergeKimiConfig,
  productRecords,
  snapshotDirectory,
  stopLeftoverProcesses,
  stallLogs,
  startFakeMcpHttpServer,
  startBrowserSite,
  fakeMcpServer,
  type BrowserSite,
  writeKimiConfig,
  writeMcpConfig,
  type DirectorySnapshot,
  type FakeMcpHttpRequest,
  type FakeMcpHttpResponse,
  type FakeMcpHttpServer,
  type FakeMcpTool,
  type Gate,
  type KimiConfig,
  type KimiConfigFileFormat,
  type McpConfigEntry,
  type ProcessEntry,
  runGit,
  type TestHome,
  TIMEOUTS,
  until,
  WaitTimeoutError,
  watchDisk,
  type DiskWatch,
} from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, historyFeatures, startFakeModel, type BuiltInLaneName, type FakeModel, type FakeProviderOptions, type RequestFacts } from '@moonshot-ai/testkit/model';
import { OFFICIAL_CONFIGS, startKimiServices, type KimiServices, type KimiServicesOptions, type ManagedModel } from '@moonshot-ai/testkit/services';
import { expect, test as base, type TestInfo } from '@playwright/test';

import { startAcp } from '../surfaces/acp';
import { startDesktop } from '../surfaces/desktop';
import { clockFileOf, cronClockFileOf, userBinOf } from '../surfaces/environment';
import { hostedClipboard } from '../surfaces/clipboard';
import { startPrint } from '../surfaces/print';
import { startTui } from '../surfaces/tui';
import { startWeb, WebPageCheckFailure, type DesktopServer } from '../surfaces/web';
import { checkBrowserToolResults } from './browser';
import { Diagnostics } from './diagnostics';
import { COMMON_MODELS, scenarioModels, scenarioProvider, scenarioWindow, type CommonKimiModel, type ScenarioModels } from './kimi-models';
import { FirstSendObserver } from './first-send';
import { attachMetric } from './metrics';
import { installLongSession, type LongSession } from './long-session';
import { checkPastedImages, pastesByRequest, type PastedImage } from './pasted-image';
import type { DesktopShutdown } from './desktop-shutdown';
import { IDLE_SHELLS_LEFT, WindowsDesktop, WINDOWS_CLEANUP } from './windows-desktop';
import { HeldCommand, type HeldExit } from './held-command';
import { CLEANUP_ERROR, CLOSING_TITLE, DEFINED_AT, EXCLUSIONS, fullRequests, plainValue, RECORD_DATA, requestSummaries, scenarioLocation, SELF_TEST, type ActionCall, type CheckSource, type ClosingChecks, type DiskChange, type RecordData, type SelfTestTarget, type SourceLocation, type StepRequests } from './record-data';
import { keepsRecordings, PRODUCT_LOG, recordMode, type Recording, type RecordingStart } from './replay';
import { reopenedProblem, saidIn, type ShownConversation } from './shown-turns';
import { REBUILD_COVERAGE, rebuildCoverage, uncomparedRebuilds, type Rebuild } from './rebuilds';
import { CLOCK_TITLE, CONFIG_TITLE, DISK_TITLES, FREE_SERVER_FOLDER_TITLE, GIT_TITLE, IDLE_SESSIONS_RELEASED_TITLE, MCP_TITLES, SECOND_CLIENT_PREFIX, SECOND_CLIENT_TITLE, SECOND_TERMINAL_PREFIX, SECOND_TERMINAL_TITLE, SESSION_IN_USE_TITLE, STEP_TITLES } from './steps';
import {
  type FeedbackOptions,
  absenceReason,
  ALL_SURFACES,
  changedLinesOf,
  LONGEST_SUBAGENT_NAME,
  SECOND_CLIENT_VERBS,
  SECOND_TERMINAL_VERBS,
  StartupFailure,
  SURFACES,
  unavailableReason,
  VARIANTS,
  VERB_NAMES,
  verbOn,
  verbSpec,
  wantedChanges,
  wantedOutput,
  type Actions,
  type CommandEffects,
  type Platform,
  type Variant,
  type ApprovalExpectation,
  type Diagnostic,
  type Frame,
  type InteractiveSurface,
  type ProductOn,
  type Relaunch,
  type Reopen,
  type RestartOptions,
  type Surface,
  type SubagentConversation,
  type SubagentExpectation,
  type TaskPanelExpectation,
  type SecondClient,
  type SecondClientDriver,
  type SecondTerminal,
  type SurfaceDriver,
  type EditorMcpServer,
  type FileChange,
  type GitChanges,
  type ReleaseChannel,
  type SurfaceLaunch,
  type SurfacesOf,
  type ToolExpectation,
  type TodoItem,
  type TurnChanges,
  type Verb,
} from './verbs';

export { OUTLIVES_THE_TERMINAL } from './outliving-command';
export { DIRECT_TERMINAL_WRITE } from './direct-terminal-write';
export { referencedSession } from './session-reference';
import { reportedContext } from './context-usage';
export { COMMON_MODELS, MODEL_WITHOUT_TOOL_LOADING, type ScenarioModels } from './kimi-models';
export { reportedContext };
export { feedbackArchive } from './feedback-archive';
export { occupyImportedSession } from './imported-session';
export { editSavedSession } from './saved-session';
export { busyTerminal, desktopTakenOver, HELD_CLOSE, holdNextClose, ON_DESKTOP, ON_WEB, TERMINAL_AND_WEB, webTakenOver } from './takeover';
export { expect };
export { expectCompactionChain, expectSummary, expectTrailingStub } from './compaction-cache';
export { expectPredictionsKeepThePrefix } from './prompt-prediction';
export { usableTools } from './usable-tools';
export { approveRepositoryEdit } from './repository-edits';
export { ACCOUNT_FLASH, ACCOUNT_PRO } from './account-models';
export { deviceHeaderNames, KIMI, PROTOCOLS, RESPONSES, type ProtocolCase } from './protocols';
export type { SecondTerminal };

export { mp4Video, solidPng } from '@moonshot-ai/testkit/fixtures';
export { TIMEOUTS };
export { offersPluginSkill, publishPlugin, RELEASE_BOARD, RELEASE_BOARD_GRANTS, type MarketplacePlugin } from './plugins';
export const localPageUrl = (path: string): string => pathToFileURL(path).href;

export { BROWSER_PERMISSION, browse, browserTab, browserElement, browserDialog, lastBrowserText, openBrowserPage, showsBrowserPage, uploadBrowserFile } from './browser';

export interface SurfaceOptions {
  surface: Surface | undefined;
  variant: Variant | undefined;
  kimiModel: CommonKimiModel | undefined;
}

const COMPACTION_REQUEST = 'Create a handoff summary for the';

export type ScenarioProvider = Pick<FakeProviderOptions, 'type' | 'modelName' | 'capabilities' | 'maxContextSize' | 'supportEfforts' | 'defaultEffort'>;

export interface ScenarioMcpServer {
  readonly tools: readonly FakeMcpTool[];
  readonly transport?: 'stdio';
  readonly outlivesItsInput?: true;
  readonly oauth?: true;
  readonly startupDelayMs?: number;
  readonly neverReady?: true;
  readonly deferred?: boolean;
  readonly from?: 'config' | 'editor' | 'plugin';
}

export interface McpServerHandle {
  readonly url: string;
  addTool(tool: FakeMcpTool): Promise<void>;
  updateTool(name: string, change: Partial<Omit<FakeMcpTool, 'name'>>): Promise<void>;
  removeTool(name: string): Promise<void>;
  disconnect(): Promise<void>;
  unansweredInitializes(): number;
}

export interface ScenarioGit {
  readonly branches?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface ScenarioOptions {
  readonly browserSite?: true;
  readonly ripgrep?: true;
  readonly reportCachedTokens?: true;
  readonly promptPrediction?: 'product default';
  readonly signedOutGh?: true;
  readonly workspace?: Readonly<Record<string, string | Uint8Array>>;
  readonly folderLinks?: Readonly<Record<string, string>>;
  readonly homeFiles?: Readonly<Record<string, string>>;
  readonly releasedSession?: true | string;
  readonly newerReleaseSession?: string;
  readonly longSession?: true;
  readonly kimiCliSession?: KimiCliSession;
  readonly outsideFiles?: Readonly<Record<string, string>>;
  readonly git?: ScenarioGit;
  /** Why this scenario works in a plain folder; every other workspace is a git repository, as most users' folders are. */
  readonly outsideGit?: string;
  readonly clock?: string;
  readonly provider?: ScenarioProvider;
  readonly config?: KimiConfig | ((models: ScenarioModels) => KimiConfig);
  readonly configFile?: KimiConfigFileFormat;
  readonly mcp?: Readonly<Record<string, ScenarioMcpServer>>;
  readonly kimiAccount?: true | 'only';
  readonly accountModels?: readonly ManagedModel[];
  readonly accountWeb?: Required<Pick<KimiServicesOptions, 'searchResults' | 'webPages'>>;
  readonly workspaceTrust?: SurfaceLaunch['workspaceTrust'];
  readonly args?: readonly string[];
  readonly terminalLagMs?: number;
  readonly sessionLoadLagMs?: number;
  readonly serverMessageGapMs?: number;
  readonly serverMessagesCanBeHeld?: boolean;
  readonly clipboard?: true;
  readonly copyOnSelect?: false;
  readonly windowsConsole?: true;
  readonly windowsClipboard?: string;
  readonly localPages?: true;
  readonly serverToken?: NonNullable<SurfaceLaunch['serverToken']>;
  readonly withoutProject?: true;
  readonly serverFolderTaken?: true;
  readonly releaseChannel?: ReleaseChannel;
  readonly except?: Readonly<Partial<Record<Surface, string>>>;
  readonly onlyOn?: readonly Surface[];
  readonly reason?: string;
  readonly exceptPlatforms?: Readonly<Partial<Record<Platform, string>>>;
  readonly exceptVariants?: Readonly<Partial<Record<Variant, string>>>;
  readonly noRequestAfterRebuild?: string;
}

export interface WorktreeCheckout {
  readonly path: string;
  read(file: string): Promise<string>;
  expectMissing(file: string): Promise<void>;
}

export interface Workspace {
  path(path: string): string;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  holdUntilShutdown(path: string): Promise<void>;
  expectFile(path: string, content: string): Promise<void>;
  expectMissing(path: string): Promise<void>;
  expectExited(path: string): Promise<void>;
  git(args: readonly string[]): Promise<string>;
  worktrees(): Promise<readonly WorktreeCheckout[]>;
}

export interface ReleasedSession {
  readonly id: string;
  readonly title: string;
  readonly lastAnswer: string;
  readonly continuePrompt: string;
  readonly continueAnswer: string;
}

export interface NewerReleaseSession {
  readonly title: string;
  readonly problem: string;
}

export interface ScenarioContext<S extends Surface> {
  readonly expectDownloads: (files: Readonly<Record<string, string>>) => Promise<void>;
  readonly site: BrowserSite;
  readonly outsideFile: (path: string) => string;
  readonly product: ProductOn<S>;
  readonly model: FakeModel;
  readonly models: ScenarioModels;
  readonly kimi: KimiServices;
  readonly workspace: Workspace;
  readonly mcp: (name: string) => McpServerHandle;
  readonly releasedSession: ReleasedSession;
  readonly newerReleaseSession: NewerReleaseSession;
  readonly longSession: LongSession;
  readonly clock: (time: string) => Promise<void>;
  readonly expectGlobalInstructions: (content: string) => Promise<void>;
  readonly configure: (edit: (config: KimiConfig) => KimiConfig) => Promise<void>;
  readonly freeServerFolder: () => Promise<void>;
  readonly secondClient: () => Promise<SecondClient>;
  readonly secondTerminal: () => Promise<SecondTerminal>;
  readonly idleSessionsReleased: () => Promise<void>;
  readonly sessionInUse: () => Promise<void>;
}

export type ScenarioBody<S extends Surface> = (context: ScenarioContext<S>) => Promise<void>;

interface RunningContext {
  readonly expectDownloads: (files: Readonly<Record<string, string>>) => Promise<void>;
  readonly site: BrowserSite;
  readonly outsideFile: (path: string) => string;
  readonly product: Actions;
  readonly model: FakeModel;
  readonly models: ScenarioModels;
  readonly kimi: KimiServices;
  readonly workspace: Workspace;
  readonly mcp: (name: string) => McpServerHandle;
  readonly releasedSession: ReleasedSession;
  readonly newerReleaseSession: NewerReleaseSession;
  readonly longSession: LongSession;
  readonly clock: (time: string) => Promise<void>;
  readonly expectGlobalInstructions: (content: string) => Promise<void>;
  readonly configure: (edit: (config: KimiConfig) => KimiConfig) => Promise<void>;
  readonly freeServerFolder: () => Promise<void>;
  readonly secondClient: () => Promise<SecondClient>;
  readonly secondTerminal: () => Promise<SecondTerminal>;
  readonly idleSessionsReleased: () => Promise<void>;
  readonly sessionInUse: () => Promise<void>;
}

type RunningBody = (context: RunningContext) => Promise<void>;

export type RunsOn<O extends ScenarioOptions> = O extends { readonly onlyOn: readonly (infer S)[] }
  ? Extract<S, Surface>
  : O extends { readonly except: infer E }
    ? Exclude<InteractiveSurface, keyof E>
    : InteractiveSurface;

export interface SelfTestCase<S extends Surface> extends ScenarioOptions {
  readonly run: ScenarioBody<S>;
}

export type SelfTestCases<S extends Surface> = Readonly<Record<string, SelfTestCase<S>>>;

export interface SelfTestSuite<S extends Surface> {
  readonly positive: SelfTestCases<S>;
  readonly negative: SelfTestCases<S>;
}

type FramePolicy = 'every-step' | 'on-failure';

type CaseKind = 'scenario' | 'self-test';

const REBUILDS: ReadonlySet<Verb> = new Set<Verb>(['restart', 'restartDuringTurn', 'reopenOnAnotherPort', 'reconnect', 'relaunch', 'reload', 'reloadPage', 'startServer', 'openSession', 'searchSession', 'followSessionLink', 'fork', 'forkAfter']);

const TRUST_PROMPTS: Readonly<Record<NonNullable<SurfaceLaunch['workspaceTrust']>, { readonly on: readonly Surface[]; readonly elsewhere: string }>> = {
  trust: { on: ['tui', 'desktop', 'web'], elsewhere: 'kimi acp never asks whether to trust the folder an editor opens.' },
  exit: { on: ['tui'], elsewhere: 'only the terminal UI quits when the user declines; Desktop and Web keep the window open and block sending instead.' },
};

const DRIVER_ARGS: ReadonlySet<string> = new Set(['-c', '--continue', '-C', '-S', '--session', '-r', '--resume', '-p', '--prompt', '--output-format']);

const SELF_TEST_KINDS = ['positive', 'negative'] as const;
const SIGNED_IN_TOKEN = 'e2e-signed-in-token';
const LEFTOVER_AFTER_KILL_MS = 1_000;
const NO_AUTO_TITLES: KimiConfig = { extra: { auto_session_title: false } };
const GOAL_SUBCOMMANDS: ReadonlySet<string> = new Set(['status', 'next', 'replace', 'pause', 'resume', 'cancel', '--']);
const SELF_TEST_DIRECTORY = fileURLToPath(new URL('../self-test/', import.meta.url));

async function installSignedOutGh(bin: string): Promise<void> {
  const windows = process.platform === 'win32';
  const advice = 'To get started with GitHub CLI, please run:  gh auth login';
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, windows ? 'gh.cmd' : 'gh'),
    windows ? `@echo off\r\necho ${advice} 1>&2\r\nexit /b 4\r\n` : `#!/bin/sh\necho '${advice}' >&2\nexit 4\n`,
    { mode: 0o755 },
  );
}

function callerLocation(): SourceLocation | undefined {
  return scenarioLocation(new Error().stack ?? '');
}

function stepOptions(params: Readonly<Record<string, unknown>>, location: SourceLocation | undefined): { params: Readonly<Record<string, unknown>>; location?: SourceLocation } {
  return location === undefined ? { params } : { params, location };
}

type OtherClient = { readonly kind: 'tab'; readonly driver: SecondClientDriver } | { readonly kind: 'terminal'; readonly driver: SurfaceDriver<'tui'>; conversation: Conversation };

const OTHER_CLIENTS = {
  tab: { prefix: SECOND_CLIENT_PREFIX, action: 'secondClient', name: '另一个标签页', attachment: 'second-tab' },
  terminal: { prefix: SECOND_TERMINAL_PREFIX, action: 'secondTerminal', name: '另一个终端', attachment: 'second-terminal' },
} as const;

function startSurface(surface: Surface, launch: SurfaceLaunch, diagnostics: Diagnostics): Promise<SurfaceDriver<Surface>> {
  switch (surface) {
    case 'tui':
      return startTui(launch);
    case 'acp':
      return startAcp(launch);
    case 'desktop':
      return startDesktop(launch);
    case 'web':
      return startWeb(launch, diagnostics);
    case 'print':
      return startPrint(launch);
  }
}

function assertOutsideGitWorkTree(workspace: string): void {
  for (let directory = workspace; ; directory = dirname(directory)) {
    if (existsSync(join(directory, '.git'))) {
      throw new Error(
        `The scenario workspace ${workspace} is inside the git work tree at ${directory}. ` +
          'The scenario decides whether its workspace is a repository, because on POSIX the product approves Edit and Write there without asking. ' +
          'Point TMPDIR at a directory outside every repository.',
      );
    }
    if (dirname(directory) === directory) return;
  }
}

function workspaceKey(path: string): string {
  const normalized = normalize(path);
  if (path === '' || isAbsolute(path) || normalized === '..' || normalized.startsWith(`..${sep}`)) {
    throw new Error(`A workspace path must be relative and stay inside the workspace, got ${JSON.stringify(path)}`);
  }
  return normalized.split(sep).join('/');
}

const OUTSIDE_FOLDER = 'outside';

async function seedFiles(root: string, files: Readonly<Record<string, string | Uint8Array>>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, workspaceKey(path));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function promptCheck(verb: 'sendPasted' | 'dropFile' | 'send' | 'importCliSession' | 'sendWhileInUse' | 'mention' | 'mentionBy' | 'editQueued' | 'discardDraft' | 'attach' | 'pasteImage' | 'steerImage' | 'queueImage' | 'queue' | 'steer' | 'openSession' | 'searchSession' | 'btw' | 'btwDuringTurn' | 'startGoal' | 'quoteTerminalOutput' | 'rateReply' | 'undo'): (text: string) => void {
  return (text) => {
    const lines = text.split('\n');
    if (verb === 'send' && lines.length > 1) {
      if (text !== text.trim() || lines.some((line) => !/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u.test(line) || line !== line.trimEnd())) {
        throw new Error(
          `send() takes printable text without surrounding spaces; its lines are joined by "\\n", may be blank or indented, and end without spaces. Got ${JSON.stringify(text)}`,
        );
      }
    } else if (!/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u.test(text) || text !== text.trim()) {
      throw new Error(`${verb}() takes one line of printable text without surrounding spaces, got ${JSON.stringify(text)}`);
    }
    if (text.endsWith('\\')) {
      throw new Error(`${verb}() cannot end with a backslash: the product reads a backslash before Enter as a line break and never submits. Got ${JSON.stringify(text)}`);
    }
    if (/^[/!@]/.test(text)) {
      throw new Error(
        `${verb}() cannot take a prompt that starts with "/", "!" or "@": the product reads those as a slash command, shell mode or a file mention. Got ${JSON.stringify(text)}`,
      );
    }
  };
}

function assertToolExpectation(expectation: ToolExpectation): void {
  const asked: { readonly name: string; readonly status: string; readonly output?: unknown } = expectation;
  if (asked.name !== 'Bash' && (asked.output !== undefined || (asked.name !== 'TaskOutput' && asked.status === 'running'))) {
    throw new Error(`expectTool() can expect a running tool, or the output of a tool, only for Bash, not for ${asked.name}.`);
  }
  if (expectation.name === 'TaskOutput') return;
  if (asked.status === 'rejected' && asked.output !== undefined) {
    throw new Error('expectTool() cannot expect output of a rejected command: it never ran.');
  }
  if (asked.status === 'running' && asked.output === undefined) {
    throw new Error(
      'expectTool() can expect a running command only together with output it has printed: until a command prints, the surfaces do not agree on whether it is running or still waiting for approval.',
    );
  }
  const output = wantedOutput(expectation);
  if (output === undefined) return;
  if (!/^[ -~]+$/.test(output) || output !== output.trim()) {
    throw new Error(`expectTool() takes the output as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(output)}`);
  }
  if (expectation.target.includes(output)) {
    throw new Error(
      `expectTool() cannot tell the output ${JSON.stringify(output)} from the command ${JSON.stringify(expectation.target)}: it is part of the command, and the interface shows the command next to its output. Make the command print text that it does not contain.`,
    );
  }
}

function lineCheck(verb: 'scrollBack' | 'scrollDown' | 'expectWindowTitle' | 'expectError' | 'expectAbsent' | 'rejectWithFeedback' | 'revisePlan' | 'expectPlanReview' | 'approvePlan' | 'answer' | 'answerSeveral' | 'answerEach' | 'answerOther' | 'compact' | 'compactDuringTurn' | 'forkAfter' | 'logOutOfProvider' | 'switchModel' | 'switchModelDuringTurn' | 'switchModelForSession' | 'setThinkingEffort' | 'setSubagentModel' | 'installPlugin' | 'setPluginEnabled' | 'uninstallPlugin' | 'btw' | 'btwDuringTurn' | 'runInTerminal' | 'expectTerminal' | 'quoteTerminalOutput' | 'runShell' | 'expectShellOutput' | 'expectPageDialog' | 'answerPageDialog' | 'closeBrowserTab' | 'setSitePermission' | 'copyFromLinkedPage' | 'expectSubagents' | 'expectSubagentConversation' | 'openTask' | 'expectTaskPanel'): (text: string) => void {
  return (text) => {
    if (!/^[ -~]+$/.test(text) || text !== text.trim()) {
      throw new Error(`${verb}() takes one line of printable ASCII without surrounding spaces, got ${JSON.stringify(text)}`);
    }
  };
}

// People search for the words of their own language, so unlike lineCheck() this takes any letters.
function searchCheck(query: string): void {
  if (!/^\P{Cc}+$/u.test(query) || query !== query.trim()) {
    throw new Error(`searchSession() takes one line of text without surrounding spaces, got ${JSON.stringify(query)}`);
  }
}

function assertSkillUse(name: string, args?: string, verb = 'useSkill'): void {
  if (!/^(?:[a-z0-9][a-z0-9-]*:)?[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`${verb}() takes the name of a skill in lowercase letters, digits and dashes, like "release-notes", or a plugin skill after its plugin, like "release-kit:release-notes", got ${JSON.stringify(name)}`);
  }
  if (args !== undefined && (!/^[ -~]+$/.test(args) || args !== args.trim() || args.endsWith('\\'))) {
    throw new Error(`${verb}() takes the arguments the user types after the skill as one line of printable ASCII without surrounding spaces or a closing backslash, got ${JSON.stringify(args)}`);
  }
}

function assertEffort(effort: string): void {
  if (!/^[a-z]+$/.test(effort)) {
    throw new Error(`setThinkingEffort() takes the effort as the configuration names it, one lowercase word like "high", got ${JSON.stringify(effort)}`);
  }
}

function recoveredSession(verb: Verb, args: readonly unknown[]): string | undefined {
  if (verb === 'refreshWorktrees' && typeof args[2] === 'string') return args[2];
  const choice = args[0];
  if (verb === 'resolveWorktreeFailure' && typeof choice === 'object' && choice !== null && 'session' in choice) return String(choice.session);
  return undefined;
}

function rebuildsHistory(verb: Verb, args: readonly unknown[]): boolean {
  if (verb === 'typeCommand') return (args[1] as CommandEffects | undefined)?.continues === true;
  return REBUILDS.has(verb) || recoveredSession(verb, args) !== undefined;
}

function assertApprovalExpectation(expectation: ApprovalExpectation): void {
  const { name, target, from } = expectation;
  if (from !== undefined && (!/^[ -~]+$/.test(from) || from !== from.trim() || from.length > LONGEST_SUBAGENT_NAME)) {
    throw new Error(`expectApproval() takes the sub agent's description as one line of printable ASCII without surrounding spaces, at most ${LONGEST_SUBAGENT_NAME} characters because Desktop shortens longer ones, got ${JSON.stringify(from)}`);
  }
  if (!/^[ -~]+$/.test(target) || target !== target.trim()) {
    throw new Error(`expectApproval() takes the target as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(target)}`);
  }
  if (name !== 'Bash' && workspaceKey(target) !== target) {
    throw new Error(`expectApproval() takes the file as a normalized path relative to the workspace, like "notes/a.txt", got ${JSON.stringify(target)}`);
  }
  const { added, removed } = wantedChanges(expectation);
  for (const line of [...added, ...removed]) {
    if (!/^[ -~]+$/.test(line) || line !== line.trim()) {
      throw new Error(`expectApproval() takes each changed line as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(line)}`);
    }
  }
}

function assertObjective(objective: string): void {
  promptCheck('startGoal')(objective);
  const first = objective.split(/\s+/)[0] ?? '';
  if (GOAL_SUBCOMMANDS.has(first)) {
    throw new Error(`startGoal() cannot take an objective that starts with ${JSON.stringify(first)}: the terminal UI reads /goal ${first} as a subcommand. Got ${JSON.stringify(objective)}`);
  }
}

function workspaceFileCheck(verb: 'dropFile' | 'mention' | 'mentionBy' | 'attach' | 'pasteImage' | 'steerImage' | 'queueImage' | 'addAttachment' | 'removeAttachment' | 'sendFeedback' | 'expectTurnChanges' | 'expectGitChanges' | 'expandUnchangedLines' | 'expectUnchangedLines' | 'previewTreeFile' | 'sendTreeFile'): (path: string) => void {
  return (path) => {
    if (!/^[!-~]+$/.test(path) || workspaceKey(path) !== path || path.endsWith('/')) {
      throw new Error(`${verb}() takes a file as a normalized path relative to the workspace, without spaces, like "src/app.ts", got ${JSON.stringify(path)}`);
    }
  };
}

const MOST_FILES_ON_A_TURN_CARD = 3;

function assertChangedFiles(verb: 'expectTurnChanges' | 'expectGitChanges', files: Readonly<Record<string, FileChange>>): void {
  for (const [path, change] of Object.entries(files)) {
    workspaceFileCheck(verb)(path);
    const { added, removed } = changedLinesOf(change);
    if (added.length + removed.length === 0) {
      throw new Error(`${verb}() needs at least one added or removed line for each file, got none for ${JSON.stringify(path)}`);
    }
    for (const line of [...added, ...removed]) {
      if (!/^[ -~]+$/.test(line) || line !== line.trim()) {
        throw new Error(`${verb}() takes each changed line as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(line)}`);
      }
    }
  }
}

function assertTurnChanges(files: TurnChanges): void {
  assertChangedFiles('expectTurnChanges', files);
  if (Object.keys(files).length > MOST_FILES_ON_A_TURN_CARD) {
    throw new Error(`expectTurnChanges() reads at most ${MOST_FILES_ON_A_TURN_CARD} files: the card lists that many and hides the rest behind a "more" button. Got ${JSON.stringify(Object.keys(files))}`);
  }
}

function assertGitChanges(files: GitChanges): void {
  assertChangedFiles('expectGitChanges', files);
  for (const [path, change] of Object.entries(files)) {
    const { added, removed } = changedLinesOf(change);
    if (change.status === 'added' && removed.length > 0) throw new Error(`expectGitChanges() cannot show removed lines in the added file ${JSON.stringify(path)}`);
    if (change.status === 'deleted' && added.length > 0) throw new Error(`expectGitChanges() cannot show added lines in the deleted file ${JSON.stringify(path)}`);
  }
}

function assertTaskPanel({ description, output }: TaskPanelExpectation): void {
  lineCheck('expectTaskPanel')(description);
  if (output.length === 0) throw new Error('expectTaskPanel() needs the lines the task printed; an open task shows its whole output.');
  for (const line of output) lineCheck('expectTaskPanel')(line);
}

function assertSubagents(agents: readonly SubagentExpectation[]): void {
  for (const { description } of agents) lineCheck('expectSubagents')(description);
  if (new Set(agents.map(({ description }) => description)).size !== agents.length) {
    throw new Error(`expectSubagents() needs distinct descriptions, so each one names a single sub agent. Got ${JSON.stringify(agents.map(({ description }) => description))}`);
  }
}

function assertSubagentConversation(description: string, { replies }: SubagentConversation): void {
  lineCheck('expectSubagentConversation')(description);
  if (replies.length === 0) throw new Error('expectSubagentConversation() needs the replies the sub agent gave; every sub agent conversation ends with one.');
  for (const reply of replies) lineCheck('expectSubagentConversation')(reply);
}

const MOST_TODOS_ON_A_CARD = 3;

function assertTodos(todos: readonly TodoItem[]): void {
  if (todos.length > MOST_TODOS_ON_A_CARD) {
    throw new Error(`expectTodos() reads at most ${MOST_TODOS_ON_A_CARD} items: the terminal UI folds a longer to-do list behind ctrl+o. Got ${todos.length}`);
  }
  for (const { title } of todos) {
    if (!/^[ -~]+$/.test(title) || title !== title.trim()) {
      throw new Error(`expectTodos() takes each title as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(title)}`);
    }
  }
  if (new Set(todos.map(({ title }) => title)).size !== todos.length) {
    throw new Error(`expectTodos() needs distinct titles, so each one names a single item. Got ${JSON.stringify(todos.map(({ title }) => title))}`);
  }
}

const IMAGE_FILES = /\.(?:png|jpe?g|gif|webp)$/i;
const VIDEO_FILES = /\.mp4$/i;

function imageFileCheck(verb: 'pasteImage' | 'steerImage' | 'queueImage' | 'sendFeedback', action: string): (path: string) => void {
  return (path) => {
    workspaceFileCheck(verb)(path);
    if (!IMAGE_FILES.test(path)) {
      throw new Error(`${verb}() ${action} an image file (.png, .jpg, .jpeg, .gif or .webp), got ${JSON.stringify(path)}`);
    }
  };
}

function mediaFileCheck(verb: 'addAttachment' | 'removeAttachment', action: string): (path: string) => void {
  return (path) => {
    workspaceFileCheck(verb)(path);
    if (!IMAGE_FILES.test(path) && !VIDEO_FILES.test(path)) {
      throw new Error(`${verb}() ${action} an image file (.png, .jpg, .jpeg, .gif or .webp) or a video file (.mp4), got ${JSON.stringify(path)}`);
    }
  };
}

function assertFeedbackOptions(_text: string, options?: FeedbackOptions): void {
  const media = options?.media ?? [];
  for (const path of media) imageFileCheck('sendFeedback', 'attaches')(path);
  const names = media.map((path) => path.slice(path.lastIndexOf('/') + 1));
  if (new Set(names).size !== names.length) throw new Error(`sendFeedback() needs media with distinct file names, so each one names a single picked file. Got ${JSON.stringify(media)}`);
}

function assertTyped(text: string): void {
  if (!text.split('\n').every((line) => /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u.test(line))) {
    throw new Error(`typeInComposer() takes printable text; its lines are joined by "\\n" and none is empty. Got ${JSON.stringify(text)}`);
  }
  if (/^!|(^|\s)[/@]/.test(text)) {
    throw new Error(`typeInComposer() cannot type a leading "!" or a word that starts with "/" or "@": the product opens shell mode or a menu for those. Got ${JSON.stringify(text)}`);
  }
}

function assertPressed(key: string, times = 1): void {
  if (!Number.isInteger(times) || times < 1) throw new Error(`pressInComposer() presses ${key} a whole number of times, at least once, got ${times}`);
}

function assertPastedBlock(text: string): void {
  if (!text.split('\n').every((line) => /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u.test(line))) {
    throw new Error(`pasteBlock() takes printable lines joined by "\\n", got ${JSON.stringify(text)}`);
  }
}

function assertSelected(text: string): void {
  if (!/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{2,}$/u.test(text)) {
    throw new Error(`selectInComposer() drags over two or more printable characters on one line, got ${JSON.stringify(text)}`);
  }
}

function pastedImageCheck(verb: 'pasteImage' | 'steerImage' | 'queueImage'): (path: string, text: string) => void {
  return (path, text) => {
    imageFileCheck(verb, 'pastes')(path);
    promptCheck(verb)(text);
  };
}

function assertWorkspaceDirectory(path: string): void {
  if (!/^[!-~]+$/.test(path) || workspaceKey(path) !== path) {
    throw new Error(`addDir() takes a directory as a normalized path relative to the workspace, without spaces, like "docs", got ${JSON.stringify(path)}`);
  }
  if ('list'.startsWith(path.toLowerCase())) {
    throw new Error(`addDir() cannot add ${JSON.stringify(path)}: the CLI completes it to the list subcommand of /add-dir, which only shows the directories.`);
  }
}

function assertCommand(line: string, effects: CommandEffects = {}): void {
  if (!/^[^\p{Cc}]+$/u.test(line) || line !== line.trim()) throw new Error(`typeCommand() takes one line as the user types it, got ${JSON.stringify(line)}`);
  const { newSessions, continues } = effects;
  if (newSessions !== undefined && (!Number.isInteger(newSessions) || newSessions < 0)) throw new Error(`typeCommand() takes the number of sessions the command starts, got ${newSessions}`);
  if (continues === undefined && /(?:^|\s)(?:-c|--continue|-S|--session|-r|--resume)(?:\s|=|$)/.test(line)) {
    throw new Error(`typeCommand() needs { continues: true } for a command that goes on with a session, so the prompt cache checks compare it with the history sent before. Got ${JSON.stringify(line)}`);
  }
}

function printed(verb: 'expectOnTerminal' | 'expectNotOnTerminal' | 'expectStartedProcess'): (text: string) => void {
  return (text) => {
    if (!/^[^\p{Cc}]+$/u.test(text) || text !== text.trim()) throw new Error(`${verb}() takes printable text from one line, without surrounding spaces, got ${JSON.stringify(text)}`);
  };
}

const PRECHECKS: { readonly [V in Verb]?: (...args: Parameters<Actions[V]>) => void } = {
  typeCommand: assertCommand,
  expectOnTerminal: printed('expectOnTerminal'),
  expectNotOnTerminal: printed('expectNotOnTerminal'),
  expectStartedProcess: printed('expectStartedProcess'),
  rateReply: (reply, rating, feedback) => {
    promptCheck('rateReply')(reply);
    if (feedback === undefined) return;
    if (rating !== 'down') throw new Error(`rateReply() takes reasons and details only for a 'down' rating; the product asks for them only when the user dislikes a reply, got ${JSON.stringify(rating)}`);
    if (feedback.reasons.length === 0 || new Set(feedback.reasons).size !== feedback.reasons.length) {
      throw new Error(`rateReply() needs one or more distinct reasons: the product does not submit details without a reason, got ${JSON.stringify(feedback.reasons)}`);
    }
    if (feedback.text !== undefined) promptCheck('rateReply')(feedback.text);
  },
  editPastedText: (original, edited, preview) => {
    promptCheck('send')(original);
    promptCheck('send')(edited);
    promptCheck('send')(preview);
    if (!edited.startsWith(preview)) throw new Error('editPastedText() expects a preview from the beginning of the saved text.');
  },
  pasteSessionLink: (title, text) => {
    promptCheck('openSession')(title);
    promptCheck('send')(text);
  },
  followSessionLink: promptCheck('openSession'),
  commentOnReply: (word, comment) => {
    promptCheck('send')(word);
    promptCheck('send')(comment);
  },
  quoteReply: (word, text) => {
    promptCheck('send')(word);
    promptCheck('send')(text);
  },
  send: promptCheck('send'),
  importCliSession: promptCheck('importCliSession'),
  sendWhileInUse: (text) => promptCheck('sendWhileInUse')(text),
  pasteWindowsImage: promptCheck('pasteImage'),
  pasteImage: pastedImageCheck('pasteImage'),
  steerImage: pastedImageCheck('steerImage'),
  queueImage: pastedImageCheck('queueImage'),
  typeInComposer: assertTyped,
  pressInComposer: assertPressed,
  pasteBlock: assertPastedBlock,
  selectInComposer: assertSelected,
  previewTreeFile: workspaceFileCheck('previewTreeFile'),
  sendTreeFile: (path, text) => {
    workspaceFileCheck('sendTreeFile')(path);
    promptCheck('send')(text);
  },
  mention: (path, text) => {
    workspaceFileCheck('mention')(path);
    promptCheck('mention')(text);
  },
  dropFile: (path, text) => {
    workspaceFileCheck('dropFile')(path);
    promptCheck('dropFile')(text);
  },
  attach: (path, text) => {
    workspaceFileCheck('attach')(path);
    promptCheck('attach')(text);
  },
  addAttachment: mediaFileCheck('addAttachment', 'adds'),
  removeAttachment: mediaFileCheck('removeAttachment', 'takes away'),
  mentionBy: (typed, path, text) => {
    if (!/^[^\s@]+$/.test(typed)) throw new Error(`mentionBy() needs the characters typed after "@", without spaces. Got ${JSON.stringify(typed)}`);
    workspaceFileCheck('mentionBy')(path);
    promptCheck('mentionBy')(text);
  },
  editQueued: (text, addition) => {
    promptCheck('editQueued')(text);
    if (addition.trim() === '' || /[\r\n]/.test(addition)) throw new Error(`editQueued() needs one line to add to the queued message. Got ${JSON.stringify(addition)}`);
  },
  discardDraft: promptCheck('discardDraft'),
  expectWindowTitle: lineCheck('expectWindowTitle'),
  scrollBack: lineCheck('scrollBack'),
  scrollDown: lineCheck('scrollDown'),
  expectNotifications: (count) => {
    if (!Number.isInteger(count) || count < 0) throw new Error(`expectNotifications() needs a whole number of notifications. Got ${count}`);
  },
  queue: promptCheck('queue'),
  queueSkill: (name, args, entry, file) => {
    assertSkillUse(name, args, 'queueSkill');
    if (file !== undefined && (!/^[\w./-]+$/.test(file) || file.startsWith('/'))) throw new Error(`queueSkill() takes the file as a path inside the workspace, got ${JSON.stringify(file)}`);
    if (entry !== undefined && entry !== 'picked' && entry !== 'typed') throw new Error(`queueSkill() takes "picked" or "typed" for how the user enters the skill, got ${JSON.stringify(entry)}`);
  },
  queueRefused: (command, notice) => {
    for (const [label, text] of [['a command', command], ['the notice', notice]] as const) {
      if (!/^[ -~]+$/.test(text) || text !== text.trim()) throw new Error(`queueRefused() takes ${label} as one line of printable ASCII without surrounding spaces, got ${JSON.stringify(text)}`);
    }
    if (!command.startsWith('/')) throw new Error(`queueRefused() takes a slash command, got ${JSON.stringify(command)}; a plain message is queued, use queue() for it.`);
  },
  sendSkillWithGoalArmed: (name, args) => assertSkillUse(name, args, 'sendSkillWithGoalArmed'),
  steer: promptCheck('steer'),
  expectTool: assertToolExpectation,
  rejectWithFeedback: lineCheck('rejectWithFeedback'),
  approvePlan: (approach) => {
    if (approach !== undefined) lineCheck('approvePlan')(approach);
  },
  revisePlan: lineCheck('revisePlan'),
  expectPlanReview: lineCheck('expectPlanReview'),
  answer: lineCheck('answer'),
  submitPastes: (text, times) => {
    if (text.length < 2000 || !Number.isInteger(times) || times < 1) throw new Error('submitPastes() takes a text long enough to become a pasted block, and how many times to paste it.');
  },
  resendFewerPastes: (kept) => {
    if (!Number.isInteger(kept) || kept < 1) throw new Error('resendFewerPastes() keeps at least one pasted block.');
  },
  sendPasted: (pasted, question) => {
    if (!pasted.includes('\n')) throw new Error(`sendPasted() takes several lines, because a single line is what send() types. Got ${JSON.stringify(pasted)}`);
    promptCheck('sendPasted')(question);
  },
  renameListedSession: (from, to) => {
    if (to.trim() !== to || to === '' || to === from) throw new Error(`renameListedSession() needs a new name without spaces around it. Got ${JSON.stringify(to)}`);
  },
  findInConversation: (query, matches) => {
    if (matches.length === 0 || matches.some((match) => !match.toLowerCase().includes(query.toLowerCase()))) throw new Error('findInConversation() needs the text around every match, in the order the user meets them.');
  },
  answerByKey: (options) => {
    if (options.length === 0) throw new Error('answerByKey() needs at least one option to pick.');
  },
  answerSeveral: (options) => {
    if (options.length < 2 || new Set(options).size !== options.length) throw new Error(`answerSeveral() takes at least two different options, got ${JSON.stringify(options)}`);
    options.forEach(lineCheck('answerSeveral'));
  },
  answerEach: (options) => {
    if (options.length < 2 || new Set(options).size !== options.length) throw new Error(`answerEach() takes one different option for each of at least two questions, got ${JSON.stringify(options)}`);
    options.forEach(lineCheck('answerEach'));
  },
  answerOther: lineCheck('answerOther'),
  undo: (prompt) => {
    if (prompt !== undefined) promptCheck('undo')(prompt);
  },
  compact: (instruction) => {
    if (instruction !== undefined) lineCheck('compact')(instruction);
  },
  compactDuringTurn: (instruction) => {
    if (instruction !== undefined) lineCheck('compactDuringTurn')(instruction);
  },
  forkAfter: lineCheck('forkAfter'),
  logOutOfProvider: lineCheck('logOutOfProvider'),
  switchModelForSession: lineCheck('switchModelForSession'),
  expectApproval: assertApprovalExpectation,
  expectThinkingTime: ({ atLeast, atMost = Infinity }) => {
    if (atLeast < 1 || atMost < atLeast) throw new Error(`expectThinkingTime() takes whole seconds from 1 up, because a shorter time is not shown. Got ${atLeast} to ${atMost}`);
  },
  expectTurnChanges: assertTurnChanges,
  expectGitChanges: assertGitChanges,
  expectUnchangedLines: (path, lines) => {
    workspaceFileCheck('expectUnchangedLines')(path);
    if (lines.length === 0) throw new Error('expectUnchangedLines() needs the unchanged lines on screen, got none');
  },
  expandUnchangedLines: (path, lines) => {
    workspaceFileCheck('expandUnchangedLines')(path);
    if (lines.length === 0) throw new Error('expandUnchangedLines() needs the unchanged lines to reveal, got none');
  },
  expectTodos: assertTodos,
  openTask: lineCheck('openTask'),
  sendFeedback: assertFeedbackOptions,
  expectTaskPanel: assertTaskPanel,
  expectSubagents: assertSubagents,
  expectSubagentConversation: assertSubagentConversation,
  expectPageDialog: lineCheck('expectPageDialog'),
  answerPageDialog: (message, button) => {
    lineCheck('answerPageDialog')(message);
    lineCheck('answerPageDialog')(button);
  },
  closeBrowserTab: lineCheck('closeBrowserTab'),
  setSitePermission: lineCheck('setSitePermission'),
  copyFromLinkedPage: (link, button, copied) => {
    lineCheck('copyFromLinkedPage')(link);
    lineCheck('copyFromLinkedPage')(button);
    lineCheck('copyFromLinkedPage')(copied);
  },
  runInTerminal: lineCheck('runInTerminal'),
  expectTerminal: lineCheck('expectTerminal'),
  runShell: lineCheck('runShell'),
  expectShellOutput: (command, line) => {
    lineCheck('expectShellOutput')(command);
    lineCheck('expectShellOutput')(line);
  },
  quoteTerminalOutput: (line, text) => {
    lineCheck('quoteTerminalOutput')(line);
    promptCheck('quoteTerminalOutput')(text);
  },
  expectError: lineCheck('expectError'),
  expectAbsent: lineCheck('expectAbsent'),
  openSession: promptCheck('openSession'),
  searchSession: (query, title) => {
    searchCheck(query);
    promptCheck('searchSession')(title);
  },
  useSkill: assertSkillUse,
  switchModel: (name, options) => {
    lineCheck('switchModel')(name);
    if (options !== undefined) lineCheck('switchModel')(options.asks.says);
  },
  switchModelDuringTurn: lineCheck('switchModelDuringTurn'),
  setSubagentModel: lineCheck('setSubagentModel'),
  setThinkingEffort: (effort, options) => {
    assertEffort(effort);
    if (options !== undefined) lineCheck('setThinkingEffort')(options.asks.says);
  },
  installPlugin: lineCheck('installPlugin'),
  setPluginEnabled: (name) => lineCheck('setPluginEnabled')(name),
  uninstallPlugin: lineCheck('uninstallPlugin'),
  addDir: assertWorkspaceDirectory,
  btw: (question, reply) => {
    promptCheck('btw')(question);
    lineCheck('btw')(reply);
  },
  btwDuringTurn: (question, reply) => {
    promptCheck('btwDuringTurn')(question);
    lineCheck('btwDuringTurn')(reply);
  },
  startGoal: assertObjective,
};

export function observedMismatch(message: string) {
  return { name: 'ObservedMismatch', message: expect.stringContaining(message) };
}

export function checkActionArguments(verb: Verb, args: readonly unknown[]): void {
  (PRECHECKS[verb] as ((...values: readonly unknown[]) => void) | undefined)?.(...args);
}

function waitsForInteraction(verb: Verb): boolean {
  return verb === 'approve' || verb === 'reject' || verb === 'answer' || verb === 'answerSeveral' ||
    verb === 'answerEach' || verb === 'answerOther' || verb === 'dismissQuestion' || verb === 'answerByKey';
}

function onlyObserves(verb: Verb): boolean {
  return verb.startsWith('expect') || verb === 'waitIdle' || verb === 'waitForUsageUpdates';
}

function serverFolderOf(home: TestHome): string {
  return join(home.dataDir, 'server', 'instances');
}

async function heldSessions(home: TestHome): Promise<string[]> {
  const names = await readdir(join(home.dataDir, 'locks', 'sessions'));
  return names.filter((name) => name.endsWith('.lock'));
}

function timeOf(time: string): string {
  if (Number.isNaN(Date.parse(time))) throw new Error(`A clock time must be an ISO-8601 time like 2030-01-01T12:00:00Z, got ${JSON.stringify(time)}`);
  return time;
}

async function setClock(home: TestHome, time: string): Promise<void> {
  await writeFile(clockFileOf(home), timeOf(time));
  await writeFile(cronClockFileOf(home), String(Date.parse(time)));
}

function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface Conversation {
  title?: string;
  lastPrompt?: string;
}

interface RunningProduct {
  readonly home: TestHome;
  readonly driver: SurfaceDriver<Surface>;
}

class ScenarioSession {
  private browserSignal?: AbortSignal;

  private readonly diagnostics = new Diagnostics();
  private readonly surface: Surface;
  private readonly variant: Variant | undefined;
  private readonly desktopShutdown: DesktopShutdown[] = [];
  private windowsDesktop: WindowsDesktop | undefined;
  private readonly holds = new Map<string, HeldCommand | undefined>();
  private desktopCommands = 0;
  private readonly declared = new Map<string, string | undefined>();
  private home: TestHome | undefined;
  private diskWatch: DiskWatch | undefined;
  private model: FakeModel | undefined;
  bodyError?: unknown;
  private kimi: KimiServices | undefined;
  private site: BrowserSite | undefined;
  private kimiOnly = false;
  private readonly mcpServers = new Map<string, FakeMcpHttpServer>();
  private readonly editorMcpServers: EditorMcpServer[] = [];
  private readonly mcpStartups: Gate[] = [];
  private driver: SurfaceDriver<Surface> | undefined;
  private readonly stdioMcpServers = new Set<string>();
  private mcpAuthorization: true | undefined;
  private readonly secondClients: OtherClient[] = [];
  private readonly closedClients = new Map<OtherClient, string>();
  private baseline: DirectorySnapshot | undefined;
  private gitWorkspace = false;
  private interfaceChecks = 0;
  private frames: FramePolicy = 'on-failure';
  private testInfo: TestInfo | undefined;
  private steps = 0;
  private failedStep: string | undefined;
  private launches = 1;
  private startupMs: number | undefined;
  private firstSend: { readonly at: number; readonly requestIndex: number } | undefined;
  private actedAfterFirstSend: number | undefined;
  private directSend?: FirstSendObserver;
  private conversation: Conversation = {};
  private readonly conversations: Conversation[] = [this.conversation];
  private workspaceTrust: SurfaceLaunch['workspaceTrust'];
  private readonly earlierDiagnostics: Diagnostic[] = [];
  private readonly mode = recordMode();
  private readonly recordings: Recording[] = [];
  private kept: readonly RecordingStart[] = [];
  private readonly performed = new Set<Verb>();
  private readonly rebuilds: Rebuild[] = [];
  private readonly pastedImages: PastedImage[] = [];
  private kind: CaseKind = 'self-test';
  private noRequestAfterRebuild: string | undefined;
  private terminalLagMs: number | undefined;
  private sessionLoadLagMs: number | undefined;
  private serverMessageGapMs: number | undefined;
  private serverMessagesCanBeHeld: boolean | undefined;
  private serverToken: SurfaceLaunch['serverToken'];
  private externalServer: DesktopServer | undefined;
  private withoutProject: true | undefined;
  private serverFolderTaken: true | undefined;
  private releaseChannel: SurfaceLaunch['releaseChannel'];
  private configuredModel: string | undefined;
  private readonly configEdits = new Set<string>();
  private exceptPlatforms: readonly string[] = [];
  private options: ScenarioOptions = {};
  private readonly stepRequests: StepRequests[] = [];
  private readonly calls: ActionCall[] = [];
  private readonly checks = new Set<CheckSource>();
  private closing: ClosingChecks = { ran: false, problems: [] };

  constructor(surface: Surface, variant: Variant | undefined, private readonly kimiModel: CommonKimiModel) {
    this.surface = surface;
    this.variant = variant;
    if (surface === 'print') this.conversations.pop();
  }

  async runBrowser(context: RunningContext, body: RunningBody, timeout: number): Promise<void> {
    await checkBrowserToolResults(context.model, timeout, async scope => {
      this.browserSignal = scope.signal;
      await body(scope.context(context));
    });
  }

  async start(options: ScenarioOptions, frames: FramePolicy, kind: CaseKind, testInfo: TestInfo): Promise<RunningContext> {
    this.frames = frames;
    this.kind = kind;
    this.options = options;
    this.noRequestAfterRebuild = options.noRequestAfterRebuild;
    this.terminalLagMs = options.terminalLagMs;
    this.sessionLoadLagMs = options.sessionLoadLagMs;
    this.serverMessageGapMs = options.serverMessageGapMs;
    this.serverMessagesCanBeHeld = options.serverMessagesCanBeHeld;
    this.serverToken = options.serverToken;
    this.withoutProject = options.withoutProject;
    this.serverFolderTaken = options.serverFolderTaken;
    this.releaseChannel = options.releaseChannel;
    this.exceptPlatforms = Object.keys(options.exceptPlatforms ?? {});
    this.testInfo = testInfo;
    this.workspaceTrust = options.workspaceTrust;
    const home = await createTestHome(`e2e-${this.surface}`);
    this.home = home;
    this.diskWatch = watchDisk(home.root);
    if (this.surface === 'desktop' && process.platform === 'win32') this.windowsDesktop = new WindowsDesktop(home.root);
    const site = options.browserSite === true ? await startBrowserSite() : undefined;
    this.site = site;
    assertOutsideGitWorkTree(home.workspace);
    await Promise.all([
      seedFiles(home.workspace, options.workspace ?? {}),
      seedFiles(home.home, options.homeFiles ?? {}),
      seedFiles(join(home.root, OUTSIDE_FOLDER), options.outsideFiles ?? {}),
    ]);
    for (const [link, folder] of Object.entries(options.folderLinks ?? {})) {
      await symlink(join(home.workspace, workspaceKey(folder)), join(home.workspace, workspaceKey(link)), 'junction');
    }
    if (options.ripgrep) {
      const { rgPath } = await import('@vscode/ripgrep');
      const bin = userBinOf(home);
      await mkdir(bin, { recursive: true });
      await copyFile(rgPath, join(bin, basename(rgPath)));
    }
    if (options.signedOutGh) await installSignedOutGh(userBinOf(home));
    const released = options.releasedSession === undefined ? undefined : await installReleasedSession(home, options.releasedSession);
    const newer = options.newerReleaseSession === undefined ? undefined : await installNewerReleaseSession(home, options.newerReleaseSession);
    const long = options.longSession === undefined ? undefined : await installLongSession(home);
    if (options.kimiCliSession !== undefined) await installKimiCliSession(home, options.kimiCliSession);
    if (options.git !== undefined && options.outsideGit !== undefined) throw new Error('A scenario outside a git repository has no use for the git option.');
    this.gitWorkspace = options.outsideGit === undefined;
    if (this.gitWorkspace) await createGitRepository(home.workspace, { branches: options.git?.branches });
    const model = await startFakeModel({ requirePromptCacheKey: true, checkFileReferences: true, spacedArguments: true, serviceStreams: true, roleOf: compactionRoleOf, reportCachedTokens: options.reportCachedTokens });
    this.model = model;
    const kimi = options.kimiAccount === undefined ? undefined : await startKimiServices({ accessToken: SIGNED_IN_TOKEN, model, configs: OFFICIAL_CONFIGS, managedModels: options.accountModels, ...options.accountWeb });
    this.kimi = kimi;
    this.kimiOnly = options.kimiAccount === 'only';
    const defaults = mergeKimiConfig(options.promptPrediction === undefined ? { promptPrediction: { enabled: false } } : {}, mergeKimiConfig(this.kimiOnly ? {} : fakeModelConfig(model, scenarioProvider(this.kimiModel, options.provider)), kimi === undefined ? {} : NO_AUTO_TITLES));
    const models = scenarioModels(this.kimiModel, options.provider);
    let config = mergeKimiConfig(defaults, typeof options.config === 'function' ? options.config(models) : options.config ?? {});
    this.configuredModel = configuredModelOf(config);
    await writeKimiConfig(home.dataDir, config, options.configFile);
    await this.startMcpServers(home, options.mcp);
    if (options.clock !== undefined) await setClock(home, options.clock);
    if (options.copyOnSelect === false) await writeFile(join(home.dataDir, 'tui.toml'), 'copy_on_select = false\n');
    if (options.serverFolderTaken !== undefined) {
      const folder = serverFolderOf(home);
      await mkdir(dirname(folder), { recursive: true });
      await writeFile(folder, '');
    }
    const startupStep =
      this.surface === 'print'
        ? '打开终端，把 kimi 放到 PATH 上'
        : options.kimiCliSession !== undefined
        ? '启动产品，选择把 kimi-cli 的配置和会话都迁移过来'
        : options.serverFolderTaken !== undefined
          ? '启动产品，数据目录里本地服务登记用的 server/instances 文件夹被一个同名文件占着'
          : this.workspaceTrust === undefined
          ? '启动产品，等到可以输入'
          : '启动产品，处理工作区信任提示';
    await base.step(
      startupStep,
      async () => {
        const launched = performance.now();
        this.driver = await this.launch({
          home,
          workspaceTrust: this.workspaceTrust,
          ...(options.windowsConsole ? { windowsConsole: true as const } : {}),
          ...(options.localPages ? { localPages: true as const } : {}),
          ...(options.windowsClipboard ? { windowsClipboard: workspaceKey(options.windowsClipboard) } : {}),
          ...(options.args === undefined ? {} : { args: options.args }),
          ...(options.kimiCliSession === undefined ? {} : { kimiCliMigration: 'with-sessions' }),
          ...this.launchOptions(),
        });
        if (this.surface !== 'print') this.startupMs = performance.now() - launched;
        this.baseline = await this.workTreeSnapshot(home.workspace);
        if (frames === 'every-step') await this.show('00 启动完成');
      },
      { params: { action: 'launch' } },
    );
    return {
      models,
      get site(): BrowserSite {
        if (site === undefined) throw new Error('site needs the browserSite scenario option.');
        return site;
      },
      outsideFile: (path) => {
        const key = workspaceKey(path);
        if (!Object.hasOwn(options.outsideFiles ?? {}, key)) throw new Error(`outsideFile() needs a file declared in outsideFiles, got ${JSON.stringify(path)}`);
        return join(home.root, OUTSIDE_FOLDER, key);
      },
      product: this.userActions(),
      model,
      get kimi(): KimiServices {
        if (kimi === undefined) throw new Error('kimi is the fake Kimi account the product signs in to; give the scenario the kimiAccount option to start it.');
        return kimi;
      },
      workspace: this.workspace(home.workspace),
      expectDownloads: (files) =>
        base.step(
          '核对隔离下载目录的全部文件名和内容',
          async () => {
            if (this.surface !== 'desktop') throw new Error('expectDownloads() needs the Desktop browser.');
            const expected = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, contentDigest(text)]));
            const directory = join(home.home, 'Downloads');
            await expect.poll(async () => (await readdir(directory)).toSorted(), { message: '下载目录只留下预期文件' }).toEqual(Object.keys(files).toSorted());
            await expect.poll(() => snapshotDirectory(directory), { message: '下载目录的文件内容完整' }).toEqual(expected);
          },
          stepOptions({ action: 'expectDownloads', args: [files] }, callerLocation()),
        ),
      mcp: (name) => this.mcpServer(name),
      get releasedSession(): ReleasedSession {
        if (released === undefined) throw new Error('releasedSession is the session the last released version wrote; give the scenario the releasedSession option to install it.');
        return released;
      },
      get newerReleaseSession(): NewerReleaseSession {
        if (newer === undefined) throw new Error('newerReleaseSession is a session a newer release wrote; give the scenario the newerReleaseSession option to install it.');
        return { title: newer.title, problem: NEWER_RELEASE_SESSION_PROBLEM };
      },
      get longSession(): LongSession {
        if (long === undefined) throw new Error('longSession is a conversation of hundreds of thousands of tokens; give the scenario the longSession option to install it.');
        return long;
      },
      clock: (time) =>
        base.step(
          CLOCK_TITLE(time),
          async () => {
            if (options.clock === undefined) throw new Error('clock() moves the clock of the machine; give the scenario a starting time with the clock option.');
            await setClock(home, time);
          },
          stepOptions({ action: 'clock', args: [time] }, callerLocation()),
        ),
      expectGlobalInstructions: (content) =>
        base.step(
          '检查 Kimi 用户目录中的全局 AGENTS.md',
          async () => {
            expect(await readIfPresent(join(home.dataDir, 'AGENTS.md')), 'global AGENTS.md').toBe(content);
          },
          stepOptions({ action: 'expectGlobalInstructions', args: [content] }, callerLocation()),
        ),
      configure: (edit) =>
        base.step(
          CONFIG_TITLE,
          async () => {
            const before = config;
            config = edit(config);
            for (const section of changedConfigSections(before, config)) this.configEdits.add(section);
            this.configuredModel = configuredModelOf(config);
            await writeKimiConfig(home.dataDir, config, options.configFile);
          },
          stepOptions({ action: 'configure' }, callerLocation()),
        ),
      freeServerFolder: () =>
        base.step(
          FREE_SERVER_FOLDER_TITLE,
          async () => {
            if (options.serverFolderTaken === undefined) throw new Error('freeServerFolder() removes the file that takes the place of the server folder; give the scenario the serverFolderTaken option to put it there.');
            await rm(serverFolderOf(home));
            this.serverFolderTaken = undefined;
          },
          stepOptions({ action: 'freeServerFolder' }, callerLocation()),
        ),
      secondClient: () => base.step(SECOND_CLIENT_TITLE, () => this.openSecondClient(), stepOptions({ action: 'secondClient' }, callerLocation())),
      secondTerminal: () => base.step(SECOND_TERMINAL_TITLE, () => this.openSecondTerminal(), stepOptions({ action: 'secondTerminal' }, callerLocation())),
      idleSessionsReleased: () =>
        base.step(
          IDLE_SESSIONS_RELEASED_TITLE,
          () => until('every client to let go of its idle sessions', async () => ((await heldSessions(home)).length === 0 ? true : undefined)).then(() => undefined),
          stepOptions({ action: 'idleSessionsReleased' }, callerLocation()),
        ),
      sessionInUse: () =>
        base.step(
          SESSION_IN_USE_TITLE,
          () => until('a client to hold a session', async () => ((await heldSessions(home)).length > 0 ? true : undefined)).then(() => undefined),
          stepOptions({ action: 'sessionInUse' }, callerLocation()),
        ),
    };
  }

  private async openSecondClient(): Promise<SecondClient> {
    const driver = this.driver;
    if (driver === undefined) throw new Error('secondClient() was called while the product is not running.');
    if (driver.openSecondClient === undefined) {
      throw new Error(`secondClient() opens the open session in another browser tab, which only the Web UI has; ${this.surface} has one window per product. Limit the scenario to Web.`);
    }
    const client: OtherClient = { kind: 'tab', driver: await driver.openSecondClient() };
    this.secondClients.push(client);
    if (this.frames === 'every-step') await this.show(`${SECOND_CLIENT_TITLE}之后`, client);
    return Object.fromEntries(SECOND_CLIENT_VERBS.map((verb) => [verb, (...args: readonly unknown[]) => this.perform(verb, args, client)])) as unknown as SecondClient;
  }

  private async openSecondTerminal(): Promise<SecondTerminal> {
    const { home, model } = this;
    if (home === undefined || model === undefined || this.driver === undefined) throw new Error('secondTerminal() was called while the product is not running.');
    if (this.secondClients.some((client) => client.kind === 'terminal')) throw new Error('secondTerminal() was called twice; the scenario has one second terminal.');
    let driver: SurfaceDriver<'tui'>;
    try {
      driver = await startTui({ home, secondTerminal: true, ...this.launchOptions() });
    } catch (error) {
      if (error instanceof StartupFailure) {
        for (const diagnostic of error.diagnostics) this.earlierDiagnostics.push({ ...diagnostic, name: `second-terminal-${diagnostic.name}` });
        this.recordings.push(...error.recordings);
      }
      throw error;
    }
    const client: OtherClient = { kind: 'terminal', driver, conversation: {} };
    this.conversations.push(client.conversation);
    this.secondClients.push(client);
    if (this.frames === 'every-step') await this.show(`${SECOND_TERMINAL_TITLE}之后`, client);
    return Object.fromEntries(SECOND_TERMINAL_VERBS.map((verb) => [verb, (...args: readonly unknown[]) => this.perform(verb, args, client)])) as unknown as SecondTerminal;
  }

  private async startMcpServers(home: TestHome, servers: ScenarioOptions['mcp']): Promise<void> {
    if (servers === undefined) return;
    const entries: Record<string, McpConfigEntry> = {};
    for (const [name, { tools, startupDelayMs, neverReady, deferred, from, transport, outlivesItsInput, oauth }] of Object.entries(servers)) {
      if (transport === 'stdio') {
        const command = fakeMcpServer(name, { tools, outliveStdin: outlivesItsInput, shim: { binDir: userBinOf(home), args: [], argvLog: join(home.root, `mcp-${name}-argv.log`) } });
        entries[name] = deferred === undefined ? command : { ...command, deferred };
        this.stdioMcpServers.add(name);
        continue;
      }
      if (oauth !== undefined) this.mcpAuthorization = oauth;
      const startup = neverReady === undefined ? undefined : this.heldStartup();
      const server = await startFakeMcpHttpServer({
        name,
        tools,
        ...(oauth === undefined ? {} : { oauth }),
        ...(startupDelayMs === undefined ? {} : { initializeDelayMs: startupDelayMs }),
        ...(startup === undefined ? {} : { intercept: startup }),
      });
      this.mcpServers.set(name, server);
      if (from === 'editor') this.editorMcpServers.push({ name, url: server.url });
      else if (from !== 'plugin') entries[name] = deferred === undefined ? { transport: 'http', url: server.url } : { transport: 'http', url: server.url, deferred };
    }
    if (Object.keys(entries).length > 0) await writeMcpConfig(join(home.dataDir, 'mcp.json'), entries);
  }

  private heldStartup(): (request: FakeMcpHttpRequest) => Promise<FakeMcpHttpResponse | undefined> {
    const ended = gate();
    this.mcpStartups.push(ended);
    return async (request) => {
      if (!request.rpcMethods.includes('initialize')) return undefined;
      await ended.wait();
      return { status: 503, text: 'The scenario ended before this MCP server finished starting.' };
    };
  }

  private mcpServer(name: string): McpServerHandle {
    if (this.stdioMcpServers.has(name)) {
      throw new Error(`mcp(${JSON.stringify(name)}) is a stdio MCP server the product starts as its own child process; the scenario has no handle to change its tools or drop its connections.`);
    }
    const server = this.mcpServers.get(name);
    if (server === undefined) {
      const declared = [...this.mcpServers.keys()];
      throw new Error(
        `The scenario declares no MCP server named ${JSON.stringify(name)}; declare it in the mcp option. Declared: ${declared.length === 0 ? 'none' : declared.join(', ')}.`,
      );
    }
    const relisted = (title: string, action: string, args: readonly unknown[], change: () => void): Promise<void> =>
      base.step(
        title,
        async () => {
          const before = server.requests.length;
          change();
          await until(`MCP server ${JSON.stringify(name)} to answer the product's next tools/list`, () =>
            server.answered.some((request) => server.requests.indexOf(request) >= before && request.rpcMethods.includes('tools/list')),
          );
        },
        stepOptions({ action, args: plainValue([name, ...args]) }, callerLocation()),
      );
    return {
      url: server.url,
      addTool: (tool) => relisted(MCP_TITLES.addTool(name, tool.name), 'mcp.addTool', [tool], () => server.addTool(tool)),
      updateTool: (tool, change) => relisted(MCP_TITLES.updateTool(name, tool), 'mcp.updateTool', [tool, change], () => server.updateTool(tool, change)),
      removeTool: (tool) => relisted(MCP_TITLES.removeTool(name, tool), 'mcp.removeTool', [tool], () => server.removeTool(tool)),
      disconnect: () =>
        base.step(
          MCP_TITLES.disconnect(name),
          async () => {
            const before = server.requests.length;
            await server.disconnect();
            await until(`the product to connect to MCP server ${JSON.stringify(name)} again and list its tools`, () => {
              const since = server.answered.filter((request) => server.requests.indexOf(request) >= before);
              const initialized = since.findIndex((request) => request.rpcMethods.includes('initialize'));
              return initialized !== -1 && since.slice(initialized).some((request) => request.rpcMethods.includes('tools/list'));
            });
          },
          stepOptions({ action: 'mcp.disconnect', args: [name] }, callerLocation()),
        ),
      unansweredInitializes: () => server.requests.filter((request) => request.rpcMethods.includes('initialize') && !server.answered.includes(request)).length,
    };
  }

  async finish(testInfo: TestInfo): Promise<void> {
    const teardownStartedAt = performance.now();
    this.directSend?.close();
    const windows = this.windowsDesktop;
    if (!windows) return this.finishSession(testInfo, teardownStartedAt);
    await windows.finish(
      () => this.finishSession(testInfo, teardownStartedAt),
      this.desktopShutdown,
      report => this.diagnostics.attach(testInfo, WINDOWS_CLEANUP, { body: JSON.stringify(report), contentType: 'application/json' }),
    );
  }

  private async finishSession(testInfo: TestInfo, teardownStartedAt: number): Promise<void> {
    const { home, model } = this;
    if (home === undefined) return;
    let clean = false;
    let externalFailure: Error | undefined;
    try {
      const passed = testInfo.status === testInfo.expectedStatus;
      if (!passed) {
        const step = this.failedStep ?? this.nextStep();
        await this.show(this.failedStep === undefined ? `${step} 失败时的画面` : `${step}：失败时的画面`);
        for (const [index, client] of this.secondClients.entries()) {
          if (!this.closedClients.has(client)) await this.show(`${step}：失败时${OTHER_CLIENTS[client.kind].name} ${index + 1} 的画面`, client);
        }
      }
      const closingFailure = passed ? await this.closingChecks() : undefined;
      if (!passed || closingFailure !== undefined) await this.attachDiagnostics(testInfo);
      else if (this.kind === 'scenario' && model !== undefined) {
        await this.attachRebuildCoverage(testInfo, model);
        await this.attachTimings(testInfo, model);
      }
      if (closingFailure !== undefined) {
        this.diagnostics.error(closingFailure);
        throw closingFailure;
      }
      clean = passed;
    } finally {
      this.diskWatch?.stop();
      let left: string[] = [];
      try {
        const { driver } = this;
        if (driver !== undefined) {
          left = await this.killProduct(driver);
          this.recordings.push(...(await driver.recordings()));
        }
        for (const client of this.secondClients) {
          if (client.kind !== 'terminal') continue;
          if (!this.closedClients.has(client)) left.push(...(await this.killProduct(client.driver)).map((problem) => `In the second terminal: ${problem}`));
          this.recordings.push(...(await client.driver.recordings()));
        }
        await this.attachRecordings(testInfo, clean);
      } finally {
        try {
          await this.externalServer?.close();
        } catch (error) {
          if (clean) externalFailure = error instanceof Error ? error : new Error(String(error));
          testInfo.annotations.push({ type: CLEANUP_ERROR, description: 'services' });
          clean = false;
          this.diagnostics.error(error);
        }
        await this.attachRecordData(testInfo, teardownStartedAt);
      }
      if (left.length > 0) testInfo.annotations.push({ type: 'leftover processes', description: left.join('\n\n') });
      let cleanup: 'services' | 'home' | undefined = 'services';
      try {
        await model?.close();
        await this.kimi?.close();
        for (const startup of this.mcpStartups) startup.open();
        for (const server of this.mcpServers.values()) await server.close();
        await this.site?.close();
        cleanup = 'home';
        if (clean) {
          if (this.windowsDesktop) await this.windowsDesktop.remove(home, this.launches);
          else await home.remove();
        } else testInfo.annotations.push({ type: 'test home', description: home.root });
        cleanup = undefined;
      } finally {
        if (cleanup) testInfo.annotations.push({ type: CLEANUP_ERROR, description: cleanup });
      }
    }
    if (externalFailure) throw externalFailure;
  }

  private userActions(): Actions {
    return Object.fromEntries(VERB_NAMES.map((verb) => [verb, (...args: readonly unknown[]) => this.perform(verb, args)])) as unknown as Actions;
  }

  private async perform(verb: Verb, args: readonly unknown[], client?: OtherClient): Promise<void> {
    this.performed.add(verb);
    const location = callerLocation();
    const number = this.nextStep();
    const action = (STEP_TITLES[verb] as (...values: readonly unknown[]) => string)(...args);
    const call: ActionCall = {
      step: number, action: client === undefined ? verb : `${OTHER_CLIENTS[client.kind].action}.${verb}`,
      client: client === undefined ? 0 : this.secondClients.indexOf(client) + 1, phase: 'entered',
    };
    this.calls.push(call);
    const title = client === undefined ? action : `${OTHER_CLIENTS[client.kind].prefix}${action}`;
    this.failedStep = undefined;
    await base.step(
      title,
      async () => {
        const recorder = client?.kind === 'terminal' ? client.driver : this.driver;
        await recorder?.mark(title);
        const before = this.requestCount();
        try {
          checkActionArguments(verb, args);
          call.phase = 'validated';
          if ((verb === 'signIn' || verb === 'signOut') && this.kimi === undefined) {
            throw new Error(`${verb}() signs in to or out of the fake Kimi account; give the scenario the kimiAccount option.`);
          }
          this.browserSignal?.throwIfAborted();
          call.phase = 'dispatch';
          await this.dispatch(verb, args, client, call);
          call.outcome = 'returned';
        } catch (error) {
          call.outcome = 'threw';
          this.diagnostics.error(error);
          this.failedStep = `${number} ${title}`;
          throw error;
        } finally {
          this.stepRequests.push({ step: number, before, after: this.requestCount() });
        }
        if (rebuildsHistory(verb, args)) this.rebuilds.push({ step: `${number} ${title}`, before, after: this.requestCount() });
        const checksAbsence = verb === 'expectTranscript' && args[1] === 0;
        if (verbSpec(verb).checksInterface && !checksAbsence) this.interfaceChecks += 1;
        if (this.frames === 'every-step') await this.show(`${number} ${title}之后`, client);
      },
      stepOptions({ action: call.action, step: number, args: plainValue(args) }, location),
    );
  }

  private requestCount(): number {
    return this.model?.requests().length ?? 0;
  }

  private async dispatch(verb: Verb, args: readonly unknown[], client: OtherClient | undefined, call: ActionCall): Promise<void> {
    const dispatchedAt = performance.now();
    if (this.kind === 'scenario' && this.calls.length === 1 && client === undefined && verb === 'send' && this.model) {
      this.directSend = new FirstSendObserver(String(args[0]), dispatchedAt, {
        requireEnter: this.surface === 'web' || this.surface === 'desktop',
      });
    } else if (this.directSend && (client !== undefined || !onlyObserves(verb) && !waitsForInteraction(verb))) {
      this.directSend.close();
    }
    if (this.firstSend === undefined) {
      if (verb === 'send' && client?.kind !== 'terminal' && this.model !== undefined) this.firstSend = { at: dispatchedAt, requestIndex: this.model.requests('main').length };
    } else if (this.actedAfterFirstSend === undefined && !onlyObserves(verb)) this.actedAfterFirstSend = dispatchedAt;
    if (client === undefined && this.secondClients.some((other) => other.kind === 'tab') && rebuildsHistory(verb, args)) {
      throw new Error(`${verb}() rebuilds the product while a second tab is open; the second tab only follows the product it opened, so rebuild before secondClient().`);
    }
    if (verb === 'restart') {
      await this.restart(args[0] as RestartOptions | undefined);
      return;
    }
    if (verb === 'restartDuringTurn') {
      await this.restartDuringTurn();
      return;
    }
    const unavailable = unavailableReason(verb, process.platform);
    if (unavailable !== undefined) {
      throw new Error(`${verb}() cannot be checked on ${process.platform}: ${unavailable} Leave the platform out of the scenario with exceptPlatforms.`);
    }
    if (client === undefined && !verbOn(verb, this.surface)) {
      throw new Error(
        `${verb}() does not exist on ${this.surface}: ${absenceReason(verb, this.surface)} Leave ${this.surface} out of the scenario with except or onlyOn.`,
      );
    }
    if (verb === 'selectInComposer' && this.options.copyOnSelect !== false) {
      throw new Error('selectInComposer() drags the mouse, and by default the terminal UI copies what a drag selects, which overwrites the system clipboard. Give the scenario copyOnSelect: false.');
    }
    if (verb === 'reopenOnAnotherPort') {
      await this.reopenOnAnotherPort();
      return;
    }
    if (verb === 'reconnect') {
      await this.reconnect();
      return;
    }
    if (verb === 'relaunch') {
      await this.relaunch(args[0] as Relaunch);
      return;
    }
    const target = client?.driver ?? this.driver;
    if (target === undefined) throw new Error(`${verb}() was called while the product is not running.`);
    const method: unknown = Reflect.get(target, verb);
    if (typeof method !== 'function') throw new Error(`The ${client?.kind === 'terminal' ? 'tui' : this.surface} driver does not implement ${verb}().`);
    const copied = verb === 'pasteImage' || verb === 'steerImage' ? String(args[0]) : verb === 'pasteWindowsImage' ? this.options.windowsClipboard : undefined;
    const png = copied && /\.png$/i.test(copied) && this.home ? join(this.home.workspace, workspaceKey(copied)) : undefined;
    const image = png && existsSync(png) && this.model ? { source: await readFile(png), firstRequest: this.model.requests('main').length } : undefined;
    const windows = client === undefined ? this.windowsDesktop : undefined;
    if (windows && verb === 'stopTask') await windows.sample(this.launches, 'before-stop', this.driver?.processId(), this.steps);
    try {
      call.phase = 'driver';
      const observed = verb === 'queue' || verb === 'stop' || verb === 'expectReply';
      const passed = verb === 'compact' && client === undefined ? [args[0], this.contextBeforeCompacting()] : verb === 'expectContextUsage' ? [args[0], scenarioWindow(this.options.provider)] : observed ? [...args, call] : args;
      const first = verb === 'send' && this.calls[0] === call ? this.directSend : undefined;
      await Reflect.apply(method, target, first ? [...passed, first] : passed);
      first?.returned();
    } finally {
      if (windows && verb === 'stopTask') await windows.sample(this.launches, 'after-stop', this.driver?.processId(), this.steps);
    }
    if (windows && (verb === 'background' || verb === 'openTask' || (verb === 'expectTask' && (args[0] as { status: string }).status === 'running'))) {
      await windows.sample(this.launches, 'running', this.driver?.processId(), this.steps);
    }
    if (image) this.pastedImages.push({ ...image, steerText: verb === 'steerImage' ? String(args[1]) : undefined });
    if ((verb === 'waitIdle' || verb === 'stop') && this.pastedImages.length > 0 && this.model) {
      const end = this.model.requests('main').length;
      for (const paste of this.pastedImages) paste.requestCountAtIdle ??= end;
    }
    const conversation = client?.kind === 'terminal' ? client.conversation : this.conversation;
    if (verb === 'renameSession') conversation.title = String(args[0]);
    if (verb === 'send' || verb === 'sendToBlockedWorktree' || verb === 'queue' || verb === 'steer' || verb === 'submit' || verb === 'startGoal') {
      const prompt = String(args[0]);
      conversation.title ??= prompt;
      conversation.lastPrompt = prompt;
    }
    if (verb === 'typeCommand') {
      const { newSessions, continues } = (args[1] as CommandEffects | undefined) ?? {};
      for (let index = 0; index < (newSessions ?? (continues ? 0 : 1)); index += 1) this.conversations.push({});
    }
    if (client?.kind === 'terminal') {
      if (verb === 'newSession') {
        client.conversation = {};
        this.conversations.push(client.conversation);
      }
      if (verb === 'openSession') {
        const title = String(args[0]);
        client.conversation = this.conversations.find(item => item.title === title) ?? { title };
      }
      return;
    }
    if (verb === 'editPastedText' || verb === 'mentionBy') this.conversation.lastPrompt = String(args[2]);
    if (verb === 'editQueued') this.conversation.lastPrompt = `${String(args[0])}${String(args[1])}`;
    if (verb === 'sendPasted') {
      this.conversation.title ??= String(args[1]);
      this.conversation.lastPrompt = String(args[1]);
    }
    if (verb === 'quoteReply' || verb === 'pasteSessionLink') this.conversation.lastPrompt = String(args[1]);
    if (verb === 'pasteWindowsImage') this.conversation.lastPrompt = String(args[0]);
    if (verb === 'mention' || verb === 'attach' || verb === 'pasteImage' || verb === 'steerImage' || verb === 'queueImage' || verb === 'sendTreeFile') this.conversation.lastPrompt = String(args[1]);
    if (verb === 'undo' || verb === 'commentOnReply') this.conversation.lastPrompt = undefined;
    if (verb === 'renameListedSession') {
      this.conversation = this.conversations.find((conversation) => conversation.title === args[0]) ?? {};
      this.conversation.title = String(args[1]);
    }
    if (verb === 'newSession' || verb === 'newSessionByKey' || verb === 'newSessionIn' || verb === 'newProject' || verb === 'switchWorktree' || verb === 'newWorktreeSession' || verb === 'addWorkspace') {
      this.conversation = {};
      this.conversations.push(this.conversation);
    }
    const recovered = recoveredSession(verb, args);
    if (recovered !== undefined) {
      this.conversation = this.conversations.find((item) => item.title === recovered) ?? { title: recovered };
    }
    if (verb === 'removeWorkspace') this.conversation = {};
    if (verb === 'fork' || verb === 'forkAfter') {
      const { title } = this.conversation;
      const lastPrompt = verb === 'fork' ? this.conversation.lastPrompt : undefined;
      this.conversation = { ...(title === undefined ? {} : { title: `Fork: ${title}` }), ...(lastPrompt === undefined ? {} : { lastPrompt }) };
      this.conversations.push(this.conversation);
    }
    if (verb === 'openSession' || verb === 'importCliSession' || verb === 'followSessionLink' || verb === 'searchSession' || verb === 'switchSessionByKey') {
      const title = String(args[verb === 'searchSession' || verb === 'switchSessionByKey' ? 1 : 0]);
      this.conversation = this.conversations.find((conversation) => conversation.title === title) ?? { title };
    }
  }

  private async launch(launch: SurfaceLaunch): Promise<SurfaceDriver<Surface>> {
    try {
      if (this.surface === 'desktop' && launch.serverToken) {
        if (!this.externalServer) {
          const web = await startWeb({ home: launch.home, workspaceTrust: undefined }, this.diagnostics, true);
          try {
            this.externalServer = await web.forDesktop(launch.serverToken === 'corrected');
          } catch (error) {
            await web.kill();
            throw error;
          }
        }
        return await startDesktop(launch, this.externalServer);
      }
      return await startSurface(this.surface, launch, this.diagnostics);
    } catch (error) {
      this.diagnostics.error(error);
      if (error instanceof StartupFailure) {
        for (const diagnostic of error.diagnostics) this.earlierDiagnostics.push(this.earlier(diagnostic));
        this.recordings.push(...error.recordings);
      }
      throw error;
    }
  }

  private earlier(diagnostic: Diagnostic): Diagnostic {
    return { ...diagnostic, name: `launch-${this.launches}-${diagnostic.name}` };
  }

  private launchOptions(): Pick<
    SurfaceLaunch,
    | 'variant'
    | 'editorMcpServers'
    | 'mcpAuthorization'
    | 'kimiAccount'
    | 'terminalLagMs'
    | 'sessionLoadLagMs'
    | 'serverMessageGapMs'
    | 'serverMessagesCanBeHeld'
    | 'configuredModel'
    | 'serverToken'
    | 'withoutProject'
    | 'serverFolderTaken'
    | 'releaseChannel'
  > {
    const kimi = this.kimi;
    return {
      ...(this.variant === undefined ? {} : { variant: this.variant }),
      ...(kimi === undefined
        ? {}
        : { kimiAccount: { baseUrl: kimi.baseUrl, oauthHost: kimi.origin, modelName: kimi.modelName, modelDisplayName: kimi.modelDisplayName, nickname: kimi.nickname, only: this.kimiOnly, signIns: () => kimi.signIns() } }),
      ...(this.editorMcpServers.length === 0 ? {} : { editorMcpServers: this.editorMcpServers }),
      ...(this.mcpAuthorization === undefined ? {} : { mcpAuthorization: this.mcpAuthorization }),
      ...(this.terminalLagMs === undefined ? {} : { terminalLagMs: this.terminalLagMs }),
      ...(this.sessionLoadLagMs === undefined ? {} : { sessionLoadLagMs: this.sessionLoadLagMs }),
      ...(this.serverMessageGapMs === undefined
        ? {}
        : { serverMessageGapMs: this.serverMessageGapMs }),
      ...(this.serverMessagesCanBeHeld === undefined
        ? {}
        : { serverMessagesCanBeHeld: this.serverMessagesCanBeHeld }),
      ...(this.configuredModel === undefined ? {} : { configuredModel: this.configuredModel }),
      ...(this.serverToken === undefined ? {} : { serverToken: this.serverToken }),
      ...(this.withoutProject === undefined ? {} : { withoutProject: this.withoutProject }),
      ...(this.serverFolderTaken === undefined ? {} : { serverFolderTaken: this.serverFolderTaken }),
      ...(this.releaseChannel === undefined ? {} : { releaseChannel: this.releaseChannel }),
    };
  }

  private contextBeforeCompacting(): number | undefined {
    const last = this.model?.requests().findLast((request) => request.lane === 'main' || request.lane === 'compaction');
    return last?.lane === 'main' && last.state === 'finished' && last.usage !== null ? reportedContext(last) : undefined;
  }

  private async restart(options?: RestartOptions): Promise<void> {
    const running = this.running('restart');
    if (!(await running.driver.idle())) {
      throw new Error(
        'restart() needs an idle product: a user lets the turn end, or stops it, and answers any approval before closing the app. To quit while a turn is running, use restartDuringTurn().',
      );
    }
    await this.reopenAsItWas('restart', running, options);
  }

  private async restartDuringTurn(): Promise<void> {
    const running = this.running('restartDuringTurn');
    if (await running.driver.idle()) {
      throw new Error('restartDuringTurn() needs a running turn, but the product is idle; use restart() to close and reopen an idle product.');
    }
    await this.reopen('restartDuringTurn', running, () => running.driver.quitDuringTurn());
  }

  private async reopenOnAnotherPort(): Promise<void> {
    const running = this.running('reopenOnAnotherPort');
    if (!(await running.driver.idle())) {
      throw new Error(
        'reopenOnAnotherPort() needs an idle product: a user lets the turn end, or stops it, and answers any approval before closing the app.',
      );
    }
    await this.reopenAsItWas('reopenOnAnotherPort', running);
  }

  private async reconnect(): Promise<void> {
    const running = this.running('reconnect');
    if (!(await running.driver.idle())) {
      throw new Error('reconnect() needs an idle product: an editor restarts the agent after the turn ends and every approval is answered.');
    }
    await this.reopen('reconnect', running, () => running.driver.close(), { resume: true });
  }

  private async relaunch(how: Relaunch): Promise<void> {
    const running = this.running('relaunch');
    if (!(await running.driver.idle())) {
      throw new Error('relaunch() needs an idle product: a user lets the turn end, or stops it, and answers any approval before quitting the terminal UI.');
    }
    if (how !== 'printed-resume-command') this.conversation = this.conversations.find((conversation) => conversation.title === how.pick) ?? { title: how.pick };
    await this.reopen('relaunch', running, () => running.driver.close(), { relaunch: how });
  }

  private running(verb: string): RunningProduct {
    const { home, model, driver } = this;
    if (home === undefined || model === undefined || driver === undefined) throw new Error(`${verb}() was called while the product is not running.`);
    return { home, driver };
  }

  /**
   * Closes and reopens an idle product, and checks that it brings back the conversation the user saw before closing it.
   * restartDuringTurn(), relaunch() and reconnect() do not check this: scenarios that use them say what must come back.
   */
  private async reopenAsItWas(verb: 'restart' | 'reopenOnAnotherPort', running: RunningProduct, options?: RestartOptions): Promise<void> {
    const requests = this.model?.requests() ?? [];
    const replies = requests.flatMap(({ step }) => (step?.kind === 'reply' ? [step.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')] : []));
    const said = saidIn([
      ...requests.flatMap((sent) => [...sent.texts('user').filter((text) => !text.startsWith('<system-reminder>')), ...sent.texts('assistant')]),
      ...replies,
    ]);
    const main = requests.filter((request) => request.lane === 'main');
    // Only a send followed by a confirmed stop without a model request can
    // leave a prompt in the client that was never committed to the session.
    const stoppedBeforeRequest = this.surface !== 'tui' && this.surface !== 'acp' ? [] : this.calls.flatMap((call, index) => {
      if (call.action !== 'stop' || call.observed !== 'stopped' || call.outcome !== 'returned') return [];
      const send = this.calls[index - 1];
      if (send?.action !== 'send' || send.outcome !== 'returned') return [false];
      const start = this.stepRequests.find((step) => step.step === send.step)?.before;
      const end = this.stepRequests.find((step) => step.step === call.step)?.after;
      return [start !== undefined && start === end];
    });
    const shown = (driver: RunningProduct['driver']): Promise<ShownConversation> => {
      if (!driver.shownConversation) throw new Error(`${verb}() cannot read the conversation on ${this.surface}`);
      return driver.shownConversation(said, main, driver === running.driver ? stoppedBeforeRequest : undefined);
    };
    const before = options === undefined ? await shown(running.driver) : { whole: true, entries: options.resumes };
    await this.reopen(verb, running, () => running.driver.close(), verb === 'reopenOnAnotherPort' ? { anotherPort: true } : {});
    const { driver } = this.running(verb);
    let after: ShownConversation | undefined;
    let problem: string | undefined;
    try {
      await until('the reopened product to show the same conversation', async () => {
        after = await shown(driver);
        problem = reopenedProblem(before, after);
        return problem === undefined;
      }, { intervalMs: 100 });
    } catch (error) {
      if (problem === undefined) throw error;
      const list = (conversation: ShownConversation | undefined): string => (conversation?.entries ?? []).map(({ from, text }) => `  ${from}: ${text.replaceAll('\n', '\n    ')}`).join('\n');
      throw new Error(`${verb}() brought back a different conversation: ${problem}.\nBefore closing:\n${list(before)}\nAfter reopening:\n${list(after)}`, { cause: error });
    }
  }

  private async reopen(verb: string, { home, driver }: RunningProduct, quit: () => Promise<void>, how: Pick<Reopen, 'anotherPort' | 'resume' | 'relaunch'> = {}): Promise<void> {
    const before = driver.reopenState();
    const problems = await this.shutdownProblems(driver, quit);
    const state = how.relaunch === undefined ? before : driver.reopenState();
    for (const diagnostic of await driver.diagnostics()) this.earlierDiagnostics.push(this.earlier(diagnostic));
    problems.push(...(await this.killProduct(driver)));
    this.recordings.push(...(await driver.recordings()));
    this.driver = undefined;
    if (problems.length > 0) throw new Error(`Checks failed before ${verb}():\n\n${problems.join('\n\n')}`);
    this.launches += 1;
    this.driver = await this.launch({
      home,
      workspaceTrust: this.workspaceTrust,
      reopen: { launch: this.launches, lastPrompt: this.conversation.lastPrompt, state, ...how },
      ...this.launchOptions(),
    });
  }

  private async shutdownProblems(driver: SurfaceDriver<Surface>, quit: () => Promise<void>): Promise<string[]> {
    const problems: string[] = [];
    const processProblem = (...messages: string[]) => {
      if (messages.length) this.checks.add('process');
      problems.push(...messages);
    };
    const background: HeldExit[] = [];
    let running: readonly ProcessEntry[] = [];
    try {
      const capture = driver === this.driver ? this.windowsDesktop?.listing(this.launches, 'before-close') : undefined;
      running = await childProcessTree(driver.processId(), (table, tree) => {
        capture?.(table, tree);
        if (driver !== this.driver) return;
        for (const command of this.holds.values()) {
          try {
            command?.capture(table);
          } catch (error) {
            processProblem(problemOf(error));
          }
        }
      });
    } catch (error) {
      processProblem(`The product's processes could not be listed before it closed:\n${problemOf(error)}`);
    }
    if (driver === this.driver && driver.processExit !== undefined) {
      for (const command of this.holds.values()) void command?.releaseOnExit(driver.processExit);
    }
    try {
      await quit();
    } catch (error) {
      if (error instanceof WebPageCheckFailure) {
        this.checks.add('web-page');
        problems.push(`Web page checks failed after kimi web exited with code 0:\n${error.message}`);
      } else {
        problems.push(`The product did not shut down cleanly:\n${problemOf(error)}`);
      }
    }
    const held = driver === this.driver && driver.processId() === undefined
      ? this.releaseHolds(background)
      : undefined;
    if (driver.processId() === undefined) {
      try {
        const windows = driver === this.driver ? this.windowsDesktop : undefined;
        const left = await stopLeftoverProcesses(running, windows?.observeExit(this.launches, 'after-exit', this.holds.size === 0));
        if (left !== undefined) processProblem(`The product exited but left processes it had started still running: ${left}`);
        const strays = this.holds.size === 0 ? await windows?.leftAfterExit(this.launches) : undefined;
        if (strays !== undefined) processProblem(`The Desktop app exited but left commands of its bundled shell still running: ${strays}`);
      } catch (error) {
        processProblem(`The processes the product had started could not be checked after it exited:\n${problemOf(error)}`);
      }
    }
    if (held) processProblem(...(await held));
    const shutdown = await driver.finishShutdown?.();
    if (background.length && !shutdown) processProblem('Missing Desktop shutdown evidence for a background command.');
    if (shutdown) {
      this.desktopShutdown.push(background.length ? { ...shutdown.evidence, background } : shutdown.evidence);
      if (shutdown.problem) processProblem(shutdown.problem);
      if (background.length && shutdown.evidence.context === 'pending') processProblem('Playwright did not finish closing after background release.');
      if (background.length && shutdown.evidence.pipesReleasedMs !== null) processProblem('Closing a held background command required forced pipe release.');
    }
    try {
      const violations = await driver.networkViolations();
      if (violations.length > 0) {
        this.checks.add('network');
        problems.push(
          `The product tried to reach ${violations.length} address(es) outside this machine; only the fake model may be contacted:\n${violations.map((violation) => `- ${violation}`).join('\n')}`,
        );
      }
    } catch (error) {
      problems.push(`The network guard record could not be read:\n${problemOf(error)}`);
    }
    return problems;
  }

  private async releaseHolds(background?: HeldExit[]): Promise<string[]> {
    const problems: string[] = [];
    if (!this.home) return problems;
    for (const [key, command] of this.holds) {
      const path = join(this.home.workspace, key);
      try {
        if (command) {
          const result = await command.collect(LEFTOVER_AFTER_KILL_MS);
          background?.push(result.evidence);
          problems.push(...result.problems);
        } else {
          if ((await readIfPresent(path)) !== '') problems.push(`The background command's hold file ${key} was changed or removed before shutdown.`);
          await rm(path, { force: true });
        }
        this.declared.set(key, undefined);
        this.holds.delete(key);
      } catch (error) {
        problems.push(`Could not release the background command's hold file ${key}: ${problemOf(error)}`);
      }
    }
    return problems;
  }

  private async killProduct(driver: SurfaceDriver<Surface>): Promise<string[]> {
    const problems: string[] = [];
    let running: readonly ProcessEntry[] = [];
    try {
      const capture = driver === this.driver ? this.windowsDesktop?.listing(this.launches, 'before-kill') : undefined;
      running = await childProcessTree(driver.processId(), capture);
    } catch (error) {
      problems.push(`The product's processes could not be listed before it was killed:\n${problemOf(error)}`);
    }
    try {
      await driver.kill();
    } finally {
      if (driver === this.driver) problems.push(...(await this.releaseHolds()));
    }
    try {
      const windows = driver === this.driver ? this.windowsDesktop : undefined;
      const left = await stopLeftoverProcesses(running, { timeoutMs: LEFTOVER_AFTER_KILL_MS, ...windows?.observeExit(this.launches, 'after-kill') });
      if (left !== undefined) problems.push(`Processes the product had started were still running after it was killed: ${left}`);
    } catch (error) {
      problems.push(`The processes the product had started could not be checked after it was killed:\n${problemOf(error)}`);
    }
    return problems;
  }

  private nextStep(): string {
    this.steps += 1;
    return String(this.steps).padStart(2, '0');
  }

  private async show(name: string, client?: OtherClient): Promise<void> {
    const { driver, testInfo } = this;
    const target = client?.driver ?? driver;
    if (target === undefined || testInfo === undefined) return;
    let frame: Frame;
    try {
      frame = await target.frame();
    } catch (error) {
      frame = { kind: 'text', text: `取不到这一刻的画面：${problemOf(error)}` };
    }
    if (frame.kind === 'image') await this.diagnostics.attach(testInfo, `${name}.png`, { body: frame.png, contentType: 'image/png' });
    else await this.diagnostics.attach(testInfo, `${name}.txt`, { body: frame.text, contentType: 'text/plain' });
  }

  private workspace(root: string): Workspace {
    return {
      path: (path) => join(root, workspaceKey(path)),
      read: (path) => readFile(join(root, workspaceKey(path)), 'utf8'),
      write: (path, content) =>
        base.step(
          DISK_TITLES.write(path, content),
          async () => {
            const key = workspaceKey(path);
            await seedFiles(root, { [key]: content });
            if (!this.gitWorkspace || !key.startsWith('.git/')) this.declared.set(key, contentDigest(content));
          },
          stepOptions({ action: 'workspace.write', args: [path, content] }, callerLocation()),
        ),
      holdUntilShutdown: async (path) => {
        const key = workspaceKey(path);
        const file = join(root, key);
        const command = this.surface === 'desktop' ? new HeldCommand(file) : undefined;
        if (command) {
          await command.create();
          this.desktopCommands++;
        } else {
          await writeFile(file, '', { flag: 'wx' });
        }
        this.holds.set(key, command);
        this.declared.set(key, contentDigest(command ? command.marker + '\n' : ''));
      },
      expectFile: (path, content) =>
        base.step(
          DISK_TITLES.file(path, content),
          async () => {
            const key = workspaceKey(path);
            this.declared.set(key, contentDigest(content));
            expect(await readIfPresent(join(root, key)), `workspace file ${key}`).toBe(content);
          },
          stepOptions({ action: 'workspace.expectFile', args: [path, content] }, callerLocation()),
        ),
      expectMissing: (path) =>
        base.step(
          DISK_TITLES.missing(path),
          async () => {
            const key = workspaceKey(path);
            this.declared.set(key, undefined);
            expect(await readIfPresent(join(root, key)), `workspace file ${key} should not exist`).toBeUndefined();
          },
          stepOptions({ action: 'workspace.expectMissing', args: [path] }, callerLocation()),
        ),
      expectExited: (path) =>
        base.step(
          DISK_TITLES.exited(path),
          async () => {
            const key = workspaceKey(path);
            const written = await readIfPresent(join(root, key));
            const id = Number(written?.trim());
            if (written === undefined || !Number.isSafeInteger(id) || id <= 0) {
              throw new Error(`workspace.expectExited() reads the id of a process from ${key}, which ${written === undefined ? 'does not exist' : `holds ${JSON.stringify(written)}`}.`);
            }
            this.declared.set(key, contentDigest(written));
            try {
              await until(`process ${id}, which a command recorded in ${key}, to exit`, () => !isRunning(id));
            } catch (error) {
              if (!(error instanceof WaitTimeoutError)) throw error;
              try {
                process.kill(id, 'SIGKILL');
              } catch {}
              throw new Error(`Process ${id}, which a command recorded in ${key}, was still running after ${TIMEOUTS.wait / 1000} s; the test stopped it.`, { cause: error });
            }
          },
          stepOptions({ action: 'workspace.expectExited', args: [path] }, callerLocation()),
        ),
      git: (args) =>
        base.step(GIT_TITLE(args), async () => {
          if (!this.gitWorkspace) throw new Error('workspace.git() runs git in the workspace like the user in a terminal; drop the outsideGit option.');
          const before = await this.workTreeSnapshot(root);
          const output = await runGit(root, args);
          const after = await this.workTreeSnapshot(root);
          for (const { path } of directoryChanges(before, after)) this.declared.set(path, Object.hasOwn(after, path) ? after[path] : undefined);
          return output;
        }, stepOptions({ action: 'workspace.git', args: [...args] }, callerLocation())),
      worktrees: () =>
        base.step(DISK_TITLES.worktrees(), async () => {
          if (!this.gitWorkspace) throw new Error('workspace.worktrees() runs git in the workspace like the user in a terminal; drop the outsideGit option.');
          const listed = await runGit(root, ['worktree', 'list', '--porcelain', '-z']);
          return listed.split('\0\0').filter((record) => record !== '').slice(1).map((record): WorktreeCheckout => {
            const fields = record.split('\0');
            const path = fields.find((field) => field.startsWith('worktree '))?.slice('worktree '.length);
            if (path === undefined) throw new Error(`git worktree list returned a checkout without a path: ${JSON.stringify(record)}`);
            return {
              path,
              expectMissing: (file) => base.step(
                `检查工作树 ${path} 中没有 ${file}`,
                async () => {
                  expect(await readIfPresent(join(path, workspaceKey(file))), `worktree file ${file} should not exist`).toBeUndefined();
                },
                stepOptions({ action: 'worktree.expectMissing', args: [path, file] }, callerLocation()),
              ),
              read: (file) => base.step(DISK_TITLES.worktreeRead(path, file), () => readFile(join(path, workspaceKey(file)), 'utf8'), stepOptions({ action: 'worktree.read', args: [path, file] }, callerLocation())),
            };
          });
        }, stepOptions({ action: 'workspace.worktrees' }, callerLocation())),
    };
  }

  private workTreeSnapshot(root: string): Promise<DirectorySnapshot> {
    return snapshotDirectory(root, { skip: this.gitWorkspace ? ['.git'] : [] });
  }

  private async closingChecks(): Promise<Error | undefined> {
    try {
      await base.step(
        CLOSING_TITLE,
        async () => {
          const problems = await this.closingProblems();
          this.closing = { ran: true, problems };
          if (problems.length > 0) throw new Error(`The scenario body passed, but the closing checks failed:\n\n${problems.join('\n\n')}`);
        },
        { params: { action: 'closing' } },
      );
      return undefined;
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  private async diskChanges(): Promise<DiskChange[] | null> {
    const { home, baseline } = this;
    if (home === undefined || baseline === undefined) return null;
    const now = await this.workTreeSnapshot(home.workspace);
    return directoryChanges(baseline, now).map(({ path, kind }) => ({ path, kind, declared: this.declared.has(path) }));
  }

  private async attachRecordings(testInfo: TestInfo, clean: boolean): Promise<void> {
    if (!keepsRecordings(this.mode, clean)) return;
    const kept: RecordingStart[] = [];
    for (const recording of this.recordings) {
      await this.diagnostics.attach(testInfo, recording.name, { path: recording.path, contentType: recording.contentType });
      kept.push({ name: recording.name, startedAt: recording.startedAt });
    }
    this.kept = kept;
    const { home } = this;
    if (!clean || home === undefined) return;
    for (const record of await productRecords(home)) {
      if (record.name.startsWith(PRODUCT_LOG) && 'path' in record) await this.diagnostics.attach(testInfo, record.name, { path: record.path, contentType: 'text/plain' });
    }
  }

  private firstSendEvidence(): RecordData['firstSend'] {
    const call = this.calls[0];
    if (this.kind !== 'scenario' || call?.action !== 'send' || call.client !== 0) return null;
    const evidence = this.directSend?.result(this.model?.requests()[0]) ?? { state: 'not-dispatched' };
    const delayed = this.options.terminalLagMs || this.options.sessionLoadLagMs || this.options.serverMessageGapMs ||
      Object.values(this.options.mcp ?? {}).some(server => server.startupDelayMs || server.neverReady);
    return delayed ? { ...evidence, delayed: true } : evidence;
  }

  private async attachRecordData(testInfo: TestInfo, teardownStartedAt: number): Promise<void> {
    let disk: DiskChange[] | null;
    try {
      disk = await this.diskChanges();
    } catch {
      disk = null;
    }
    const options = this.options;
    for (const shutdown of this.desktopShutdown) {
      if (shutdown.context !== 'pending') continue;
      const description = `Playwright close still pending after ${shutdown.observedMs} ms on Desktop launch ${shutdown.launch}.`;
      testInfo.annotations.push({ type: 'unfinished close', description });
      console.warn(`[Desktop] ${testInfo.title} — ${description}`);
    }
    for (const { launch, pids } of this.windowsDesktop?.idleShells ?? []) {
      const description = `${pids.length} process(es) after Desktop launch ${launch}, stopped by the test: pid ${pids.join(', ')}.`;
      testInfo.annotations.push({ type: IDLE_SHELLS_LEFT, description });
      console.warn(`[Desktop] ${testInfo.title} — ${IDLE_SHELLS_LEFT}: ${description}`);
    }
    const timeout = this.model?.holdTimeout(this.bodyError);
    const data: RecordData = {
      holdTimeout: timeout && { ...timeout, teardownStartedAt, observedAt: performance.now() },
      firstSend: this.firstSendEvidence(),
      timeOrigin: Date.now() - performance.now(),
      launches: this.launches,
      steps: this.stepRequests,
      calls: this.calls,
      checks: [...this.checks],
      requests: this.model === undefined ? [] : requestSummaries(this.model),
      setup: {
        workspace: Object.keys(options.workspace ?? {}),
        folderLinks: options.folderLinks ?? {},
        homeFiles: Object.keys(options.homeFiles ?? {}),
        outsideFiles: Object.keys(options.outsideFiles ?? {}),
        git: options.outsideGit === undefined ? { branches: Object.keys(options.git?.branches ?? {}) } : null,
        clock: options.clock ?? null,
        provider: plainValue(options.provider ?? null),
        kimiModel: this.kimiModel,
        config: plainValue(typeof options.config === 'function' ? options.config(scenarioModels(this.kimiModel, options.provider)) : options.config ?? null),
        mcp: plainValue(
          Object.fromEntries(Object.entries(options.mcp ?? {}).map(([name, server]) => [name, { ...server, tools: server.tools.map((tool) => tool.name) }])),
        ),
        kimiAccount: options.kimiAccount ?? null,
        accountWeb: plainValue(options.accountWeb ?? null),
        workspaceTrust: options.workspaceTrust ?? null,
        args: options.args ?? null,
        kimiCliSession: options.kimiCliSession === undefined ? null : true,
        serverToken: options.serverToken ?? null,
        releaseChannel: options.releaseChannel ?? null,
        configEdits: [...this.configEdits],
      },
      disk,
      closing: this.closing,
      ...(this.desktopCommands ? { desktopCommands: this.desktopCommands } : {}),
      ...(this.desktopShutdown.length ? { desktopShutdown: this.desktopShutdown } : {}),
      ...(this.windowsDesktop ? { expectsDesktopCleanup: true } : {}),
      recordings: this.kept,
    };
    await this.diagnostics.attach(testInfo, RECORD_DATA, { body: JSON.stringify(data), contentType: 'application/json' });
  }

  private async closingProblems(): Promise<string[]> {
    const { home, model, driver, baseline } = this;
    if (home === undefined || model === undefined || driver === undefined || baseline === undefined) return [];
    const problems = await this.closeSecondClients();
    problems.push(...(await this.shutdownProblems(driver, () => driver.close())));
    if (this.interfaceChecks === 0) {
      problems.push('The scenario never checked the interface. Add at least one product.expectTool(), product.expectReply() or another product.expect…() check.');
    }
    for (const platform of this.exceptPlatforms) {
      if (![...this.performed].some((verb) => unavailableReason(verb, platform) !== undefined)) {
        problems.push(
          `The scenario leaves out ${platform} with exceptPlatforms, but none of the actions it used is unavailable there. exceptPlatforms only covers checks the driver cannot make on a platform; a failure the product causes there is a bug to record, not to leave out.`,
        );
      }
    }
    try {
      model.verify();
    } catch (error) {
      this.checks.add('model');
      problems.push(`The fake model reported problems:\n${problemOf(error)}`);
    }
    try {
      this.kimi?.verify();
    } catch (error) {
      this.checks.add('service');
      problems.push(`The fake Kimi services reported problems:\n${problemOf(error)}`);
    }
    const keys = [...new Set(model.promptCache().filter((entry) => entry.role === 'main' && entry.protocol !== 'google' && !entry.rejected).map((entry) => entry.cacheKey))];
    if (keys.length > this.conversations.length) {
      this.checks.add('cache');
      problems.push(
        `The product sent main requests under ${keys.length} prompt cache keys (${keys.map((key) => JSON.stringify(key ?? null)).join(', ')}), but the scenario used ${this.conversations.length} session(s). ` +
          'A provider reuses a cached prefix only under the same key, so every request of a session must keep its key, also after a restart.',
      );
    }
    const mainRequests = model.requests('main');
    const { batches, unmatched } = pastesByRequest(this.pastedImages, mainRequests);
    if (unmatched) {
      this.checks.add('image');
      problems.push(`Pasted image at main request ${unmatched.firstRequest} or later: no matching input arrived before the turn ended.`);
    }
    for (const [index, sources] of batches) {
      try {
        await checkPastedImages(sources, mainRequests[index]?.view.messages, model);
      } catch (error) {
        this.checks.add('image');
        problems.push(`Pasted image at main request ${index}: ${problemOf(error)}`);
      }
    }
    const rebuild = this.rebuildProblems(model);
    if (rebuild.length) this.checks.add('cache');
    problems.push(...rebuild);
    const changes = directoryChanges(this.expectedWorkspace(baseline), await this.workTreeSnapshot(home.workspace));
    if (changes.length > 0) {
      this.checks.add('workspace');
      problems.push(
        [
          'The workspace differs from what the scenario declared:',
          ...changes.map((change) => `- ${change.kind} ${change.path}`),
          'Declare every expected change with workspace.expectFile() or workspace.expectMissing(); every other file must stay untouched.',
        ].join('\n'),
      );
    }
    return problems;
  }

  private rebuildProblems(model: FakeModel): string[] {
    if (this.kind !== 'scenario') return [];
    const uncompared = uncomparedRebuilds(model.promptCache(), this.rebuilds);
    if (this.noRequestAfterRebuild !== undefined) {
      return uncompared.length > 0
        ? []
        : ['The scenario gives noRequestAfterRebuild, but after every rebuild of the history a later main request extended one sent before it. Remove the option.'];
    }
    return uncompared.map(
      (rebuild) =>
        `After step ${rebuild.step}, no main request extended a main request sent before it, so the prompt cache ledger never compared the rebuilt history with the history sent before. ` +
        'Send another message after the rebuild and let its turn finish, or give the scenario noRequestAfterRebuild with the reason it cannot.',
    );
  }

  private async attachTimings(testInfo: TestInfo, model: FakeModel): Promise<void> {
    if (this.startupMs !== undefined) await attachMetric(testInfo, 'e2e.startup.ready', { value: this.startupMs, unit: 'ms', kind: 'wallclock' });
    const send = this.firstSend;
    const request = send === undefined ? undefined : model.requests('main')[send.requestIndex];
    if (send !== undefined && request !== undefined && request.receivedAt < (this.actedAfterFirstSend ?? Number.POSITIVE_INFINITY)) {
      await attachMetric(testInfo, 'e2e.send.first_request', { value: request.receivedAt - send.at, unit: 'ms', kind: 'wallclock' });
    }
  }

  private async attachRebuildCoverage(testInfo: TestInfo, model: FakeModel): Promise<void> {
    const coverage = rebuildCoverage(model.promptCache(), this.rebuilds, (request) => historyFeatures(model.request(request).view.messages));
    await this.diagnostics.attach(testInfo, REBUILD_COVERAGE, { body: JSON.stringify(coverage), contentType: 'application/json' });
  }

  private expectedWorkspace(baseline: DirectorySnapshot): DirectorySnapshot {
    const expected: Record<string, string> = { ...baseline };
    for (const [path, digest] of this.declared) {
      if (digest === undefined) delete expected[path];
      else expected[path] = digest;
    }
    return expected;
  }

  private async closeSecondClients(): Promise<string[]> {
    const problems: string[] = [];
    for (const client of this.secondClients) {
      if (this.closedClients.has(client)) continue;
      if (client.kind === 'terminal') {
        const terminal = client.driver;
        this.closedClients.set(client, '');
        const closing = await this.shutdownProblems(terminal, () => terminal.close());
        if (terminal.processId() !== undefined) closing.push(...(await this.killProduct(terminal)));
        problems.push(...closing.map((problem) => `In the second terminal: ${problem}`));
        continue;
      }
      this.closedClients.set(client, await client.driver.describe().catch((error: unknown) => problemOf(error)));
      try {
        await client.driver.close();
      } catch (error) {
        problems.push(`The second tab did not close cleanly:\n${problemOf(error)}`);
      }
    }
    return problems;
  }

  private async attachDiagnostics(testInfo: TestInfo): Promise<void> {
    const { home, model, driver } = this;
    if (model !== undefined) {
      await this.diagnostics.attach(testInfo, 'model-requests', { body: JSON.stringify({ requests: fullRequests(model), problems: model.problems() }, null, 2), contentType: 'application/json' });
      await this.diagnostics.attach(testInfo, 'prompt-cache', {
        body: JSON.stringify({ problems: model.promptCacheProblems(), entries: model.promptCache() }, null, 2),
        contentType: 'application/json',
      });
    }
    for (const diagnostic of this.earlierDiagnostics) {
      if ('path' in diagnostic) await this.diagnostics.attach(testInfo, diagnostic.name, { path: diagnostic.path });
      else await this.diagnostics.attach(testInfo, diagnostic.name, { body: diagnostic.body, contentType: 'text/plain' });
    }
    for (const [index, client] of this.secondClients.entries()) {
      const attachment = `${OTHER_CLIENTS[client.kind].attachment}-${index + 1}`;
      if (client.kind === 'tab') {
        await this.diagnostics.attach(testInfo, attachment, { body: this.closedClients.get(client) ?? (await client.driver.describe().catch((error: unknown) => problemOf(error))), contentType: 'text/plain' });
        continue;
      }
      for (const diagnostic of await client.driver.diagnostics()) {
        const name = `${attachment}-${diagnostic.name}`;
        if ('path' in diagnostic) await this.diagnostics.attach(testInfo, name, { path: diagnostic.path });
        else await this.diagnostics.attach(testInfo, name, { body: diagnostic.body, contentType: 'text/plain' });
      }
    }
    if (driver !== undefined) {
      for (const diagnostic of await driver.diagnostics()) {
        if ('path' in diagnostic) await this.diagnostics.attach(testInfo, diagnostic.name, { path: diagnostic.path });
        else await this.diagnostics.attach(testInfo, diagnostic.name, { body: diagnostic.body, contentType: 'text/plain' });
      }
      const violations = await driver.networkViolations().catch((error: unknown) => [problemOf(error)]);
      await this.diagnostics.attach(testInfo, 'network-guard', { body: violations.join('\n'), contentType: 'text/plain' });
    }
    if (home === undefined) return;
    for (const { name, path } of await stallLogs(home.root)) await this.diagnostics.attach(testInfo, `${PRODUCT_LOG}${name}`, { path, contentType: 'text/plain' });
    for (const record of await productRecords(home)) {
      if ('path' in record) await this.diagnostics.attach(testInfo, record.name, { path: record.path, contentType: 'text/plain' });
      else await this.diagnostics.attach(testInfo, record.name, { body: record.body, contentType: 'text/plain' });
    }
  }
}

const test = base.extend<SurfaceOptions & { session: ScenarioSession }>({
  surface: [undefined, { option: true }],
  variant: [undefined, { option: true }],
  kimiModel: [undefined, { option: true }],
  session: async ({ surface, variant, kimiModel }, use, testInfo) => {
    if (surface === undefined) throw new Error(`The Playwright project must set use.surface to one of: ${ALL_SURFACES.join(', ')}`);
    if (variant !== undefined && VARIANTS[variant] !== surface) throw new Error(`The Playwright project runs ${surface}, but the variant ${variant} belongs to ${VARIANTS[variant]}.`);
    if (kimiModel === undefined) throw new Error(`The Playwright project must set use.kimiModel to one of: ${COMMON_MODELS.join(', ')}`);
    const session = new ScenarioSession(surface, variant, kimiModel);
    await use(session);
    await session.finish(testInfo);
  },
});

function assertScenarioOptions(title: string, options: ScenarioOptions): void {
  const fromEditor = Object.entries(options.mcp ?? {}).filter(([, server]) => server.from === 'editor');
  if (fromEditor.length > 0 && (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'acp')) {
    throw new Error(`Scenario "${title}" lets the editor pass MCP server(s) ${fromEditor.map(([name]) => name).join(', ')}, which only an ACP editor does; limit the scenario to ACP.`);
  }
  const fromPlugin = Object.entries(options.mcp ?? {}).filter(([, server]) => server.from === 'plugin' && server.deferred !== undefined);
  if (fromPlugin.length > 0) {
    throw new Error(`Scenario "${title}" sets deferred on MCP server(s) ${fromPlugin.map(([name]) => name).join(', ')} that a plugin declares; the plugin manifest decides that, not the config file.`);
  }
  if (fromEditor.some(([, server]) => server.deferred !== undefined)) {
    throw new Error(`Scenario "${title}" sets deferred on an MCP server the editor passes; an ACP editor cannot mark a server as deferred.`);
  }
  const stdioWithHttpOptions = Object.entries(options.mcp ?? {}).filter(([, server]) => server.transport === 'stdio' && (server.from !== undefined || server.oauth !== undefined || server.neverReady !== undefined || server.startupDelayMs !== undefined));
  if (stdioWithHttpOptions.length > 0) {
    throw new Error(`Scenario "${title}" gives stdio MCP server(s) ${stdioWithHttpOptions.map(([name]) => name).join(', ')} from, oauth, neverReady or startupDelayMs, which only the HTTP stand-in supports; the product starts a stdio server itself from the config file.`);
  }
  const outliving = Object.entries(options.mcp ?? {}).filter(([, server]) => server.outlivesItsInput !== undefined && server.transport !== 'stdio');
  if (outliving.length > 0) {
    throw new Error(`Scenario "${title}" sets outlivesItsInput on MCP server(s) ${outliving.map(([name]) => name).join(', ')} without transport: 'stdio'; only a server the product starts as its own process has an input to outlive.`);
  }
  const contradictory = Object.entries(options.mcp ?? {}).filter(([, server]) => server.neverReady !== undefined && server.startupDelayMs !== undefined);
  if (contradictory.length > 0) {
    throw new Error(`Scenario "${title}" gives MCP server(s) ${contradictory.map(([name]) => name).join(', ')} both startupDelayMs and neverReady; a server that never answers initialize has no startup delay.`);
  }
  if (options.args !== undefined) {
    if (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'tui') {
      throw new Error(`Scenario "${title}" passes command-line arguments, which only the terminal UI takes from the user; limit the scenario to TUI.`);
    }
    const owned = options.args.filter((arg) => DRIVER_ARGS.has(arg.split('=')[0] ?? arg));
    if (owned.length > 0) {
      throw new Error(`Scenario "${title}" passes ${owned.join(', ')}: the driver starts the product interactively and reopens it with --continue, so it owns these arguments.`);
    }
  }
  if (options.serverToken !== undefined && (!options.onlyOn?.length || options.onlyOn.some(surface => surface !== 'web' && surface !== 'desktop'))) {
    throw new Error(`Scenario "${title}" makes the user type the server token, which requires Web or Desktop connected to an external server.`);
  }
  if (options.withoutProject !== undefined && (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'web')) {
    throw new Error(`Scenario "${title}" starts without a project, which only the Web UI lets the user create from the page; Desktop creates one through the native folder picker. Limit the scenario to Web.`);
  }
  if (options.serverFolderTaken !== undefined && (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'desktop')) {
    throw new Error(`Scenario "${title}" keeps the local server from starting, which only Desktop answers with a failure page the user can retry from; the terminal UI and kimi acp start no local server, and kimi web exits. Limit the scenario to Desktop.`);
  }
  if (options.releaseChannel !== undefined && (!options.onlyOn?.length || options.onlyOn.some((surface) => surface !== 'web' && surface !== 'desktop'))) {
    throw new Error(`Scenario "${title}" picks a release channel, which only the Web and Desktop drivers start; limit the scenario to them.`);
  }
  if (options.releaseChannel !== undefined && options.serverToken !== undefined) {
    throw new Error(`Scenario "${title}" picks a release channel and an external server; the driver starts that server without the channel. Leave one of them out.`);
  }
  if (options.kimiCliSession !== undefined && (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'tui')) {
    throw new Error(`Scenario "${title}" migrates kimi-cli data, which only the terminal UI offers to do when it starts; limit the scenario to the TUI.`);
  }
  if (options.terminalLagMs !== undefined) {
    if (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'tui') {
      throw new Error(`Scenario "${title}" sets terminalLagMs, which only the terminal UI driver applies to what it reads; limit the scenario to TUI.`);
    }
    if (!Number.isInteger(options.terminalLagMs) || options.terminalLagMs <= 0) {
      throw new Error(`Scenario "${title}" sets terminalLagMs to ${options.terminalLagMs}; give a whole number of milliseconds above 0.`);
    }
  }
  if (options.sessionLoadLagMs !== undefined) {
    if (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'web') {
      throw new Error(`Scenario "${title}" sets sessionLoadLagMs, which only the Web driver applies to the session subscription; limit the scenario to Web.`);
    }
    if (!Number.isInteger(options.sessionLoadLagMs) || options.sessionLoadLagMs <= 0) {
      throw new Error(`Scenario "${title}" sets sessionLoadLagMs to ${options.sessionLoadLagMs}; give a whole number of milliseconds above 0.`);
    }
  }
  if (options.serverMessageGapMs !== undefined) {
    if (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'web') {
      throw new Error(`Scenario "${title}" sets serverMessageGapMs, which only the Web driver applies to what the server sends the page; limit the scenario to Web.`);
    }
    if (!Number.isInteger(options.serverMessageGapMs) || options.serverMessageGapMs <= 0) {
      throw new Error(`Scenario "${title}" sets serverMessageGapMs to ${options.serverMessageGapMs}; give a whole number of milliseconds above 0.`);
    }
  }
  if (
    options.serverMessagesCanBeHeld === true &&
    (options.onlyOn?.length !== 1 || options.onlyOn[0] !== 'web')
  ) {
    throw new Error(
      `Scenario "${title}" sets serverMessagesCanBeHeld, which only the Web driver can do to what the server sends the page; limit the scenario to Web.`,
    );
  }
  if (options.workspaceTrust !== undefined) {
    const { on, elsewhere } = TRUST_PROMPTS[options.workspaceTrust];
    const outside = SURFACES.filter((surface) => notApplicableReason(options, surface) === undefined && !on.includes(surface));
    if (outside.length > 0) {
      throw new Error(`Scenario "${title}" sets workspaceTrust: '${options.workspaceTrust}' but runs on ${outside.join(', ')}: ${elsewhere} Leave them out with except or onlyOn.`);
    }
  }
  if (options.onlyOn?.includes('print') && options.onlyOn.length > 1) {
    throw new Error(`Scenario "${title}" runs on print and ${options.onlyOn.filter((surface) => surface !== 'print').join(', ')}, which have no action in common; use secondTerminal() to go on in the terminal UI.`);
  }
  for (const [surface, reason] of Object.entries(options.except ?? {})) {
    if (reason.trim() === '') throw new Error(`Scenario "${title}" excludes ${surface} without a reason.`);
  }
  for (const [platform, reason] of Object.entries(options.exceptPlatforms ?? {})) {
    if (reason.trim() === '') throw new Error(`Scenario "${title}" excludes the ${platform} platform without a reason.`);
  }
  for (const [variant, reason] of Object.entries(options.exceptVariants ?? {})) {
    if (reason.trim() === '') throw new Error(`Scenario "${title}" excludes the ${variant} variant without a reason.`);
  }
  if (options.onlyOn !== undefined && (options.onlyOn.length === 0 || (options.reason ?? '').trim() === '')) {
    throw new Error(`Scenario "${title}" uses onlyOn; it must name at least one surface and give a reason.`);
  }
  if (options.onlyOn === undefined && options.reason !== undefined) {
    throw new Error(`Scenario "${title}" gives a reason without onlyOn; put per-surface reasons in except.`);
  }
  if (options.kimiAccount === 'only' && options.provider !== undefined) {
    throw new Error(`Scenario "${title}" makes the Kimi account the only provider, so the product has no configured provider; the account's model takes the place of provider.`);
  }
  if (options.accountWeb !== undefined && options.kimiAccount === undefined) {
    throw new Error(`Scenario "${title}" declares accountWeb, the search results and pages of the Kimi account, without the kimiAccount option.`);
  }
  if (options.noRequestAfterRebuild?.trim() === '') {
    throw new Error(`Scenario "${title}" gives noRequestAfterRebuild without a reason.`);
  }
}

function notApplicableReason(options: ScenarioOptions, surface: Surface): string | undefined {
  const excluded = options.except?.[surface];
  if (excluded !== undefined) return excluded;
  if (surface === 'print' && options.onlyOn?.includes(surface) !== true) return absenceReason('send', surface);
  return options.onlyOn === undefined || options.onlyOn.includes(surface) ? undefined : options.reason;
}

function platformExclusion(options: ScenarioOptions): string | undefined {
  if ((options.clipboard || (options.windowsClipboard && process.platform === 'win32')) && !hostedClipboard()) return 'Clipboard tests run only on disposable GitHub-hosted runners.';
  const reasons: Readonly<Partial<Record<string, string>>> = options.exceptPlatforms ?? {};
  return reasons[process.platform];
}

function exclusions(options: ScenarioOptions): { type: string; description: string }[] {
  const surfaces = ALL_SURFACES.flatMap((surface) => {
    const reason = notApplicableReason(options, surface);
    return reason === undefined ? [] : [{ type: EXCLUSIONS.surface, description: `${surface}: ${reason}` }];
  });
  const platforms = Object.entries(options.exceptPlatforms ?? {}).map(([platform, reason]) => ({ type: EXCLUSIONS.platform, description: `${platform}: ${reason}` }));
  const variants = Object.entries(options.exceptVariants ?? {}).map(([variant, reason]) => ({ type: EXCLUSIONS.variant, description: `${variant}: ${reason}` }));
  return [...surfaces, ...platforms, ...variants];
}

function definedAt(): { type: string; description: string }[] {
  const location = callerLocation();
  if (location === undefined) return [];
  const path = location.file.replaceAll('\\', '/');
  return [{ type: DEFINED_AT, description: `${path.slice(path.lastIndexOf('/tests/e2e/') + '/tests/e2e/'.length)}:${location.line}` }];
}

function register(title: string, options: ScenarioOptions, body: RunningBody, frames: FramePolicy, kind: CaseKind, target?: SelfTestTarget): void {
  assertScenarioOptions(title, options);
  const annotation = [...definedAt(), ...exclusions(options)];
  if (target) annotation.push({ type: SELF_TEST, description: `${target.verb} ${target.kind}` });
  test(title, { annotation }, async ({ surface, variant, session }, testInfo) => {
    const reason = surface === undefined ? undefined : notApplicableReason(options, surface);
    testInfo.skip(reason !== undefined, `not applicable on ${String(surface)}: ${String(reason)}`);
    const platformReason = platformExclusion(options);
    testInfo.skip(platformReason !== undefined, `not applicable on ${process.platform}: ${String(platformReason)}`);
    const variantReason = variant === undefined ? undefined : options.exceptVariants?.[variant];
    testInfo.skip(variantReason !== undefined, `not applicable on ${String(variant)}: ${String(variantReason)}`);
    const selfTestVerb = target?.verb;
    const needsExternalServer = surface === 'desktop' && (selfTestVerb === 'stopServer' || selfTestVerb === 'startServer' || selfTestVerb === 'sendWithoutServer');
    const context = await session.start(needsExternalServer ? { ...options, serverToken: 'typed' } : options, frames, kind, testInfo);
    try {
      if (options.browserSite === true) {
        await session.runBrowser(context, body, testInfo.timeout);
      } else {
        await body(context);
      }
    } catch (error) {
      session.bodyError = error;
      throw error;
    }
  });
}

export function scenario<const O extends ScenarioOptions>(title: string, options: O, body: ScenarioBody<RunsOn<O>>): void {
  register(title, options, body as unknown as RunningBody, 'every-step', 'scenario');
}

function selfTestFile(verb: Verb): string {
  return `${verb.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}.spec.ts`;
}

function withinVerb(verb: Verb, title: string, given: ScenarioOptions): ScenarioOptions {
  const spec = verbSpec(verb);
  const options = spec.unavailableOn === undefined ? given : { ...given, exceptPlatforms: { ...spec.unavailableOn, ...given.exceptPlatforms } };
  if (spec.on.includes('print')) return { ...options, onlyOn: spec.on, reason: `${verb}() exists only here: ${absenceReason(verb, 'tui')}` };
  const absent = SURFACES.filter((surface) => !spec.on.includes(surface));
  if (absent.length === 0) return options;
  if (options.onlyOn !== undefined) {
    const outside = options.onlyOn.filter((surface) => !spec.on.includes(surface));
    if (outside.length > 0) throw new Error(`Self-test "${title}" runs on ${outside.join(', ')}, where ${verb}() does not exist.`);
    return options;
  }
  const reasons = absent.map((surface) => [surface, `${verb}() does not exist here: ${absenceReason(verb, surface)}`]);
  return { ...options, except: { ...Object.fromEntries(reasons), ...options.except } };
}

export function selfTestCase<const O extends ScenarioOptions, S extends Surface = InteractiveSurface>(options: O, run: ScenarioBody<RunsOn<O>>): SelfTestCase<S> {
  return { ...options, run: run as unknown as ScenarioBody<S> };
}

export function selfTest<V extends Verb>(verb: V, suite: SelfTestSuite<SurfacesOf<V>>): void {
  const surfaces = ALL_SURFACES.filter((surface) => verbOn(verb, surface));
  for (const kind of SELF_TEST_KINDS) {
    const cases = Object.entries(suite[kind]).map(([title, { run, ...options }]) => {
      const name = `${verb} ${kind}: ${title}`;
      return { name, run, options: withinVerb(verb, name, options) };
    });
    for (const { name, options } of cases) assertScenarioOptions(name, options);
    const uncovered = surfaces.filter((surface) => cases.every(({ options }) => notApplicableReason(options, surface) !== undefined));
    if (uncovered.length > 0) {
      throw new Error(`The ${verb} self-test has no ${kind} case on: ${uncovered.join(', ')}. Every user action needs both kinds on every surface where it exists.`);
    }
    for (const { name, run, options } of cases) register(name, options, run as unknown as RunningBody, 'on-failure', 'self-test', { verb, kind });
  }
}

export function selfTestCoverage(): void {
  test('every user action has a self-test file that declares its positive and negative cases', () => {
    const missing = VERB_NAMES.filter((verb) => {
      const file = join(SELF_TEST_DIRECTORY, selfTestFile(verb));
      return !existsSync(file) || !readFileSync(file, 'utf8').includes(`selfTest('${verb}',`);
    });
    expect(
      missing.map((verb) => `${verb}: expected self-test/${selfTestFile(verb)} to call selfTest('${verb}', …)`),
      'user actions without a self-test',
    ).toEqual([]);
  });
}

function compactionRoleOf({ view }: RequestFacts): BuiltInLaneName | undefined {
  return view.messages.at(-1)?.text.includes(COMPACTION_REQUEST) === true ? 'compaction' : undefined;
}

function configuredModelOf(config: KimiConfig): string | undefined {
  return config.defaultModel === undefined ? undefined : config.models?.[config.defaultModel]?.model;
}

function changedConfigSections(before: KimiConfig, after: KimiConfig): string[] {
  const changed = (left: object, right: object): string[] => {
    const was = new Map(Object.entries(left));
    const is = new Map(Object.entries(right));
    return [...new Set([...was.keys(), ...is.keys()])].filter((key) => JSON.stringify(was.get(key)) !== JSON.stringify(is.get(key)));
  };
  return [...changed(before, after).filter((key) => key !== 'extra' && key !== 'raw'), ...changed(before.extra ?? {}, after.extra ?? {})];
}

async function installReleasedSession(home: TestHome, version: true | string): Promise<ReleasedSession> {
  const corpus = version === true ? await latestRichCorpus() : await releasedCorpus(version);
  await installCorpus(corpus, home);
  const id = corpus.manifest.sessionId;
  const recipe = recipeOf(corpus);
  if (recipe === 'interactive-tools') {
    const stateFile = Object.keys(corpus.manifest.files).find((name) => name.startsWith('sessions/') && name.split('/').length === 4 && name.endsWith('/state.json'));
    if (stateFile === undefined) throw new Error(`Corpus ${corpus.version} has no session state.json`);
    const state = JSON.parse(await installedCorpusText(corpus, stateFile, home)) as { title?: string };
    return {
      id,
      title: state.title || id,
      lastAnswer: TOOL_INTERACTIVE_LAST_ANSWER,
      continuePrompt: RICH_CONTINUE_PROMPT,
      continueAnswer: RICH_CONTINUE_ANSWER,
    };
  }
  return {
    id,
    title: recipe === 'rich' ? id : RELEASED_PROMPT,
    lastAnswer: recipe === 'rich' ? RICH_FINAL_ANSWER : RELEASED_ANSWER,
    continuePrompt: RICH_CONTINUE_PROMPT,
    continueAnswer: RICH_CONTINUE_ANSWER,
  };
}
