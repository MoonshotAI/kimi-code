import { changedLinesOf, PERMISSION_MODE_NAMES, waitOutcome, wantedChanges, wantedOutput, type Actions, type ApprovalExpectation, type ChangesScope, type ClickBeforeTyping, type ComposerKey, type FileChange, type GitFileStatus, type GoalAction, type GoalState, type SessionBadge, type SessionMode, type SwarmMemberStatus, type WaitOutcome, type TaskStatus, type TodoStatus, type ToolExpectation, type ToolStatus, type Verb } from './verbs';

const LONGEST_QUOTE = 60;

export const TOOL_STATUS_WORDS: Readonly<Record<ToolStatus, string>> = {
  done: '已完成',
  failed: '失败',
  rejected: '被拒绝',
  running: '运行中',
};

const WAIT_OUTCOME_WORDS: { readonly [O in WaitOutcome]: string } = { finished: '等到了一个任务结束', interrupted: '被新输入打断', 'timed out': '超时' };

const SESSION_BADGE_WORDS: { readonly [B in SessionBadge]: string } = { working: '显示正在工作', unread: '标着未读', approval: '标着待审批', question: '标着待回答', none: '没有任何标记' };

const COMPOSER_KEY_WORDS: { readonly [K in ComposerKey]: string } = { left: '左键', right: '右键', up: '上键', down: '下键', backspace: '退格键' };

const BEFORE_TYPING: { readonly [B in ClickBeforeTyping]: string } = { 'click the input': '点一下输入框', 'click the comment': '点一下评论标签', 'click the comment three times': '连点评论标签三次', 'nudge the comment': '按住评论标签时鼠标动了一下' };

const GOAL_ACTION_STEPS: { readonly [A in GoalAction]: string } = { pause: '用户暂停目标', resume: '用户恢复目标', cancel: '用户取消目标并确认' };

const MODE_WORDS: { readonly [M in SessionMode]: string } = {
  auto: quote(PERMISSION_MODE_NAMES.auto),
  yolo: quote(PERMISSION_MODE_NAMES.yolo),
  plan: '计划模式',
  swarm: 'Swarm',
};

const GOAL_STATE_STEPS: { readonly [S in GoalState]: string } = {
  active: '检查目标在进行中',
  paused: '检查目标已暂停',
  blocked: '检查目标被卡住',
  none: '检查没有目标',
};

const TASK_STATUS_WORDS: { readonly [S in TaskStatus]: string } = { running: '正在跑', done: '已完成', failed: '失败了', stopped: '已停止' };

const SWARM_MEMBER_WORDS: { readonly [S in SwarmMemberStatus]: string } = { running: '正在跑', finished: '已完成' };

const TODO_STATUS_WORDS: { readonly [S in TodoStatus]: string } = { pending: '待办', in_progress: '进行中', done: '已完成' };

const CHANGES_SCOPE_WORDS: { readonly [S in ChangesScope]: string } = { uncommitted: '「未提交」', staged: '「已暂存」', unstaged: '「未暂存」', branch: '「分支」' };
const GIT_STATUS_WORDS: { readonly [S in GitFileStatus]: string } = { added: '新增', modified: '修改', deleted: '删除' };

function fileChangeWords(path: string, change: FileChange): string {
  const { added, removed } = changedLinesOf(change);
  const counts = [added.length > 0 ? `+${added.length}` : '', removed.length > 0 ? `−${removed.length}` : ''].filter((count) => count !== '');
  return `${quote(path)}（${counts.join(' ')}）`;
}

export function quote(text: string): string {
  return `「${text.length > LONGEST_QUOTE ? `${text.slice(0, LONGEST_QUOTE)}…` : text}」`;
}

function approvalCheck(expectation: ApprovalExpectation): string {
  const { added, removed } = wantedChanges(expectation);
  const changes = [...added.map((line) => `新增${quote(line)}`), ...removed.map((line) => `删除${quote(line)}`)];
  const from = expectation.from === undefined ? '' : `，来自子 agent ${quote(expectation.from)}`;
  return `检查审批：${expectation.name}${quote(expectation.target)}${from}${changes.length === 0 ? '' : `，改动里${changes.join('、')}`}`;
}

function toolCheck(expectation: ToolExpectation): string {
  if (expectation.name === 'TaskOutput') {
    const outcome = waitOutcome(expectation);
    return `检查工具卡：TaskOutput ${outcome === undefined ? '正在等后台任务' : `等待结束，${WAIT_OUTCOME_WORDS[outcome]}`}`;
  }
  const output = wantedOutput(expectation);
  const printed = output === undefined ? '' : `，输出里有${quote(output)}`;
  return `检查工具卡：${expectation.name}${quote(expectation.target)}${TOOL_STATUS_WORDS[expectation.status]}${printed}`;
}

