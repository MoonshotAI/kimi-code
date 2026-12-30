import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import type { BrowserContext, Page } from '@playwright/test';

import type { FirstSendObserver } from '../support/first-send';
import type { DriverEvidence } from '../support/record-data';
import type { ApprovalExpectation, ApproveOptions, ChangesBaseAnswer, ChangesCommentLines, ChangesCommentPlace, ChangesFreshness, ChangesScope, ChangesWidth, ClickBeforeTyping, Control, CustomProvider, Diagnostic, DialogPicture, FeedbackOptions, Frame, GitChanges, GoalAction, GoalControl, GoalState, InstallPluginOptions, InterfaceLanguage, KimiAccount, PermissionMode, PictureColor, PlanModeState, ProjectDeletion, ProjectFileRow, ProjectRole, ProjectSettings, ProjectWorktreeRow, ProviderEdit, ReopenState, ReplyFeedback, ReplyRating, RoleChange, ScriptReview, SessionBadge, SessionListView, SignInEnding, SubagentConversation, SubagentExpectation, SurfaceDriver, SwarmMemberStatus, SwarmModeState, TakeOverAnswer, TaskExpectation, TaskPanelExpectation, ThreadAnswerPlace, ThreadExpectation, TodoItem, ToolExpectation, TurnChanges, UiExtensionsState, WorktreeRecovery } from '../support/verbs';
import { REPLAY_TYPES, TRACE, type Recording } from '../support/replay';
import type { NoticeWindow } from './notices';
import type { PageObserver } from './page-observer';
import { OUTSIDE_THREADS, RendererSurface, WELCOME_DIALOG, type MenuPage } from './renderer';

const TRUST_DIALOG = 'Trust this project';

const OFFLINE_RULES = 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1';
export const SERVER_TOKEN_DIALOG = 'Server token required';
export const OFFLINE_NAMES = `--host-resolver-rules=${OFFLINE_RULES}`;
export const LAN_HOSTNAME = 'kimi-host.test';
export const OFFLINE_NAMES_WITH_LAN_HOST = [`--host-resolver-rules=MAP ${LAN_HOSTNAME} 127.0.0.1, ${OFFLINE_RULES}`, '--proxy-server=direct://'];

const LOCAL_SCHEMES = new Set(['app:', 'file:', 'data:', 'blob:', 'about:', 'devtools:', 'chrome:']);
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);
export const LOOPBACK_AND_LAN_HOSTS: ReadonlySet<string> = new Set([...LOOPBACK_HOSTS, LAN_HOSTNAME]);

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reachesBeyondThisMachine(url: string, localHosts: ReadonlySet<string>): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return true;
  }
  return !LOCAL_SCHEMES.has(target.protocol) && !localHosts.has(target.hostname);
}

function pageName(url: string): string {
  const path = URL.canParse(url) ? new URL(url).pathname : '';
  const last = path.split('/').findLast((part) => part !== '');
  return last === undefined ? 'page' : last.replace(/\.html$/, '').replaceAll(/[^\w.-]+/g, '_');
}

export abstract class PageDriver implements SurfaceDriver<'desktop' | 'web'> {
  protected readonly beyond: string[] = [];
  protected readonly trace: string;
  protected readonly context: BrowserContext;
  private readonly pageErrors: string[] = [];
  private readonly name: string;
  private readonly root: string;
  private readonly launch: number;
  private tracing = false;
  private traceStartedAt: number | undefined;
  private grouped = false;
  private traceProblem: string | undefined;
  private readonly opened: { readonly page: Page; readonly startedAt: number }[] = [];
  private renderer: RendererSurface | undefined;
  private page: Page | undefined;
  private lastPage = 'The page never became ready.';
  private readonly signInAccount: KimiAccount | undefined;
  private readonly localHosts: ReadonlySet<string>;
  private readonly picture: PageObserver | undefined;
  private unfinishedSetup: (() => Promise<void>) | undefined;

  protected constructor(context: BrowserContext, root: string, name: string, launch: number, account: KimiAccount | undefined, localHosts = LOOPBACK_HOSTS, picture?: PageObserver) {
    this.context = context;
    this.name = name;
    this.root = root;
    this.launch = launch;
    this.signInAccount = account;
    this.localHosts = localHosts;
    this.picture = picture;
    this.trace = join(root, `${name}-${launch}-trace.zip`);
    context.on('request', (request) => {
      if (reachesBeyondThisMachine(request.url(), this.localHosts)) this.beyond.push(`${request.method()} ${request.url()}`);
    });
    context.on('weberror', (event) => {
      const error = event.error();
      this.pageErrors.push(error.stack ?? error.message);
    });
    context.on('page', (page) => {
      this.opened.push({ page, startedAt: performance.now() });
      this.watchSockets(page);
    });
    for (const page of context.pages()) {
      this.opened.push({ page, startedAt: performance.now() });
      this.watchSockets(page);
    }
  }

  abstract close(): Promise<void>;

  abstract quitDuringTurn(): Promise<void>;

  abstract reopenState(): ReopenState;

  abstract kill(): Promise<void>;

  abstract processId(): number | undefined;

  abstract networkViolations(): Promise<readonly string[]>;

