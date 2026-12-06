export default {
  chatMessage: {
    forkFromPoint: '从此处创建分支对话',
    forkConversation: '创建分支对话',
    kimi: 'Kimi',
  },
  copyButton: {
    copyMessage: '复制消息',
  },
  chatStatus: {
    tokenUsage: 'Token 用量',
    context: '上下文',
    input: '输入',
    output: '输出',
    contextWindowUsage: '上下文窗口使用率',
    totalInputTokens: '输入 Token 总数',
    outputTokens: '输出 Token 数',
    retry: '重试 {{next}}/{{max}}',
    retryingIn: '{{seconds}} 秒后重试：{{message}}',
    cacheBreak: '提示缓存已失效，约 {{tokens}} token 已按全价重新处理。',
  },
  thinking: {
    thinking: '思考中',
  },
  header: {
    session: '会话',
    history: '历史',
    messages: '消息',
    startNewConversation: '开始新对话？',
  },
  login: {
    skip: '跳过',
    subscribe: '订阅',
  },
  mcpServers: {
    name: '名称',
    transport: '传输方式',
    command: '命令',
    arguments: '参数',
    recommended: '推荐',
    cancel: '取消',
  },
  actionMenu: {
    settings: '设置',
    support: '支持',
    account: '账号',
    workspaceDisabledNamed: '{{name}} · 工作区已停用（请联系工作区管理员）',
    personalWorkspace: '个人工作区',
    disabledContactAdmin: '已停用 · 联系管理员',
    businessWorkspace: '企业工作区',
    searchWorkspaces: '搜索工作区…',
    kimiUser: 'Kimi 用户',
    processing: '处理中…',
    signOut: '退出登录',
    signIn: '登录',
  },
  sessionList: {
    deleteConversation: '删除对话？',
    switchConversation: '切换对话？',
  },
  queuedMessages: {
    insertNow: '立即插入（指引）',
  },
  inputArea: {
    exitPlanMode: '退出计划模式',
  },
  bridgeErrors: {
    requestFailed: '请求失败：{{detail}}',
  },
  approval: {
    respondFailed: '无法提交你的选择：{{detail}}',
  },
  fileChanges: {
    undoAllConfirm: '撤销 {{count}} 个文件的改动？当前内容会先被保存一份。',
    confirmUndoAll: '撤销 {{count}} 个文件',
    cancel: '取消',
    restoreOverwritten: '恢复被覆盖的内容',
    restore: '恢复',
    recoveryEmpty: '当前会话没有保存过被覆盖的内容。',
    recoveryReadFailed: '无法读取已保存的内容：{{detail}}',
    recoveryRestoreFailed: '无法恢复已保存的内容：{{detail}}',
  },
} as const;