export const STEP_TITLES: { readonly [Name in Verb]: (...args: Parameters<Actions[Name]>) => string } = {
  typeCommand: (line) => `用户在命令行敲${quote(line)}`,
  pressCtrlC: () => '用户在命令行按 Ctrl+C',
  expectOnTerminal: (text) => `检查终端上有${quote(text)}`,
  expectNotOnTerminal: (text) => `检查终端上没有${quote(text)}`,
  expectStartedProcess: (text) => `检查命令启动的进程里有${quote(text)}，记下这些进程，命令结束后不能留下`,
  expectExitCode: (code) => `等命令结束，检查退出码是 ${code}`,
  commentOnReply: (word, comment) => `用户在回答里选中${quote(word)}，写下评论${quote(comment)}并发送`,
  quoteReply: (word, text) => `用户在回答里选中${quote(word)}，引用并追问${quote(text)}`,
  cancelBusySend: () => `用户取消发送，检查被占用会话的输入框恢复原草稿`,
  editPastedText: (original, edited) => `用户粘贴长文本，在弹窗里将${quote(original)}改为${quote(edited)}并发送`,
  pasteSessionLink: (title, text) => `用户复制会话${quote(title)}的 ID，粘贴对应链接并发送${quote(text)}`,
  followSessionLink: (title) => `用户从发出的消息跳转到引用的会话${quote(title)}`,
  send: (text) => `用户发送${quote(text)}`,
  expectWindowsConsoleRestored: () => '检查 Windows 控制台输入模式已恢复',
  pasteWindowsImage: (text) => `在 Windows 终端用 Alt+V 粘贴图片并发送${quote(text)}`,
  pasteImage: (path, text) => `用户从剪贴板粘贴图片${quote(path)}，发送${quote(text)}`,
  attach: (path, text) => `用户在输入框里用「Add → Files」附上${quote(path)}，接着写${quote(text)}发送`,
  addAttachment: (path) => `用户在输入框里用「Add → Files」附上图片${quote(path)}，先不发送`,
  removeAttachment: (path) => `用户把输入框上方的附件${quote(path)}删掉`,
  mention: (path, text) => `用户在输入框里用 @ 提到${quote(path)}，接着写${quote(text)}发送`,
  mentionBy: (typed, path, text) => `用户在输入框里只敲${quote(`@${typed}`)}，从菜单选中${quote(path)}，接着写${quote(text)}发送`,
  editQueued: (text, addition) => `用户按上键取回排队的${quote(text)}，补上${quote(addition)}重新排队`,
  discardDraft: (draft) => `用户敲了${quote(draft)}又按 Ctrl+C 清掉`,
  interrupt: () => '用户按 Ctrl+C 停止回合',
  openSessionList: () => '用户打开会话列表',
  leaveSessionList: () => '用户按 Esc 离开会话列表，检查对话画面和打开前一样',
  approveByClick: () => '用户用鼠标点「Approve once」批准',
  scrollBack: (text) => `用户往上滚滚轮，直到看见${quote(text)}`,
  scrollDown: (text) => `用户往下滚滚轮，直到看见${quote(text)}`,
  expectWindowTitle: (title) => `检查终端窗口的标题里有${quote(title)}`,
  lookAway: () => '用户切到别的窗口',
  lookBack: () => '用户切回终端窗口',
  expectNotifications: (count) => (count === 0 ? '检查用户换窗口之后终端没有响铃' : `检查用户换窗口之后终端响铃 ${count} 次`),
  queue: (text) => `用户趁回合还在进行，把${quote(text)}排进队列`,
  queueSkill: (name, args, entry, file) =>
    `用户趁回合还在进行，${entry === 'typed' ? '手打命令' : ''}把技能${quote(name)}${args === undefined ? '' : `和参数${quote(args)}`}${file === undefined ? '' : `、再从加号菜单加上文件${quote(file)}`}排进队列`,
  queueRefused: (command, notice) => `用户趁回合还在进行，打${quote(command)}按排队键；检查它没有进队列、还留在输入框里，并提示${quote(notice)}`,
  sendSkillWithGoalArmed: (name, args) => `用户趁回合还在进行，在加号菜单里选了目标模式，再手打命令用技能${quote(name)}${args === undefined ? '' : `和参数${quote(args)}`}并按回车`,
  steer: (text) => `用户趁回合还在进行，插话${quote(text)}`,
  steerImage: (path, text) => `用户趁回合还在进行，粘贴图片${quote(path)}，插话${quote(text)}`,
  queueImage: (path, text) => `用户趁回合还在进行，粘贴图片${quote(path)}，让${quote(text)}排队`,
  steerQueued: () => '用户把排队的那条消息改成插进当前回合（Ctrl+S）',
  expectQueued: (text) => `检查${quote(text)}在排队区里，并且只有这一条，对话里没有它`,
  background: () => '用户把正在跑的命令转到后台',
  expectTask: ({ description, status, output }) => `检查后台任务：${quote(description)}${TASK_STATUS_WORDS[status]}${output === undefined ? '' : `，输出里有${quote(output)}`}`,
  openTask: (description) => `用户在任务列表里点开${quote(description)}，详情面板一直开着`,
  expectTaskPanel: ({ description, output }) => `检查详情面板里${quote(description)}的输出依次是${output.map(quote).join('、')}`,
  expectSubagents: (agents) =>
    agents.length === 0
      ? '检查输入框上方没有后台子 agent 的按钮'
      : `打开后台子 agent 列表，检查只有${agents.map(({ description, status }) => `${quote(description)}${TASK_STATUS_WORDS[status]}`).join('、')}`,
  setSwarmMode: (state) => `用户${state === 'on' ? '打开' : '关掉'} Swarm 模式`,
  expectSwarm: (description, members) =>
    `检查 Swarm 卡片${quote(description)}：成员依次${members.map((status) => SWARM_MEMBER_WORDS[status]).join('、')}，完成计数 ${members.filter((status) => status === 'finished').length} / ${members.length}`,
  expectPluginPages: (titles) => (titles.length === 0 ? '检查侧栏里没有插件的页面' : `检查侧栏里的插件页面是${titles.map(quote).join('、')}`),
  expectInPluginPage: (text) => `检查打开的插件页面里显示${quote(text)}`,
  openPluginPage: (title) => `用户在侧栏打开插件页面${quote(title)}`,
  pressInPluginPage: (button) => `用户在插件页面里点${quote(button)}`,
  expectUiExtensions: (state) => `检查 UI 扩展${state === 'on' ? '开着' : '关着，界面上也没有它的开关'}`,
  expectSubagentConversation: (description, { from, replies }) =>
    `用户从${from === 'dock' ? '后台子 agent 列表' : '对话里的子 agent 卡片'}打开${quote(description)}的对话，检查它的回复依次是${replies.map(quote).join('、')}`,
  expectComposerLayout: () => '检查后台任务条下方的插话提示和输入框的间距',
  expectTurnChanges: (files) =>
    Object.keys(files).length === 0
      ? '检查对话里没有改动文件的卡片'
      : `检查最新一张改动文件卡片列出${Object.entries(files).map(([path, change]) => fileChangeWords(path, change)).join('、')}，逐个点开核对改动的行`,
  expectGitChanges: (files) =>
    Object.keys(files).length === 0
      ? '用户看 Changes 视图（没开着就按 Ctrl+Shift+G 打开），检查工作区没有改动'
      : `用户看 Changes 视图（没开着就按 Ctrl+Shift+G 打开），检查列出${Object.entries(files).map(([path, change]) => `${GIT_STATUS_WORDS[change.status]}${fileChangeWords(path, change)}`).join('、')}，逐个点开核对改动的行`,
  selectChangesScope: (scope) => `用户在 Changes 视图的范围菜单里选${CHANGES_SCOPE_WORDS[scope]}`,
  expandUnchangedLines: (path, lines) => `用户在 Changes 视图里点开${quote(path)}收起的 ${lines.length} 行未改动内容，检查这些行一次全部出现，其他收起的部分不动`,
  expectUnchangedLines: (path, lines) => `检查 Changes 视图里${quote(path)}展开的未改动内容正好是这 ${lines.length} 行，不多也不少`,
  startChangesComment: (path, lines, text) =>
    typeof lines === 'string'
      ? `用户在 Changes 视图里给${quote(path)}的${quote(lines)}这一行写评论${quote(text)}，先不发送`
      : `用户在 Changes 视图里按住${quote(path)}的${quote(lines.from)}这一行的评论按钮，拖到${quote(lines.to)}，检查评论框写着行号范围，再写评论${quote(text)}，先不发送`,
  sendChangesComment: (message, before) => `用户提交写好的评论，它进入输入框，${before === undefined ? '再' : `${BEFORE_TYPING[before]}，再`}输入${quote(message)}一起发送`,
  compareChangesWith: (ref, answer) =>
    answer === 'found'
      ? `用户在 Changes 视图里把比较基准换成${quote(ref)}，检查菜单关上、基准换成它`
      : `用户在 Changes 视图里把比较基准换成不存在的${quote(ref)}，检查菜单说明找不到它、输入的文字还在，基准没有变，然后关上菜单`,
  expectChangesKeptAcrossTabs: (path) => `用户在 Changes 视图里打开文件树并筛选，把${quote(path)}收起，换到别的标签再回来，检查文件树、筛选、收起的文件和滚动位置都没变，再恢复原样`,
  expectChangesComment: (text, place) =>
    place === 'line gone'
      ? `检查没写完的评论${quote(text)}还在，并说明这一行已不在差异里`
      : `检查没写完的评论${quote(text)}还在${quote(place.path)}的${quote(place.line)}这一行下面`,
  refreshChanges: (outcome) => (outcome === 'current' ? '用户在 Changes 视图里点刷新，检查刷新按钮变成对勾' : '用户在 Changes 视图里点刷新，检查提示更新失败、改动可能过时，刷新按钮不变成对勾'),
  expectChangesFreshness: (state) => (state === 'current' ? '检查 Changes 视图不再提示改动可能过时' : '检查 Changes 视图提示改动可能过时'),
  expectCommitButtonsBesideTree: (subject) => `用户把右侧面板拖到最窄，在 Changes 视图里选提交${quote(subject)}并展开提交卡片，再打开文件树，检查卡片上的按钮没被文件树挡住、都能点，然后按 Esc 收起文件树`,
  expectChangesLayout: (width) =>
    width === 'wide'
      ? '用户把右侧面板展开到最宽，检查 Changes 视图自动并排显示改动，文件树停靠在旁边，显示选项菜单里没有工具栏上已有的选项；在文件树里先后点列表开头和末尾的文件，检查列表滚到它们的卡片；按查找快捷键打开跳转到文件，同时按住 Shift 则不打开，再收回面板'
      : '用户把右侧面板拖到最窄，检查 Changes 视图自动用统一视图、文件树默认收起；从显示选项菜单打开文件树后，菜单仍在文件树上层，按 Esc 或选中文件都会收起文件树；选一个提交再打开文件树，检查它从工具栏下沿开始、占满高度、盖在提交卡片上，再切回未提交的改动',
  stopTask: (description) => `用户在任务列表里停掉${quote(description)}`,
  approve: (options) => (options?.for === 'session' ? '用户批准，本会话内同样的操作不再询问' : '用户批准'),
  reject: () => '用户拒绝',
  rejectWithFeedback: (feedback) => `用户拒绝，并说明理由${quote(feedback)}`,
  expectApproval: approvalCheck,
  approvePlan: (approach) => (approach === undefined ? '用户批准计划' : `用户选方案${quote(approach)}，批准计划`),
  revisePlan: (feedback) => `用户要求修改计划，意见是${quote(feedback)}`,
  rejectPlanAndExit: () => '用户拒绝计划，并退出计划模式',
  expectPlanReview: (text) => `检查待审阅的计划里有${quote(text)}`,
  answer: (option) => `用户回答问题，选${quote(option)}`,
  answerSeveral: (options) => `用户回答问题，选${options.map((option) => quote(option)).join('和')}`,
  answerEach: (options) => `用户依次回答一起问的几个问题，分别选${options.map((option) => quote(option)).join('、')}`,
  answerOther: (text) => `用户回答问题，自己填${quote(text)}`,
  dismissQuestion: () => '用户关掉问题，不回答',
  setPermissionMode: (mode) => `用户把权限模式切到${quote(PERMISSION_MODE_NAMES[mode])}`,
  usePermissionShortcut: (mode, decision) => `用户输入 /${mode}，检查预选的权限模式并${decision === 'confirm' ? '确认' : '取消'}`,
  stop: () => '用户停止回合',
  expectStopped: () => '检查最近一回合带着「已停止」的标记',
  waitIdle: () => '等回合结束',
  expectRetrying: (attempt) => `检查界面说正在第 ${attempt} 次请求模型`,
  expectContextUsage: (tokens) => `检查界面上的上下文用量就是模型报的 ${tokens} 个 token，占比也对得上`,
  waitForUsageUpdates: (count) => `等 ACP 编辑器收到 ${count} 次用量更新`,
  listEditorTasks: (tasks) => `在编辑器输入 /tasks，检查当前后台任务${tasks.length === 0 ? '为空' : tasks.map((task) => quote(task.description)).join('、')}`,
  expectTool: toolCheck,
  expectReply: (text) => `检查回复里有${quote(text)}`,
  expectReplyPicture: (alt) => `检查回复里的图片${quote(alt)}已经显示出来`,
  expectError: (text) => `检查回合失败了，错误里有${quote(text)}`,
  expectAbsent: (text) => `检查回复里没有${quote(text)}`,
  continue: () => '用户点「继续」，让失败的回合接着做',
  restart: () => '用户关掉产品再打开，回到原来的会话',
  restartDuringTurn: () => '用户在回合进行中关掉产品，再打开，回到原来的会话',
  undo: (prompt) => (prompt === undefined ? '用户撤销最近一条消息' : `用户撤销到${quote(prompt)}这条消息`),
  recallPrevious: () => '用户在输入框里按上键，调回上一条提示',
  recallNext: () => '用户在输入框里按下键，调回较新的提示',
  submit: (text) => `用户把输入框里的${quote(text)}发出去`,
  expectComposer: (text) => (text === '' ? '检查输入框是空的' : `检查输入框里是${quote(text)}`),
  typeInComposer: (text) => `用户在输入框的光标处打字${quote(text)}`,
  pressInComposer: (key, times = 1) => `用户在输入框里按 ${times} 次${COMPOSER_KEY_WORDS[key]}`,
  pasteBlock: (text) => `用户在输入框里粘贴 ${text.split('\n').length} 行文字，看到它折叠成占位`,
  selectInComposer: (text) => `用户用鼠标在输入框里拖选${quote(text)}`,
  expectCaret: ({ before, after, outOfView }) =>
    `检查终端光标在输入框里，左边是${quote(before)}，右边是${quote(after)}${outOfView === undefined ? '' : `，${quote(outOfView)}滚出了输入框`}`,
  reopenOnAnotherPort: () => '用户关掉 kimi web，换一个端口再打开，回到原来的会话',
  reconnect: () => '编辑器重启 kimi acp，用 session/resume 接回原来的会话，自己留着已经显示的对话',
  relaunch: (how) =>
    how === 'printed-resume-command'
      ? '用户退出 TUI，照着退出时打印的「To resume this session」命令重新打开'
      : `用户退出 TUI，用 kimi -S${how.model === undefined ? '' : ` -m ${how.model}`} 打开会话选择器，选${quote(how.pick)}`,
  pinSession: () => '用户在对话标题栏的菜单里置顶这个会话',
  expectPinned: () => '检查这个会话已置顶',
  newSession: () => '用户新建一个会话',
  renameSession: (title) => `用户用 /title 将会话改名为${quote(title)}，再查询当前标题`,
  newWorktreeSession: () => '用户新建一个 worktree，并在里面开启新会话',
  switchWorktree: (name) => `用户从 /worktree 切换到检出目录${quote(name)}`,
  sendToBlockedWorktree: (text) => `用户发送${quote(text)}，看到创建工作树失败和可用处理方式`,
  expectWorktreeWrite: (checkout, file) => `核对审批卡指向工作树 ${quote(checkout)} 下的 ${quote(file)}`,
  resolveWorktreeFailure: (choice) => typeof choice === 'object'
    ? `用户重开会话${quote(choice.session)}，从分支${quote(choice.branch)}重建工作树`
    : `用户在创建失败后${choice === 'retry' ? '重试创建工作树' : '切回本地模式'}`,
  refreshWorktrees: (sizes, total, open) => `用户刷新工作树磁盘用量，按会话核对 ${JSON.stringify(sizes)} MB，合计 ${total} MB${open === undefined ? '' : '，打开' + quote(open)}`,
  deleteWorktree: (choice, files) => `用户核对删除 worktree 会丢失 ${files} 个未提交文件，${choice === 'keep' ? '取消并保留' : '只删除 worktree，保留分支'}`,
  fork: () => '用户分叉当前会话，进入分叉出来的会话',
  forkAfter: (reply) => `用户从回复${quote(reply)}处分叉，进入分叉出来的会话`,
  deleteSession: (title) => `用户删除会话${quote(title)}`,
  archiveSession: (title) => `用户归档会话${quote(title)}`,
  undoArchive: () => '用户在归档提示上点撤销',
  holdServerMessages: () => '网络变慢：服务端发给页面的消息先扣住',
  releaseServerMessages: () => '网络恢复：扣住的消息按原顺序送到页面',
  restoreSession: (title) => `用户从归档里恢复会话${quote(title)}`,
  expectSessionTarget: (reply, sessionId, replyId) => `核对回答${quote(reply)}所属会话 ${sessionId}${replyId === undefined ? '' : ` 和回复标识 ${replyId}`}`,
  expectSessionBadge: (title, badge) => `检查侧栏里会话${quote(title)}${SESSION_BADGE_WORDS[badge]}`,
  removeWorkspace: () => '用户把工作区从侧栏的项目里移除',
  renameProject: (from, to) => `用户将项目${quote(from)}改名为${quote(to)}`,
  setProjectPinned: (name, pinned) => `用户${pinned ? '置顶' : '取消置顶'}项目${quote(name)}`,
  importProjectDirectory: (directory) => `用户从本地项目配置导入目录${quote(directory)}并保存`,
  newSessionByKey: () => '用户按 Ctrl/Cmd+N 新建会话',
  switchSessionByKey: (direction, title) => `用户按快捷键切到${direction === 'next' ? '下' : '上'}一个会话，打开的是${quote(title)}`,
  renameListedSession: (from, to) => `用户在侧栏双击会话${quote(from)}，改名为${quote(to)}`,
  setSessionListView: (view) => `用户把侧栏改成${view === 'flat' ? '平铺列表' : '按项目分组'}`,
  expectSessionListView: (view) => `检查侧栏是${view === 'flat' ? '平铺列表' : '按项目分组'}`,
  foldProject: (name) => `用户在侧栏点击项目${quote(name)}，把它收起`,
  expectProjectFolded: (name, folded) => `检查侧栏里的项目${quote(name)}${folded ? '收起，会话不显示' : '展开，会话都显示'}`,
  dragPinnedSession: (title, place, other) => `用户把置顶的会话${quote(title)}拖到${quote(other)}${place === 'above' ? '上面' : '下面'}`,
  expectPinnedOrder: (titles) => `检查置顶的会话依次是${titles.map((title) => quote(title)).join('、')}`,
  switchPanelTab: (title, line) => `用户点击右侧面板的标签页${quote(title)}，检查内容里有${quote(line)}`,
  closePanelTab: (title) => `用户关闭右侧面板的标签页${quote(title)}`,
  expectPanelTabs: (titles, active) => (titles.length === 0 ? '检查右侧面板没有打开' : `检查右侧面板的标签页依次是${titles.map((title) => quote(title)).join('、')}${active === undefined ? '' : `，当前是${quote(active)}`}`),
  expectOpenFile: (line) => `检查右侧打开的文件里有${quote(line)}`,
  expandPanel: () => '用户把右侧面板展开到整个窗口',
  restorePanelByKey: () => '用户按 Esc 把展开的面板还原',
  searchTreeFile: (query, path, line) => `用户在文件树里搜索${quote(query)}，点开${quote(path)}，检查内容里有${quote(line)}`,
  findInConversation: (query, matches) => `用户按 Ctrl/Cmd+F 在对话里查找${quote(query)}，按 Enter 逐个看完 ${matches.length} 处，再按 Shift+Enter 逐个往回看`,
  sendPasted: (pasted, question) => `用户把 ${pasted.split('\n').length} 行文字粘贴进输入框，接着打${quote(question)}，按 Enter 发送`,
  chooseDraftProject: (project) => `用户在还没发消息的新会话里把项目换成${quote(project)}`,
  newProject: (folder, ...more) => `用户新建项目，选中工作区里的文件夹${[folder, ...more].map(quote).join('、')}`,
  newSessionIn: (project) => `用户点击项目${quote(project)}旁的加号新建会话`,
  showMoreSessions: (project) => `用户在项目${quote(project)}下点击「Show more」`,
  approveByKey: (options) => (options?.for === 'session' ? '用户按 Ctrl/Cmd+Enter 批准，本会话内不再询问' : '用户按 Enter 批准'),
  rejectByKey: () => '用户按 Esc 拒绝',
  stopByKey: () => '用户连按两次 Esc 停止回合',
  answerByKey: (options) => `用户按数字键选中${options.map(quote).join('、')}，再按 Enter 提交`,
  dropFile: (path, text) => `用户把${quote(path)}拖进输入框，再发送${quote(text)}`,
  submitPastes: (text, times) => `用户连续粘贴 ${times} 次一段 ${text.length} 字的长文本，再按 Enter 发送`,
  resendFewerPastes: (kept) => `用户按 Backspace 删到只剩 ${kept} 段粘贴的长文本，再按 Enter 发送`,
  openSentAttachment: (name, line) => `用户点击已发出的附件${quote(name)}，检查打开的文件里有${quote(line)}`,
  openLinkedFile: (link, line) => `用户点击回复里的文件链接${quote(link)}，检查打开的文件里有${quote(line)}`,
  previewTreeFile: (path, line, switchTo) => `用户${switchTo ? `切换文件树到${quote(switchTo)}，` : ''}打开${quote(path)}，检查预览中有${quote(line)}`,
  reopenFilesPanel: (line) => `用户收起再打开右侧面板，检查预览恢复了${quote(line)}`,
  sendTreeFile: (path, text) => `用户将文件树中的${quote(path)}加入聊天并发送${quote(text)}`,
  addWorkspace: () => '用户把同一个文件夹重新加成项目',
  expectSessions: (titles) => `检查会话列表：${titles.map((title) => quote(title)).join('、')}`,
  startCompaction: () => '用户手动压缩上下文（/compact），压缩还在进行',
  compactDuringTurn: (instruction) => `用户在回合进行中输入 /compact${instruction === undefined ? '' : `，附加要求${quote(instruction)}`}，产品显示本轮结束后压缩`,
  compact: (instruction) => (instruction === undefined ? '用户手动压缩上下文（/compact）' : `用户手动压缩上下文，附加要求${quote(instruction)}`),
  resize: (size) => (size === 'narrow' ? '用户把窗口拉窄' : size === 'tall' ? '用户把窗口拉高' : size === 'small' ? '用户把窗口缩到小屏幕那么大' : '用户把窗口拉回原来的大小'),
  reloadPage: () => '用户刷新页面',
  expectTranscript: (text, expectedCount) => expectedCount === 0 ? `检查整段对话里没有${quote(text)}` : `检查整段对话里有${quote(text)}`,
  expectNotice: (text) => `检查有一条提示写着${quote(text)}`,
  exit: () => '用户退出，回到原来的 shell',
  expectTerminalRestored: () => '检查终端回到了正常的输入模式',
  openSession: (title) => `用户回到之前标题为${quote(title)}的会话`,
  openBrokenSession: (title, problem) => `用户点开这个版本读不了的会话${quote(title)}，产品告诉用户${quote(problem)}`,
  searchSession: (query, title, open) => `用户搜索${quote(query)}，${open === 'keyboard' ? '用键盘' : ''}打开标题为${quote(title)}的会话`,
  reload: () => '用户重新加载会话（/reload）',
  init: () => '用户用 /init 生成 AGENTS.md',
  useSkill: (name, args) => (args === undefined ? `用户使用技能${quote(name)}` : `用户使用技能${quote(name)}，参数${quote(args)}`),
  switchModelForSession: (name) => `用户只在本会话里把模型换成${quote(name)}`,
  switchModel: (name) => `用户把模型换成${quote(name)}`,
  switchModelDuringTurn: (name) => `用户在回合进行中把模型换成${quote(name)}`,
  editGlobalInstructions: (_, draft, action) => `用户在全局 AGENTS.md 中${action === 'save' ? '保存' : '放弃'}修改${quote(draft)}`,
  setSubagentModel: (name) => `用户在设置里把子 agent 的模型换成${quote(name)}`,
  setThinkingEffort: (effort) => `用户把思考强度调成${quote(effort)}`,
  installPlugin: (name, options) => `用户从插件市场安装插件${quote(name)}，被问到是否信任第三方来源时选信任${options?.grants === undefined ? '' : `，核对它要的 ${options.grants.length} 项权限后同意`}${options?.asksToAuthorize === undefined ? '' : `，浏览器随后打开${quote(options.asksToAuthorize)}的授权页`}`,
  setPluginEnabled: (name, enabled) => (enabled ? `用户在已安装的插件里重新打开${quote(name)}` : `用户在已安装的插件里关掉${quote(name)}`),
  uninstallPlugin: (name) => `用户卸载插件${quote(name)}，并在确认框里确认`,
  authorizeMcp: (server) => `产品请用户授权 MCP 服务${quote(server)}，用户在浏览器打开的授权页里点 Approve，产品连上了它`,
  closeAuthorizationPage: (app) => `浏览器打开了${quote(app)}的授权页，用户没有授权就关掉了`,
  connectPluginApp: (plugin, app) => `用户在插件${quote(plugin)}的详情里给应用${quote(app)}点 Connect，在浏览器里授权，产品显示已连接`,
  addDir: (path) => `用户用 /add-dir 把${quote(path)}加进本会话的工作区`,
  setBrowserControl: (state) => (state === 'off' ? '用户在设置里关掉「让 agent 控制内置浏览器」' : '用户在设置里打开「让 agent 控制内置浏览器」'),
  setAgentDownloadLimit: (limit) => `用户在浏览器设置里把 agent 下载上限改为「${limit}」`,
  takeOverBrowser: () => '用户接管内置浏览器，等控制工具栏消失',
  answerUpload: (choice, file) => `用户核对上传文件${quote(file)}，${choice === 'allow' ? '允许上传一次' : '拒绝上传'}`,
  expectPageDialog: (message, answerer) => `检查内置浏览器弹出了写着${quote(message)}的网页对话框，${answerer === 'agent' ? '标着由 agent 回答' : '没有 agent 的标记，由用户回答'}`,
  answerPageDialog: (message, button) => `用户在写着${quote(message)}的网页对话框里点「${button}」`,
  closeBrowserTab: (title) => `用户关掉内置浏览器里标题为${quote(title)}的标签`,
  setSitePermission: (permission, setting) => `用户在地址栏的站点信息里把「${permission}」设成「${setting}」`,
  copyFromLinkedPage: (link, button, copied) => `用户点开回复里的本地页面链接${quote(link)}，在页面上按「${button}」，剪贴板里是${quote(copied)}`,
  deleteSiteData: () => '用户在地址栏的站点信息里删除这个站点的数据',
  setPlanMode: (state) => (state === 'on' ? '用户打开计划模式' : '用户关掉计划模式'),
  expectModes: (modes) => (modes.length === 0 ? '检查底栏没有显示任何模式' : `检查底栏显示的模式依次是${modes.map((mode) => MODE_WORDS[mode]).join('、')}`),
  btw: (question, reply) => `用户用 /btw 问旁路问题${quote(question)}，看到旁路回答${quote(reply)}后回到主对话`,
  btwDuringTurn: (question, reply) => `用户在回合进行中用 /btw 问旁路问题${quote(question)}，看到旁路回答${quote(reply)}后回到主对话`,
  startGoal: (objective, by) => `用户${by === 'command' ? '在输入框里用 /goal ' : ''}开始一个目标${quote(objective)}`,
  controlGoal: (action, by) => `${GOAL_ACTION_STEPS[action]}${by === 'command' ? `，用输入框里的 /goal ${action}` : ''}`,
  expectGoal: (state) => GOAL_STATE_STEPS[state],
  runInTerminal: (command) => `用户在终端面板里运行${quote(command)}`,
  expectTerminal: (line) => `检查终端面板里有一行${quote(line)}`,
  runShell: (command) => `用户在输入框里按 ! 进入 shell 模式，运行${quote(command)}`,
  expectShellOutput: (command, line) => `检查对话里${quote(command)}的输出有一行${quote(line)}`,
  closeTerminal: (answer) => (answer === undefined ? '用户关掉当前的终端标签，产品不问就关掉' : answer === 'cancel' ? '用户关当前的终端标签，产品问要不要结束正在跑的程序，用户点「Cancel」，标签还在' : '用户关当前的终端标签，产品问要不要结束正在跑的程序，用户点「Terminate and close」'),
  quoteTerminalOutput: (line, text) => `用户选中终端里的${quote(line)}，点「Add to chat」，接着输入${quote(text)}发送`,
  expectTodos: (todos) => (todos.length === 0 ? '检查没有待办清单' : `检查待办清单依次是${todos.map(({ title, status }) => `${quote(title)}（${TODO_STATUS_WORDS[status]}）`).join('、')}`),
  addProvider: (provider) => `用户在设置里添加 OpenAI 兼容的自定义服务商${quote(provider.name)}`,
  editProvider: (name, change) => `用户在设置里${'displayName' in change ? '修改显示名称' : '更换密钥'}，服务商为${quote(name)}`,
  deleteProvider: (name) => `用户在设置里删除服务商${quote(name)}`,
  sendWithoutModel: (text) => `用户发送${quote(text)}，产品先要求选择模型、什么也没发`,
  sendWithoutSignIn: (text) => `用户没登录时发送${quote(text)}，产品先要求登录；用户取消，文字一直留在输入框里`,
  expectStartupFailure: (reason) => `查 Desktop 打开的是「本地服务起不来」的故障页，写明原因${quote(reason)}，并给出「Retry connection」`,
  retryConnection: () => '用户在故障页上点「Retry connection」，Desktop 重新启动本地服务、进入主界面',
  importCliSession: (title) => `用户从侧栏导入并打开另一个终端的会话${quote(title)}`,
  sendWhileInUse: (text, holder) => `用户发送${quote(text)}，产品说这个会话正被另一个 ${holder} 使用，没有发出去`,
  retrySend: () => '用户在「Session in use」提示里选 Retry，消息发了出去',
  retryStillInUse: () => '用户在「Session in use」提示里选 Retry，产品说会话仍被占用，给出「Take over」',
  takeOver: (answer) => {
    if (answer === undefined) return '用户点「Take over」，对方交出会话，消息发了出去';
    if ('refusedBecause' in answer) return `用户点「Take over」，对方没有交出会话，产品说明原因${quote(answer.refusedBecause)}，消息回到输入框`;
    if ('stopsTasks' in answer) return `用户点「Take over」，产品列出对方的后台任务${answer.stopsTasks.map(quote).join('、')}，用户确认停掉它们再接管，消息发了出去`;
    return `用户点「Take over」，产品列出对方的后台任务${answer.keepsTasks.map(quote).join('、')}，用户取消，消息回到输入框`;
  },
  expectTakenOver: (owner, draft) => `检查窗口标为只读，写明被 ${owner} 接管；用户写下${quote(draft)}按回车，没有发出去，草稿还在`,
  takeOverHere: () => '用户在只读提示里点「Take over here」，窗口恢复可写，草稿还在',
  sendWithoutProject: (text) => `用户还没有项目时发送${quote(text)}，产品先要求建项目；用户把测试工作区建成项目后，这条消息发了出去`,
  stopServer: () => '用户在终端里按 Ctrl+C 停掉独立的 kimi web 服务，保留聊天窗口',
  startServer: () => '用户在终端里用同一个端口重新启动 kimi web，原窗口自动重连',
  steerOffline: (text, attachment) => `回合进行中断了网，用户追加${quote(text)}${attachment === undefined ? '' : `和附件${quote(attachment)}`}，提示连不上服务，消息没有发出、${attachment === undefined ? '文字' : '文字和附件'}回到输入框`,
  sendWithoutServer: (text) => `用户发送${quote(text)}，提示连不上服务，消息没有发出、文字回到输入框`,
  signIn: () => '用户登录 Kimi 账号，在产品打开的授权页里同意',
  signOut: () => '用户退出 Kimi 账号',
  logOutOfProvider: (name) => `用户用 /logout 移除服务商${quote(name)}`,
  rateReply: (reply, rating, feedback) => {
    if (rating === 'none') return `用户撤销对回复${quote(reply)}的评价`;
    if (rating === 'up') return `用户给回复${quote(reply)}点赞`;
    if (feedback === undefined) return `用户给回复${quote(reply)}点踩，不填原因就关掉弹窗`;
    const text = feedback.text === undefined ? '' : `，写下${quote(feedback.text)}`;
    return `用户给回复${quote(reply)}点踩，选原因 ${feedback.reasons.join('、')}${text}，${feedback.conversation === true ? '勾选附上这段对话' : '不附对话'}${feedback.closeEarlierReceipts === true ? '，关掉先前反馈的回执' : ''}并提交`;
  },
  sendFeedback: (text, options) =>
    `用户用 /feedback 提交反馈${quote(text)}，${options?.conversation === true ? '勾选附上这段对话' : '不附对话'}${options?.media === undefined || options.media.length === 0 ? '' : `，选上${options.media.map(quote).join('、')}`}${options?.diagnostics === true ? '，勾选附上诊断日志' : ''}${options?.closeEarlierReceipts === true ? '，提交前关掉先前反馈的回执' : ''}`,
  startProject: (name) => `用户从侧栏新建项目${quote(name)}，看到简短的欢迎语`,
  openProject: (name) => `用户在侧栏打开项目${quote(name)}`,
  expectThreads: (threads) => `用户在 Sub-sessions 里看到${threads.map((item) => `${quote(item.title)}（${item.status}）`).join('、')}`,
  sendInThread: (title, text) => `用户打开子会话${quote(title)}并直接发送${quote(text)}`,
  answerThread: (title, option, from) => `用户在${from === 'thread' ? '子会话' : '项目对话'}里用${quote(option)}回答子会话${quote(title)}的问题`,
  expectProjectLine: (text) => `用户在项目对话里看到一行${quote(text)}`,
  followProjectLine: (text, thread) => `用户点开${quote(text)}这一行里的子会话${quote(thread)}`,
  continueThreads: () => '用户点击“全部继续”，让中断的子会话接着工作',
  expectQueuedInThread: (title, texts) => `子会话${quote(title)}里${texts.length === 0 ? '没有排队的消息' : `依次排着${texts.map(quote).join('、')}`}`,
  switchLanguage: (language) => `用户在设置里把界面语言换成${quote(language)}`,
  startChineseProject: (name) => `用户在中文界面里新建项目${quote(name)}，看到中文的欢迎语和面板标签`,
  takeOverThreadPage: (title) => `用户打开子会话${quote(title)}正在用的网页并接管`,
  handBackThreadPage: (title) => `用户把网页交还给子会话${quote(title)}`,
  openThread: (title) => `用户在 Sub-sessions 里打开子会话${quote(title)}`,
  expectProjectWorktrees: (rows) => `项目设置的 Worktrees 页列出${rows.length === 0 ? '零个工作树' : rows.map((row) => `${quote(row.title)}（${row.status}）`).join('、')}`,
  expectManagedWorktrees: (project, titles) => `应用设置的 Worktrees 页在项目${quote(project)}下只列出${titles.map(quote).join('、')}，不能在这里删除`,
  markThreadDone: (title) => `用户把子会话${quote(title)}标成完成`,
  mergeThreads: (titles) => `协调者问完成的工作怎么处理，用户${titles.length > 1 ? `勾选${titles.map(quote).join('、')}，` : ''}点“Add to main on this computer”，把${titles.map(quote).join('、')}加进主文件夹`,
  removeProjectWorktree: (title, files, choice) => `用户在 Worktrees 页删除${quote(title)}的工作树，看到${files.length === 0 ? '不会丢东西' : `没提交的文件${files.map(quote).join('、')}`}，选择${choice === 'cancel' ? '取消' : '删除'}`,
  deleteThread: (title, files, choice) => `用户删除子会话${quote(title)}，看到${files.length === 0 ? '不会丢文件' : `没提交的文件${files.map(quote).join('、')}`}，选择${choice === 'cancel' ? '取消' : '删除'}`,
  writeSetupScript: (text) => `用户在项目设置里写准备脚本${quote(text)}，保存即批准`,
  expectSetupScript: (status) => `项目设置里准备脚本的状态是${quote(status)}`,
  reviewSetupScript: (review, choice) => `用户查看${quote(review.changedBy)}对准备脚本的改动，${choice === 'use' ? '批准新版本' : '保留旧版本'}`,
  forwardToThread: (title, text) => `用户在项目对话里用 @ 选中子会话${quote(title)}，写${quote(text)}并发送`,
  queueInThread: (title, text) => `子会话${quote(title)}还在工作时，用户给它发${quote(text)}，消息排队`,
  commandInThread: (title, command) => `用户在子会话${quote(title)}的输入框里执行${quote(command)}`,
  expectThreadCommands: (title, names) => `用户在子会话${quote(title)}的输入框里输入 /，菜单里除了技能只有${names.map(quote).join('、')}`,
  sendNowInThread: (title, text) => `用户在子会话${quote(title)}里对排队的${quote(text)}点 Send now`,
  expectThreadAt: (title, text) => `子会话${quote(title)}打开着，停在${quote(text)}这条消息上`,
  returnToProjectChat: (title, text) => `用户在子会话${quote(title)}里从${quote(text)}这条消息回到项目对话，停在同一条消息上`,
  addProjectFolder: (folder) => `用户把文件夹${quote(folder)}加到项目的 Associated Files，并允许项目读取它`,
  expectProjectFiles: (files) => `用户在 Associated Files 的列表和图库里都看到${files.map((file) => `${quote(file.name)}（${file.note}）`).join('、')}`,
  createRole: (role) => `用户在项目设置的子会话页填表新建子会话模板${quote(role.name)}`,
  expectRole: (role) => `用户在项目设置的子会话页打开子会话模板${quote(role.name)}，看到它的图标、颜色和文字`,
  changeRoleByPrompt: (name, text) => `用户在子会话模板${quote(name)}上选“用提示词修改”，补上${quote(text)}并发送`,
  expectRoleChange: (role) => `用户展开“修改了模板${quote(role)}”这一行，看到改动前后`,
  writeMemoryNote: (file) => `用户在项目设置的 Memory 里写笔记${quote(file)}并保存`,
  changeProjectSettings: (settings) => `用户在项目设置里改${Object.keys(settings).join('、')}`,
  expectProjectSettings: (settings) => `用户打开项目设置，看到${Object.entries(settings).map(([key, value]) => `${key}=${String(value)}`).join('、')}`,
  expectProjects: (names) => `侧栏的 Projects 里${names.length === 0 ? '没有项目' : `依次是${names.map(quote).join('、')}`}`,
  archiveProject: (name) => `用户在侧栏归档项目${quote(name)}`,
  deleteProject: (name, says) => `用户删除项目${quote(name)}，先看到会删除${says.deleted.map(quote).join('、')}，会留下${says.stays.map(quote).join('、')}`,
};