  abstract diagnostics(): Promise<readonly Diagnostic[]>;

  protected abstract openedInBrowser(): readonly string[];

  protected abstract visitSignInPage(url: string): Promise<void>;

  protected abstract leaveSignInPage(url: string): Promise<void>;

  protected abstract titleInBrowser(url: string): Promise<string>;

  protected abstract approveInBrowser(url: string): Promise<void>;

  protected abstract closeInBrowser(url: string): Promise<void>;

  private readonly answeredInBrowser = new Set<string>();

  async signIn(ending: SignInEnding = 'signed-in'): Promise<void> {
    await this.window().signIn(ending);
    if (ending !== 'signed-in') return;
    const finish = this.unfinishedSetup;
    this.unfinishedSetup = undefined;
    if (finish !== undefined) await finish();
  }

  signOut(): Promise<void> {
    return this.window().signOut();
  }

  sendFeedback(text: string, options: FeedbackOptions = {}): Promise<void> {
    return this.window().sendFeedback(text, options);
  }

  rateReply(reply: string, rating: ReplyRating, feedback?: ReplyFeedback): Promise<void> {
    return this.window().rateReply(reply, rating, feedback);
  }

  startProject(name: string): Promise<void> {
    return this.window().startProject(name);
  }

  openProject(name: string): Promise<void> {
    return this.window().openProject(name);
  }

  expectThreads(threads: readonly ThreadExpectation[], control?: Control<readonly ThreadExpectation[]>): Promise<void> {
    return this.window().expectThreads(threads, control);
  }

  sendInThread(title: string, text: string, reply: string): Promise<void> {
    return this.window().sendInThread(title, text, reply);
  }

  answerThread(title: string, option: string, from: ThreadAnswerPlace): Promise<void> {
    return this.window().answerThread(title, option, from);
  }

  expectProjectLine(text: string, control?: Control<string>): Promise<void> {
    return this.window().expectProjectLine(text, control);
  }

  followProjectLine(text: string, thread: string): Promise<void> {
    return this.window().followProjectLine(text, thread);
  }

  continueThreads(): Promise<void> {
    return this.window().continueThreads();
  }

  addProjectFolder(folder: string): Promise<void> {
    return this.window().addProjectFolder(folder, this.name === 'desktop' ? 'drop' : 'path');
  }

  expectProjectFiles(files: readonly ProjectFileRow[], control?: Control<readonly ProjectFileRow[]>): Promise<void> {
    return this.window().expectProjectFiles(files, control);
  }

  createRole(role: ProjectRole): Promise<void> {
    return this.window().createRole(role);
  }

  expectRole(role: ProjectRole, control?: Control<ProjectRole>): Promise<void> {
    return this.window().expectRole(role, control);
  }

  changeRoleByPrompt(name: string, text: string): Promise<void> {
    return this.window().changeRoleByPrompt(name, text);
  }

  expectRoleChange(role: string, change: RoleChange, control?: Control<RoleChange>): Promise<void> {
    return this.window().expectRoleChange(role, change, control);
  }

  writeMemoryNote(file: string, text: string): Promise<void> {
    return this.window().writeMemoryNote(file, text);
  }

  changeProjectSettings(settings: ProjectSettings): Promise<void> {
    return this.window().changeProjectSettings(settings);
  }

  expectProjectSettings(settings: ProjectSettings, control?: Control<ProjectSettings>): Promise<void> {
    return this.window().expectProjectSettings(settings, control);
  }

  expectProjects(names: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectProjects(names, control);
  }

  archiveProject(name: string): Promise<void> {
    return this.window().archiveProject(name);
  }

  deleteProject(name: string, says: ProjectDeletion): Promise<void> {
    return this.window().deleteProject(name, says);
  }

  forwardToThread(title: string, text: string): Promise<void> {
    return this.window().forwardToThread(title, text);
  }

  queueInThread(title: string, text: string): Promise<void> {
    return this.window().queueInThread(title, text);
  }

  commandInThread(title: string, command: string): Promise<void> {
    return this.window().commandInThread(title, command);
  }

  expectThreadCommands(title: string, names: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectThreadCommands(title, names, control);
  }

  sendNowInThread(title: string, text: string): Promise<void> {
    return this.window().sendNowInThread(title, text);
  }

  expectThreadAt(title: string, text: string): Promise<void> {
    return this.window().expectThreadAt(title, text);
  }

  returnToProjectChat(title: string, text: string): Promise<void> {
    return this.window().returnToProjectChat(title, text);
  }

  openThread(title: string): Promise<void> {
    return this.window().openThread(title);
  }

  expectProjectWorktrees(rows: readonly ProjectWorktreeRow[], control?: Control<readonly ProjectWorktreeRow[]>): Promise<void> {
    return this.window().expectProjectWorktrees(rows, control);
  }

  expectManagedWorktrees(project: string, titles: readonly string[]): Promise<void> {
    return this.window().expectManagedWorktrees(project, titles);
  }

  markThreadDone(title: string): Promise<void> {
    return this.window().markThreadDone(title);
  }

  mergeThreads(titles: readonly string[]): Promise<void> {
    return this.window().mergeThreads(titles);
  }

