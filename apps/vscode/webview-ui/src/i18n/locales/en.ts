export default {
  chatMessage: {
    forkFromPoint: 'Fork conversation from this point',
    forkConversation: 'Fork Conversation',
    kimi: 'Kimi',
  },
  copyButton: {
    copyMessage: 'Copy message',
  },
  chatStatus: {
    tokenUsage: 'Token Usage',
    context: 'Context',
    input: 'Input',
    output: 'Output',
    contextWindowUsage: 'Context Window Usage',
    totalInputTokens: 'Total Input Tokens',
    outputTokens: 'Output Tokens',
    retry: 'Retry {{next}}/{{max}}',
    retryingIn: 'Retrying in {{seconds}}s: {{message}}',
    cacheBreak: 'Prompt cache invalidated — about {{tokens}} tokens were reprocessed at full price.',
  },
  thinking: {
    thinking: 'Thinking',
  },
  header: {
    session: 'Session',
    history: 'History',
    messages: 'Messages',
    startNewConversation: 'Start New Conversation?',
  },
  login: {
    skip: 'Skip',
    subscribe: 'Subscribe',
  },
  mcpServers: {
    name: 'Name',
    transport: 'Transport',
    command: 'Command',
    arguments: 'Arguments',
    recommended: 'Recommended',
    cancel: 'Cancel',
  },
  actionMenu: {
    settings: 'Settings',
    support: 'Support',
    account: 'Account',
    workspaceDisabledNamed: '{{name}} · Workspace disabled (contact your workspace administrator)',
    personalWorkspace: 'Personal workspace',
    disabledContactAdmin: 'Disabled · Contact admin',
    businessWorkspace: 'Business workspace',
    searchWorkspaces: 'Search workspaces…',
    kimiUser: 'Kimi User',
    processing: 'Processing…',
    signOut: 'Sign out',
    signIn: 'Sign in',
  },
  sessionList: {
    deleteConversation: 'Delete Conversation?',
    switchConversation: 'Switch Conversation?',
  },
  queuedMessages: {
    insertNow: 'Insert now (steer)',
  },
  inputArea: {
    exitPlanMode: 'Exit Plan Mode',
  },
  bridgeErrors: {
    requestFailed: 'Request failed: {{detail}}',
  },
  approval: {
    respondFailed: 'Could not send your answer: {{detail}}',
  },
  fileChanges: {
    undoAllConfirm: 'Undo changes in {{count}} file(s)? Their current contents are saved first.',
    confirmUndoAll: 'Undo {{count}} file(s)',
    cancel: 'Cancel',
    restoreOverwritten: 'Restore overwritten content',
    restore: 'Restore',
    recoveryEmpty: 'No overwritten content was saved for this session.',
    recoveryReadFailed: 'Unable to read the saved content: {{detail}}',
    recoveryRestoreFailed: 'Unable to restore the saved content: {{detail}}',
  },
} as const;