export const DISK_TITLES = {
  worktrees: () => '用户在终端里列出工作区的其他 worktree',
  worktreeRead: (path: string, file: string): string => `用户在磁盘上读取 worktree ${quote(path)}里的${quote(file)}`,
  write: (path: string, content: string): string => `用户在磁盘上把${quote(path)}写成${quote(content.replaceAll('\n', String.raw`\n`))}`,
  file: (path: string, content: string): string => `检查磁盘：${quote(path)}的内容是${quote(content.replaceAll('\n', String.raw`\n`))}`,
  missing: (path: string): string => `检查磁盘：${quote(path)}不存在`,
  exited: (path: string): string => `检查进程：命令记在${quote(path)}里的进程已经退出`,
};

export const CLOCK_TITLE = (time: string): string => `本机的时间变成${quote(time)}`;

export const CONFIG_TITLE = '用户编辑配置文件';

export const FREE_SERVER_FOLDER_TITLE = '用户删掉占着 server/instances 登记目录位置的文件';

export const IDLE_SESSIONS_RELEASED_TITLE = '等几秒，直到没有客户端还占着空闲的会话';

export const SESSION_IN_USE_TITLE = '等到有客户端占着会话';

export const SECOND_CLIENT_TITLE = '用户在浏览器里另开一个标签页，打开同一个会话的地址';

export const SECOND_CLIENT_PREFIX = '另一个标签页里：';

export const SECOND_TERMINAL_TITLE = '用户另开一个终端，在同一个工作区里运行 kimi';

export const SECOND_TERMINAL_PREFIX = '另一个终端里：';

export const GIT_TITLE = (args: readonly string[]): string => `用户在终端里运行${quote(['git', ...args].join(' '))}`;

export const MCP_TITLES = {
  addTool: (server: string, tool: string): string => `MCP 服务${quote(server)}新增工具${quote(tool)}，等产品重新读取工具清单`,
  updateTool: (server: string, tool: string): string => `MCP 服务${quote(server)}修改工具${quote(tool)}，等产品重新读取工具清单`,
  removeTool: (server: string, tool: string): string => `MCP 服务${quote(server)}删除工具${quote(tool)}，等产品重新读取工具清单`,
  disconnect: (server: string): string => `MCP 服务${quote(server)}断开所有连接，等产品重新连上并读取工具清单`,
};