  removeProjectWorktree(title: string, files: readonly string[], choice: 'cancel' | 'remove'): Promise<void> {
    return this.window().removeProjectWorktree(title, files, choice);
  }

  deleteThread(title: string, files: readonly string[], choice: 'cancel' | 'delete'): Promise<void> {
    return this.window().deleteThread(title, files, choice);
  }

  writeSetupScript(text: string): Promise<void> {
    return this.window().writeSetupScript(text);
  }

  expectSetupScript(status: string, control?: Control<string>): Promise<void> {
    return this.window().expectSetupScript(status, control);
  }

  reviewSetupScript(review: ScriptReview, choice: 'use' | 'keep'): Promise<void> {
    return this.window().reviewSetupScript(review, choice);
  }

  takeOverThreadPage(title: string): Promise<void> {
    return this.window().takeOverThreadPage(title);
  }

  handBackThreadPage(title: string): Promise<void> {
    return this.window().handBackThreadPage(title);
  }

  switchLanguage(language: InterfaceLanguage): Promise<void> {
    return this.window().switchLanguage(language);
  }

  startChineseProject(name: string): Promise<void> {
    return this.window().startChineseProject(name);
  }

  expectQueuedInThread(title: string, texts: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectQueuedInThread(title, texts, control);
  }

  quoteReply(word: string, text: string): Promise<void> {
    return this.window().quoteReply(word, text);
  }

  commentOnReply(word: string, comment: string): Promise<void> {
    return this.window().commentOnReply(word, comment);
  }

  cancelBusySend(): Promise<void> {
    return this.window().cancelBusySend();
  }

  editPastedText(original: string, edited: string, preview: string): Promise<void> {
    return this.window().editPastedText(original, edited, preview);
  }

  pasteSessionLink(title: string, text: string): Promise<void> {
    return this.window().pasteSessionLink(title, text);
  }

  followSessionLink(title: string): Promise<void> {
    return this.window().followSessionLink(title);
  }

  send(text: string, first?: FirstSendObserver): Promise<void> {
    return this.window().send(text, first);
  }

  queue(text: string, evidence?: DriverEvidence): Promise<void> {
    return this.window().queue(text, evidence);
  }

  sendSkillWithGoalArmed(name: string, args?: string): Promise<void> {
    return this.window().sendSkillWithGoalArmed(name, args);
  }

  queueRefused(command: string, notice: string): Promise<void> {
    return this.window().queueRefused(command, notice);
  }

  queueSkill(name: string, args?: string, entry?: 'picked' | 'typed', file?: string): Promise<void> {
    return this.window().queueSkill(name, args, entry, file);
  }

  steer(text: string): Promise<void> {
    return this.window().steer(text);
  }

  steerOffline(text: string, attachment?: string): Promise<void> {
    return this.window().steerOffline(text, attachment);
  }

  approve(options?: ApproveOptions): Promise<void> {
    return this.window().approve(options);
  }

  reject(): Promise<void> {
    return this.window().reject();
  }

  rejectWithFeedback(feedback: string): Promise<void> {
    return this.window().rejectWithFeedback(feedback);
  }

  expectApproval(expectation: ApprovalExpectation): Promise<void> {
    return this.window().expectApproval(expectation);
  }

  approvePlan(approach?: string): Promise<void> {
    return this.window().approvePlan(approach);
  }

  revisePlan(feedback: string): Promise<void> {
    return this.window().revisePlan(feedback);
  }

  rejectPlanAndExit(): Promise<void> {
    return this.window().rejectPlanAndExit();
  }

  expectPlanReview(text: string, control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectPlanReview(text, control);
  }

  answer(option: string): Promise<void> {
    return this.window().answer(option);
  }

  answerSeveral(options: readonly string[]): Promise<void> {
    return this.window().answerSeveral(options);
  }

  answerEach(options: readonly string[]): Promise<void> {
    return this.window().answerEach(options);
  }

  answerOther(text: string): Promise<void> {
    return this.window().answerOther(text);
  }

  dismissQuestion(): Promise<void> {
    return this.window().dismissQuestion();
  }

  setPermissionMode(mode: PermissionMode): Promise<void> {
    return this.window().setPermissionMode(mode);
  }

  switchModel(name: string): Promise<void> {
    return this.window().switchModel(name);
  }

  switchModelDuringTurn(name: string): Promise<void> {
    return this.window().switchModelDuringTurn(name);
  }

  editGlobalInstructions(previous: string, draft: string, action: 'save' | 'discard'): Promise<void> {
    return this.window().editGlobalInstructions(previous, draft, action);
  }

  setSubagentModel(name: string): Promise<void> {
    return this.window().setSubagentModel(name);
  }

  setThinkingEffort(effort: string): Promise<void> {
    return this.window().setThinkingEffort(effort);
  }

  installPlugin(name: string, options?: InstallPluginOptions): Promise<void> {
    return this.window().installPlugin(name, options);
  }

  setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    return this.window().setPluginEnabled(name, enabled);
  }

  uninstallPlugin(name: string): Promise<void> {
    return this.window().uninstallPlugin(name);
  }

  authorizeMcp(server: string): Promise<void> {
    return this.window().authorizeMcp(server);
  }

  closeAuthorizationPage(app: string): Promise<void> {
    return this.window().closeAuthorizationPage(app);
  }

  connectPluginApp(plugin: string, app: string): Promise<void> {
    return this.window().connectPluginApp(plugin, app);
  }

  stop(evidence?: DriverEvidence): Promise<void> {
    if (this.page !== undefined) this.picture?.withdrawing(this.page, 'stop');
    return this.window().stop(evidence);
  }

  waitIdle(): Promise<void> {
    return this.window().waitIdle();
  }

  expectTool(expectation: ToolExpectation): Promise<void> {
    return this.window().expectTool(expectation);
  }

  expectReply(text: string, evidence?: DriverEvidence): Promise<void> {
    return this.window().expectReply(text, evidence);
  }

  expectReplyPicture(alt: string, color: PictureColor): Promise<void> {
    return this.window().expectReplyPicture(alt, color);
  }

  expectError(text: string): Promise<void> {
    return this.window().expectError(text);
  }

  expectAbsent(text: string): Promise<void> {
    return this.window().expectAbsent(text);
  }

  continue(): Promise<void> {
    return this.window().continue();
  }

  expectTranscript(...args: Parameters<RendererSurface['expectTranscript']>): Promise<void> {
    return this.window().expectTranscript(...args);
  }

  expectNotice(text: string): Promise<void> {
    return this.window().expectNotice(text);
  }

  undo(prompt?: string): Promise<void> {
    if (this.page !== undefined) this.picture?.withdrawing(this.page, 'undo');
    return this.window().undo(prompt);
  }

  steerQueued(): Promise<void> {
    return this.window().steerQueued();
  }

  expectQueued(text: string): Promise<void> {
    return this.window().expectQueued(text);
  }

  expectRetrying(attempt: number): Promise<void> {
    return this.window().expectRetrying(attempt);
  }

  expectContextUsage(tokens: number, window?: number): Promise<void> {
    return this.window().expectContextUsage(tokens, window);
  }

  background(): Promise<void> {
    return this.window().background();
  }

  expectTask(expectation: TaskExpectation, control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectTask(expectation, control);
  }

  openTask(description: string): Promise<void> {
    return this.window().openTask(description);
  }

  expectTaskPanel(expectation: TaskPanelExpectation, control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectTaskPanel(expectation, control);
  }

  expectSubagents(agents: readonly SubagentExpectation[], control?: Control<readonly SubagentExpectation[]>): Promise<void> {
    return this.window().expectSubagents(agents, control);
  }

  expectSubagentConversation(description: string, conversation: SubagentConversation, control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectSubagentConversation(description, conversation, control);
  }

  expectTodos(todos: readonly TodoItem[], control?: Control<readonly TodoItem[]>): Promise<void> {
    return this.window().expectTodos(todos, control);
  }

  stopTask(description: string): Promise<void> {
    return this.window().stopTask(description);
  }

  expectStopped(): Promise<void> {
    return this.window().expectStopped();
  }

  recallPrevious(): Promise<void> {
    return this.window().recallPrevious();
  }

  submit(text: string): Promise<void> {
    return this.window().submit(text);
  }

  expectComposer(text: string): Promise<void> {
    return this.window().expectComposer(text);
  }

  newSession(): Promise<void> {
    return this.window().newSession();
  }

  sendToBlockedWorktree(text: string): Promise<void> {
    return this.window().sendToBlockedWorktree(text);
  }

  expectWorktreeWrite(checkout: string, file: string): Promise<void> {
    return this.window().expectWorktreeWrite(checkout, file);
  }

  resolveWorktreeFailure(choice: WorktreeRecovery): Promise<void> {
    return this.window().resolveWorktreeFailure(choice);
  }

  refreshWorktrees(sizesMB: Readonly<Record<string, number>>, totalMB: number, open?: string): Promise<void> {
    return this.window().refreshWorktrees(sizesMB, totalMB, open);
  }

  newWorktreeSession(): Promise<void> {
    return this.window().newWorktreeSession();
  }

  deleteWorktree(choice: 'keep' | 'delete', uncommittedFiles: number): Promise<void> {
    return this.window().deleteWorktree(choice, uncommittedFiles);
  }

  fork(): Promise<void> {
    return this.window().fork();
  }

  forkAfter(reply: string): Promise<void> {
    return this.window().forkAfter(reply);
  }

  deleteSession(title: string): Promise<void> {
    return this.window().deleteSession(title);
  }

  archiveSession(title: string): Promise<void> {
    return this.window().archiveSession(title);
  }

  undoArchive(): Promise<void> {
    return this.window().undoArchive();
  }

  restoreSession(title: string): Promise<void> {
    return this.window().restoreSession(title);
  }

  expectSessions(titles: readonly string[], control?: Control<readonly string[]>): Promise<void> {
    return this.window().expectSessions(titles, control);
  }

  expectSessionTarget(reply: string, sessionId: string, replyId?: string): Promise<void> {
    return this.window().expectSessionTarget(reply, sessionId, replyId);
  }

  expectSessionBadge(title: string, badge: SessionBadge): Promise<void> {
    return this.window().expectSessionBadge(title, badge);
  }

  removeWorkspace(): Promise<void> {
    return this.window().removeWorkspace();
  }

  renameProject(from: string, to: string): Promise<void> {
    return this.window().renameProject(from, to);
  }

  setProjectPinned(name: string, pinned: boolean): Promise<void> {
    return this.window().setProjectPinned(name, pinned);
  }

  importProjectDirectory(directory: string): Promise<void> {
    return this.window().importProjectDirectory(directory);
  }

  newSessionByKey(): Promise<void> {
    return this.window().newSessionByKey();
  }

  switchSessionByKey(direction: 'previous' | 'next', title: string): Promise<void> {
    return this.window().switchSessionByKey(direction, title);
  }

  renameListedSession(from: string, to: string): Promise<void> {
    return this.window().renameListedSession(from, to);
  }

  setSessionListView(view: SessionListView): Promise<void> {
    return this.window().setSessionListView(view);
  }

  expectSessionListView(view: SessionListView): Promise<void> {
    return this.window().expectSessionListView(view);
  }

  foldProject(name: string): Promise<void> {
    return this.window().foldProject(name);
  }

  expectProjectFolded(name: string, folded: boolean): Promise<void> {
    return this.window().expectProjectFolded(name, folded);
  }

  dragPinnedSession(title: string, place: 'above' | 'below', other: string): Promise<void> {
    return this.window().dragPinnedSession(title, place, other);
  }

  expectPinnedOrder(titles: readonly string[]): Promise<void> {
    return this.window().expectPinnedOrder(titles);
  }

  switchPanelTab(title: string, line: string): Promise<void> {
    return this.window().switchPanelTab(title, line);
  }

  closePanelTab(title: string): Promise<void> {
    return this.window().closePanelTab(title);
  }

  expectPanelTabs(titles: readonly string[], active?: string): Promise<void> {
    return this.window().expectPanelTabs(titles, active);
  }

  expectOpenFile(line: string): Promise<void> {
    return this.window().expectOpenFile(line);
  }

  expandPanel(): Promise<void> {
    return this.window().expandPanel();
  }

  restorePanelByKey(): Promise<void> {
    return this.window().restorePanelByKey();
  }

  searchTreeFile(query: string, path: string, line: string): Promise<void> {
    return this.window().searchTreeFile(query, path, line);
  }

  findInConversation(query: string, matches: readonly string[]): Promise<void> {
    return this.window().findInConversation(query, matches);
  }

  newProject(folder: string, ...more: readonly string[]): Promise<void> {
    return this.window().newProject(folder, ...more);
  }

  chooseDraftProject(project: string): Promise<void> {
    return this.window().chooseDraftProject(project);
  }

  newSessionIn(project: string): Promise<void> {
    return this.window().newSessionIn(project);
  }

  showMoreSessions(project: string): Promise<void> {
    return this.window().showMoreSessions(project);
  }

  approveByKey(options?: ApproveOptions): Promise<void> {
    return this.window().approveByKey(options);
  }

  rejectByKey(): Promise<void> {
    return this.window().rejectByKey();
  }

  stopByKey(): Promise<void> {
    return this.window().stopByKey();
  }

  answerByKey(options: readonly string[]): Promise<void> {
    return this.window().answerByKey(options);
  }

  dropFile(path: string, text: string): Promise<void> {
    return this.window().dropFile(path, text);
  }

  submitPastes(text: string, times: number): Promise<void> {
    return this.window().submitPastes(text, times);
  }

  resendFewerPastes(kept: number): Promise<void> {
    return this.window().resendFewerPastes(kept);
  }

  openLinkedFile(link: string, line: string): Promise<void> {
    return this.window().openLinkedFile(link, line);
  }

  openSentAttachment(name: string, line: string): Promise<void> {
    return this.window().openSentAttachment(name, line);
  }

  previewTreeFile(path: string, line: string, switchTo?: string): Promise<void> {
    return this.window().previewTreeFile(path, line, switchTo);
  }

  reopenFilesPanel(line: string): Promise<void> {
    return this.window().reopenFilesPanel(line);
  }

  sendTreeFile(path: string, text: string): Promise<void> {
    return this.window().sendTreeFile(path, text);
  }

  addWorkspace(): Promise<void> {
    return this.window().addWorkspace();
  }

  pinSession(): Promise<void> {
    return this.window().pinSession();
  }

  expectPinned(): Promise<void> {
    return this.window().expectPinned();
  }

  expectComposerLayout(): Promise<void> {
    return this.window().expectComposerLayout();
  }

  expectTurnChanges(files: TurnChanges, control?: Control<TurnChanges>): Promise<void> {
    return this.window().expectTurnChanges(files, control);
  }

  expectGitChanges(files: GitChanges, control?: Control<GitChanges>): Promise<void> {
    return this.window().expectGitChanges(files, control);
  }

  selectChangesScope(scope: ChangesScope): Promise<void> {
    return this.window().selectChangesScope(scope);
  }

  expandUnchangedLines(path: string, lines: readonly string[]): Promise<void> {
    return this.window().expandUnchangedLines(path, lines);
  }

  expectUnchangedLines(path: string, lines: readonly string[]): Promise<void> {
    return this.window().expectUnchangedLines(path, lines);
  }

  startChangesComment(path: string, lines: ChangesCommentLines, text: string): Promise<void> {
    return this.window().startChangesComment(path, lines, text);
  }

  sendChangesComment(message: string, before?: ClickBeforeTyping): Promise<void> {
    return this.window().sendChangesComment(message, before);
  }

  compareChangesWith(ref: string, answer: ChangesBaseAnswer): Promise<void> {
    return this.window().compareChangesWith(ref, answer);
  }

  expectChangesKeptAcrossTabs(path: string): Promise<void> {
    return this.window().expectChangesKeptAcrossTabs(path);
  }

  expectChangesComment(text: string, place: ChangesCommentPlace): Promise<void> {
    return this.window().expectChangesComment(text, place);
  }

  refreshChanges(outcome: ChangesFreshness): Promise<void> {
    return this.window().refreshChanges(outcome);
  }

  expectChangesFreshness(state: ChangesFreshness): Promise<void> {
    return this.window().expectChangesFreshness(state);
  }

  expectCommitButtonsBesideTree(subject: string): Promise<void> {
    return this.window().expectCommitButtonsBesideTree(subject);
  }

  expectChangesLayout(width: ChangesWidth): Promise<void> {
    return this.window().expectChangesLayout(width);
  }

  startCompaction(): Promise<void> {
    return this.window().startCompaction();
  }

  compactDuringTurn(instruction?: string): Promise<void> {
    return this.window().compactDuringTurn(instruction);
  }

  compact(instruction?: string, reported?: number): Promise<void> {
    return this.window().compact(instruction, reported);
  }

  openSession(title: string): Promise<void> {
    return this.window().openSession(title);
  }

  openBrokenSession(title: string, problem: string): Promise<void> {
    return this.window().openBrokenSession(title, problem);
  }

  searchSession(query: string, title: string, open?: 'click' | 'keyboard', firstPrompt?: string): Promise<void> {
    return this.window().searchSession(query, title, open, firstPrompt);
  }

  reload(): Promise<void> {
    return this.window().reload();
  }

  useSkill(name: string, args?: string): Promise<void> {
    return this.window().useSkill(name, args);
  }

  mention(path: string, text: string): Promise<void> {
    return this.window().mention(path, text);
  }

  attach(path: string, text: string): Promise<void> {
    return this.window().attach(path, text);
  }

  addAttachment(path: string): Promise<void> {
    return this.window().addAttachment(path);
  }

  removeAttachment(path: string): Promise<void> {
    return this.window().removeAttachment(path);
  }

  setPlanMode(state: PlanModeState): Promise<void> {
    return this.window().setPlanMode(state);
  }

  setSwarmMode(state: SwarmModeState): Promise<void> {
    return this.window().setSwarmMode(state);
  }

  expectSwarm(description: string, members: readonly SwarmMemberStatus[]): Promise<void> {
    return this.window().expectSwarm(description, members);
  }

  expectPluginPages(titles: readonly string[]): Promise<void> {
    return this.window().expectPluginPages(titles);
  }

  expectInPluginPage(text: string): Promise<void> {
    return this.window().expectInPluginPage(text);
  }

  openPluginPage(title: string): Promise<void> {
    return this.window().openPluginPage(title);
  }

  pressInPluginPage(button: string): Promise<void> {
    return this.window().pressInPluginPage(button);
  }

  expectUiExtensions(state: UiExtensionsState): Promise<void> {
    return this.window().expectUiExtensions(state);
  }

  btw(question: string, reply: string): Promise<void> {
    return this.window().btw(question, reply);
  }

  btwDuringTurn(question: string, reply: string): Promise<void> {
    return this.window().btwDuringTurn(question, reply);
  }

  startGoal(objective: string, by?: GoalControl): Promise<void> {
    return this.window().startGoal(objective, by);
  }

  controlGoal(action: GoalAction, by?: GoalControl): Promise<void> {
    return this.window().controlGoal(action, by);
  }

  expectGoal(state: GoalState): Promise<void> {
    return this.window().expectGoal(state);
  }

  addProvider(provider: CustomProvider): Promise<void> {
    return this.window().addProvider(provider);
  }

  editProvider(name: string, change: ProviderEdit): Promise<void> {
    return this.window().editProvider(name, change);
  }

  deleteProvider(name: string): Promise<void> {
    return this.window().deleteProvider(name);
  }

  sendWithoutModel(text: string): Promise<void> {
    return this.window().sendWithoutModel(text);
  }

  sendWithoutSignIn(text: string): Promise<void> {
    return this.window().sendWithoutSignIn(text);
  }

  sendWithoutProject(text: string): Promise<void> {
    return this.window().sendWithoutProject(text);
  }

  sendWhileInUse(text: string, holder: string): Promise<void> {
    return this.window().sendWhileInUse(text, holder);
  }

  retrySend(): Promise<void> {
    return this.window().retrySend();
  }

  retryStillInUse(): Promise<void> {
    return this.window().retryStillInUse();
  }

  takeOver(answer?: TakeOverAnswer): Promise<void> {
    return this.window().takeOver(answer);
  }

  expectTakenOver(owner: string, draft: string): Promise<void> {
    return this.window().expectTakenOver(owner, draft);
  }

  takeOverHere(): Promise<void> {
    return this.window().takeOverHere();
  }

  idle(): Promise<boolean> {
    return this.window().idle();
  }

  abstract stopServer(): Promise<void>;
  abstract startServer(): Promise<void>;
  abstract sendWithoutServer(text: string): Promise<void>;

  protected sendUnanswered(text: string): Promise<void> {
    return this.window().sendWithoutServer(text);
  }

  protected watchReconnect(): () => boolean {
    const page = this.page;
    if (page === undefined) throw new Error(`The ${this.name} page is not ready.`);
    let answered = false;
    const listen = (socket: { on(event: 'framereceived', handler: () => void): unknown }): void => {
      socket.on('framereceived', () => {
        answered = true;
        page.off('websocket', listen);
      });
    };
    page.on('websocket', listen);
    return () => answered;
  }

  protected resizeWindow(viewport: { readonly width: number; readonly height: number }): Promise<void> {
    return this.window().resize(viewport);
  }

  protected switchBrowserControl(enabled: boolean): Promise<void> {
    return this.window().setBrowserControl(enabled);
  }

  protected async enterServerToken(page: Page, token: string, corrected: boolean): Promise<void> {
    const dialog = page.getByRole('dialog', { name: SERVER_TOKEN_DIALOG });
    await dialog.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    if (corrected) {
      await dialog.getByPlaceholder('Token').fill('incorrect-token');
      await Promise.all([
        page.waitForEvent('domcontentloaded', { timeout: TIMEOUTS.server }),
        dialog.getByRole('button', { name: 'Connect' }).click(),
      ]);
      await dialog.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    }
    await dialog.getByPlaceholder('Token').fill(token);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    try {
      await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    } catch (error) {
      throw new Error(`The window still asks for the server token after the user typed the token kimi web printed and pressed Connect.\n${await this.window().describe()}`, { cause: error });
    }
  }

  protected async skipWelcome(page: Page): Promise<void> {
    const welcome = page.getByRole('dialog', { name: WELCOME_DIALOG });
    await welcome.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    await welcome.getByRole('button', { name: 'Skip', exact: true }).click({ timeout: TIMEOUTS.wait });
    await welcome.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  protected async keepWelcomeForSignIn(page: Page, finish: () => Promise<void>): Promise<boolean> {
    if (this.signInAccount?.only !== true) return false;
    await page.getByRole('dialog', { name: WELCOME_DIALOG }).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    this.unfinishedSetup = finish;
    return true;
  }

  protected async trustWorkspace(page: Page): Promise<void> {
    const dialog = page.getByRole('dialog', { name: TRUST_DIALOG });
    await dialog.waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    await dialog.getByRole('button', { name: 'Trust project' }).click({ timeout: TIMEOUTS.wait });
    await dialog.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  protected async awaitResumed(lastPrompt: string | undefined): Promise<void> {
    if (lastPrompt !== undefined) await this.window().awaitMessage(lastPrompt);
    if (this.page !== undefined && (await this.page.getByRole('dialog', { name: WELCOME_DIALOG }).isVisible())) {
      throw new Error(`The welcome dialog came back after the restart; a returning user should not be onboarded again.\n${await this.window().describe()}`);
    }
  }

  protected async reloadWindow(): Promise<void> {
    const page = this.page;
    if (page === undefined) throw new Error(`The ${this.name} page is not ready.`);
    const before = page.url();
    const size = await this.window().conversationSize();
    await page.reload({ timeout: TIMEOUTS.server });
    await page.getByRole('status', { name: 'Connecting…' }).first().waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    await page.getByRole('combobox', { name: 'Message input' }).and(page.locator(OUTSIDE_THREADS)).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    if (page.url() !== before) throw new Error(`reloadPage() came back at ${page.url()} instead of ${before}.\n${await this.window().describe()}`);
    await this.window().awaitConversation(size);
    if (await page.getByRole('dialog', { name: WELCOME_DIALOG }).isVisible()) {
      throw new Error(`The welcome dialog came back after reloadPage(); a returning user should not be onboarded again.\n${await this.window().describe()}`);
    }
  }

  protected async startTrace(): Promise<void> {
    this.traceStartedAt = performance.now();
    await this.context.tracing.start({ screenshots: true, snapshots: true });
    this.tracing = true;
  }

  async mark(label: string): Promise<void> {
    if (!this.tracing) return;
    try {
      if (this.grouped) await this.context.tracing.groupEnd();
      await this.context.tracing.group(label);
      this.grouped = true;
    } catch (error) {
      this.traceProblem ??= `The trace could not group the step ${JSON.stringify(label)}: ${reasonOf(error)}`;
    }
  }

  async recordings(): Promise<readonly Recording[]> {
    const found: Recording[] = [];
    if (this.traceStartedAt !== undefined && existsSync(this.trace)) found.push({ name: TRACE, path: this.trace, contentType: REPLAY_TYPES.trace, startedAt: this.traceStartedAt });
    const names = new Set<string>();
    for (const { page, startedAt } of this.opened) {
      const video = page.video();
      if (video === null || page.url() === 'about:blank') continue;
      const base = page === this.page ? `${this.name}-${this.launch}` : `${this.name}-${this.launch}-${pageName(page.url())}`;
      let name = `${base}.webm`;
      for (let copy = 2; names.has(name); copy += 1) name = `${base}-${copy}.webm`;
      const target = join(this.root, name);
      const path = await video.saveAs(target).then(
        () => target,
        () => video.path().catch(() => undefined),
      );
      if (path === undefined || !existsSync(path) || statSync(path).size === 0) continue;
      names.add(name);
      found.push({ name, path, contentType: REPLAY_TYPES.video, startedAt });
    }
    return found;
  }

  async frame(): Promise<Frame> {
    if (this.page === undefined) throw new Error(`The ${this.name} page is not ready.`);
    return { kind: 'image', png: await this.page.screenshot({ scale: 'css', caret: 'initial', timeout: TIMEOUTS.wait }) };
  }

  keepDialogPictures(): void {
    if (this.renderer !== undefined) this.renderer.dialogPictures = [];
  }

  takeDialogPictures(): readonly DialogPicture[] {
    const pictures = this.renderer?.dialogPictures ?? [];
    if (this.renderer !== undefined) this.renderer.dialogPictures = undefined;
    return pictures;
  }

  protected shownAddress(): string {
    if (this.page === undefined) throw new Error(`The ${this.name} page is not ready.`);
    return this.page.url();
  }

  protected showScreen(page: Page): void {
    this.page = page;
  }

  protected noticeWindows(): Promise<readonly NoticeWindow[]> {
    return Promise.resolve([]);
  }

  protected show(page: Page, workspace: string, menus: MenuPage): void {
    this.page = page;
    const account = this.signInAccount;
    this.renderer = new RendererSurface(
      page,
      workspace,
      menus,
      account === undefined
        ? undefined
        : { account, opened: () => this.openedInBrowser(), visit: (url) => this.visitSignInPage(url), leave: (url) => this.leaveSignInPage(url) },
      {
        opened: () => this.openedInBrowser().filter((url) => !this.answeredInBrowser.has(url)),
        title: (url) => this.titleInBrowser(url),
        approve: async (url) => {
          await this.approveInBrowser(url);
          this.answeredInBrowser.add(url);
        },
        close: async (url) => {
          await this.closeInBrowser(url);
          this.answeredInBrowser.add(url);
        },
      },
      undefined,
      () => this.noticeWindows(),
      () => this.picture?.workingLabels(page) ?? [],
      this.picture,
    );
  }

  protected async leave(): Promise<void> {
    this.lastPage = await this.window().describe();
    if (!(await this.window().idle())) {
      throw new Error(`The scenario ended while a turn was running or an approval was pending; end it with waitIdle().\n${this.lastPage}`);
    }
    await this.saveTrace();
  }

  protected async leaveDuringTurn(): Promise<void> {
    this.lastPage = await this.window().describe();
    await this.saveTrace();
  }

  protected async readPage(): Promise<string> {
    if (this.renderer !== undefined) this.lastPage = await this.renderer.describe();
    return this.lastPage;
  }

  protected async saveTrace(): Promise<void> {
    if (!this.tracing) return;
    this.tracing = false;
    if (this.grouped) {
      this.grouped = false;
      await this.context.tracing.groupEnd().catch(() => undefined);
    }
    try {
      await this.context.tracing.stop({ path: this.trace });
    } catch (error) {
      this.traceProblem = `The trace could not be saved: ${reasonOf(error)}`;
    }
  }

  protected pageDiagnostics(): readonly Diagnostic[] {
    return [{ name: `${this.name}-page`, body: this.lastPage }, ...(this.picture === undefined ? [] : [{ name: `${this.name}-frames`, body: this.picture.describe() }])];
  }

  protected pageProblems(): readonly string[] {
    const errors = this.pageErrors.length === 0 ? [] : [`The page reported ${this.pageErrors.length} uncaught error(s):\n${this.pageErrors.join('\n')}`];
    return [...errors, ...(this.picture?.problems() ?? [])];
  }

  protected describePage(): string {
    return [
      `Requests beyond this machine: ${JSON.stringify(this.beyond)}`,
      `Uncaught errors in the page: ${JSON.stringify(this.pageErrors)}`,
      ...(this.picture?.connectionEvidence() ?? []),
      ...(this.traceProblem === undefined ? [] : [this.traceProblem]),
    ].join('\n');
  }

  protected window(): RendererSurface {
    if (this.renderer === undefined) throw new Error(`The ${this.name} page is not ready.`);
    return this.renderer;
  }

  private watchSockets(page: Page): void {
    page.on('websocket', (socket) => {
      if (reachesBeyondThisMachine(socket.url(), this.localHosts)) this.beyond.push(`socket ${socket.url()}`);
      if (this.picture) {
        socket.once('socketerror', () => this.picture?.socketEvent(page, 'errors'));
        socket.once('framereceived', () => this.picture?.socketEvent(page, 'received'));
      }
    });
  }
}
