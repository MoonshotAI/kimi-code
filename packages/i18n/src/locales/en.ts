export const en = {
  // ============================================================================
  // agent-core errors
  // ============================================================================
  errors: {
    configInvalid: 'Invalid configuration',
    managedPolicyBlocked: 'Blocked by organization policy',
    managedPolicyInvalid: 'Invalid organization policy',
    sessionNotFound: 'Session not found',
    sessionAlreadyExists: 'Session already exists',
    sessionIdInvalid: 'Invalid session id',
    sessionIdRequired: 'Session id required',
    sessionIdEmpty: 'Session id is empty',
    sessionTitleEmpty: 'Session title is empty',
    sessionStateNotFound: 'Session state missing',
    sessionStateInvalid: 'Session state invalid',
    sessionForkActiveTurn: 'Cannot fork session during active turn',
    sessionExportNotFound: 'Session export directory missing',
    sessionExportMissingVersion: 'Export version is missing',
    sessionClosed: 'Session is closed',
    sessionPermissionModeInvalid: 'Invalid permission mode',
    sessionThinkingEmpty: 'Thinking value is empty',
    sessionModelEmpty: 'Model is empty',
    sessionPlanModeInvalid: 'Invalid plan mode',
    sessionApprovalHandlerError: 'Approval handler threw',
    sessionQuestionHandlerError: 'Question handler threw',
    sessionInitFailed: 'Session init failed',
    agentNotFound: 'Agent not found',
    turnAgentBusy: 'Agent is busy',
    agentNotClosable: 'Agent cannot be closed',
    turnNotContinuable: 'Turn cannot be continued',
    goalAlreadyExists: 'A goal is already active',
    goalNotFound: 'No goal found',
    noCurrentGoal: 'No current goal',
    goalObjectiveEmpty: 'Goal objective is empty',
    goalObjectiveTooLong: 'Goal objective is too long',
    goalStatusInvalid: 'Invalid goal status transition',
    goalMetadataReserved: 'Goal metadata is reserved',
    goalNotResumable: 'Goal is not resumable',
    modelNotConfigured: 'No model configured',
    providerNotSet: 'Provider not set',
    modelConfigInvalid: 'Invalid model configuration',
    authLoginRequired: 'Login required',
    contextOverflow: 'Context window overflow',
    loopMaxStepsExceeded: 'Turn exceeded max steps',
    providerApiError: 'Provider API error',
    providerFiltered: 'Provider filtered response',
    providerRateLimit: 'Provider rate limit',
    providerAuthError: 'Provider authentication error',
    providerConnectionError: 'Provider connection error',
    skillNotFound: 'Skill not found',
    skillTypeUnsupported: 'Skill type not supported',
    skillNameEmpty: 'Skill name is empty',
    recordsWriteFailed: 'Failed to write records',
    compactionFailed: 'Compaction failed',
    compactionUnable: 'Unable to compact',
    taskTaskIdEmpty: 'Background task id is empty',
    mcpServerNotFound: 'MCP server not found',
    mcpServerDisabled: 'MCP server is disabled',
    mcpStartupFailed: 'MCP server startup failed',
    mcpToolNameCollision: 'MCP tool name collision',
    pluginNotFound: 'Plugin not found',
    pluginLoadFailed: 'Plugin state failed to load',
    requestInvalid: 'Invalid request',
    requestWorkDirRequired: 'workDir is required',
    requestPromptInputEmpty: 'Prompt input is empty',
    shellGitBashNotFound: 'Git Bash not found',
    notImplemented: 'Not implemented',
    internal: 'Internal error',
    paginationMutuallyExclusive: 'before_id and after_id are mutually exclusive',
    indexHtmlNotAFile: 'index.html is not a file',
  },

  gitMemory: {
    unavailable: {
      notARepo:
        'Git Memory is unavailable because {{cwd}} is not inside a git repository. Start Kimi Code from a repository directory to enable it.',
      spawnFailed:
        'Git Memory is unavailable for {{cwd}} because the Git executable is unavailable. Install Git or fix PATH, then retry.',
      permission:
        'Git Memory cannot access {{cwd}} because Git denied permission. Check the repository permissions; for dubious ownership, run git config --global --add safe.directory <path>.',
      timeout:
        'Git Memory is temporarily unavailable for {{cwd}}. Kimi Code will retry automatically.',
    },
  },

  plugin: {
    manifestNotFound: 'No manifest at {{path}}',
    manifestParseFailed: 'Failed to parse {{name}}: {{error}}',
    manifestMustBeObject: 'manifest must be a JSON object',
    nameRequired: '"name" is required',
    nameMustMatch: '"name" must match {{regex}} (got "{{name}}")',
    unsupportedField: '"{{field}}" is present but not supported by Kimi plugins',
    skillsMustBeStringOrArray: '"skills" must be a string or string[]',
    skillsPathDotSlash: '"skills" path must start with "./" (got "{{entry}}")',
    skillsPathOutside: '"skills" path resolves outside the plugin ({{entry}})',
    skillsPathNotDir: '"skills" path is not a directory ({{entry}})',
    dirFieldMustBeStringOrArray: '"{{field}}" must be a string or string[]',
    dirFieldPathDotSlash: '"{{field}}" path must start with "./" (got "{{entry}}")',
    dirFieldPathOutside: '"{{field}}" path resolves outside the plugin ({{entry}})',
    dirFieldPathNotDir: '"{{field}}" path is not a directory ({{entry}})',
    fieldPathDotSlash: '"{{field}}" path must start with "./" (got "{{value}}")',
    fieldPathOutside: '"{{field}}" path resolves outside the plugin ({{value}})',
    sessionStartMustBeObject: '"sessionStart" must be an object',
    sessionStartSkillRequired: '"sessionStart.skill" is required when sessionStart is present',
    mcpServersMustBeObject: '"mcpServers" must be an object',
    mcpServersNameRequired: '"mcpServers" entries must have a non-empty name',
    mcpServerInvalid: 'Invalid MCP server "{{name}}": {{error}}',
    hooksMustBeArray: '"hooks" must be an array',
    hookInvalid: 'Invalid hook at index {{index}}: {{error}}',
    commandsMustBeStringOrArray: '"commands" must be a string or string[]',
    commandsEntryInvalid: '"commands" entry must be a directory or .md file ({{entry}})',
    mcpServerCommandPath: '"mcpServers.{{name}}.command" must be a PATH command or start with "./"',
  },

  session: {
    newSession: 'New Session',
  },

  tools: {
    grepTimedOut: 'Grep timed out after {{seconds}}s. Try a more specific path or pattern.',
    grepPartial: 'Grep timed out after {{seconds}}s; partial results returned',
    grepAborted: 'Grep aborted',
    agentResumeTimedOut: 'Agent timed out after {{timeout}}.',
    listingBackgroundTasks: 'Listing background tasks',
    creatingGoal: 'Creating a goal',
    readingTodoList: 'Reading todo list',
    clearingTodoList: 'Clearing todo list',
    updatingTodoList: 'Updating todo list',
    noMatchesFound: 'No matches found',
    noNonSensitiveMatches: 'No non-sensitive matches found',
    askingUserQuestions: 'Asking user questions',
    askUserQuestion: 'Ask user question',
  },

  flags: {
    toolSelectTitle: 'Tool select (progressive tool disclosure)',
    toolSelectDesc:
      'Keep MCP tool schemas out of the immutable top-level tools[]; the model loads them on demand via the select_tools tool. Only takes effect on models whose capability catalog declares dynamically loaded tools.',
    rpcMicrotaskTitle: 'RPC microtask scheduling',
    rpcMicrotaskDesc:
      'Use queueMicrotask instead of setTimeout(0) for in-process RPC simulation, reducing per-call latency.',
  },

  // ============================================================================
  // agent-core-v2 errors (P0 — error info blocks)
  // ============================================================================
  v2Errors: {
    internal: 'Internal error',
    notImplemented: 'Not implemented',
    shellNotFoundAction:
      'No usable shell was found. Run `kimi shells provision --bash` to install the bundled bash payload, install MSYS2 (winget install MSYS2.MSYS2) or Git for Windows, or set KIMI_SHELL_PATH to a shell executable.',
    loopMaxStepsExceeded: 'Loop max steps exceeded',
    loopMaxStepsAction:
      'Raise loop_control.max_steps_per_turn in config.toml, or run "/update-config" then "/reload".',
    loopMaxStepsMessage:
      'Turn exceeded maxSteps={{maxSteps}}. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".',
    providerSafetyBlocked: 'Provider safety policy blocked the response.',
    goalAlreadyExists: 'A goal is already active',
    goalAlreadyExistsAction: 'Use "/goal replace <objective>" to replace the current goal.',
    goalNotFound: 'No goal found',
    goalNotFoundAction: 'Start a goal with "/goal <objective>" first.',
    goalObjectiveEmpty: 'Goal objective is empty',
    goalObjectiveEmptyAction: 'Provide a non-empty objective.',
    goalObjectiveTooLong: 'Goal objective is too long',
    goalObjectiveTooLongAction:
      'Keep the objective under 4000 characters; reference long details by file path.',
    goalCompletionCriterionEmpty: 'Goal completion criterion is required',
    goalCompletionCriterionEmptyAction:
      'Provide a concrete, verifiable completion criterion (e.g. a test passing or a command exiting 0). Ask the user first when the request is vague.',
    goalCompletionCriterionTooShort: 'Goal completion criterion is too short',
    goalCompletionCriterionTooShortAction:
      'Describe a concrete, checkable done condition instead of a placeholder.',
    goalStatusInvalid: 'Invalid goal status transition',
    goalStatusInvalidAction:
      'Only an active goal can be paused; resume a blocked goal with "/goal resume".',
    goalMetadataReserved: 'Goal metadata is reserved',
    goalMetadataReservedAction:
      'Do not write metadata.custom.goal directly; use the goal lifecycle methods.',
    goalNotResumable: 'Goal is not resumable',
    goalNotResumableAction: 'Only paused or blocked goals can be resumed.',
    goalUnsupportedAgent: 'Goals are unavailable for subagents',
    goalUnsupportedAgentAction: 'Run goal lifecycle commands on the main agent.',
    authLoginRequired: 'Login required',
    authLoginRequiredAction: 'Run /login to authenticate with the OAuth provider.',
    authProvisioningRequired: 'Provider provisioning required',
    authProvisioningRequiredAction: 'Configure a provider via /login or the providers endpoint.',
    authTokenMissing: 'Provider credential missing',
    authTokenMissingAction: 'Configure an API key or complete OAuth login for the provider.',
    authTokenUnauthorized: 'Provider credential unauthorized',
    authTokenUnauthorizedAction: 'Re-authenticate with the OAuth provider.',
    authModelNotResolved: 'Model not resolved',
    authModelNotResolvedAction: 'Set a default model or configure the requested model alias.',
    providerRateLimit: 'Provider rate limit',
    providerRateLimitAction: 'Retry after the provider rate limit resets.',
    providerFiltered: 'Provider filtered response',
    providerFilteredAction:
      'Revise the prompt or model configuration to avoid provider safety filtering.',
    providerAuthError: 'Provider authentication failed',
    providerAuthErrorAction: 'Check provider credentials and authentication configuration.',
    providerOverloaded: 'Provider overloaded',
    providerOverloadedAction: 'Retry after the provider recovers from overload.',
    contextOverflow: 'Context overflow',
    contextOverflowAction: 'Compact the conversation or retry with fewer tokens.',
    providerNotFound: 'Provider not found',
    providerNotFoundAction: 'Check the provider id or configure the provider first.',
    modelNotFound: 'Model not found',
    modelNotFoundAction: 'Check the model alias or configure the model first.',
    fileNotFound: 'File not found',
    fileNotFoundAction: 'Check the file_id or upload the file again.',
    fileTooLarge: 'Upload too large',
    fileTooLargeAction: 'Upload a smaller file (limit is 50 MiB).',
    pathNotFound: 'Path not found',
    pathIsDirectory: 'Path is a directory',
    pathNotDirectory: 'Path is not a directory',
    pathAlreadyExists: 'Path already exists',
    permissionDenied: 'Permission denied',
    permissionDeniedAction: 'Check the file permissions of the target path.',
    directoryNotEmpty: 'Directory not empty',
    fsUnavailable: 'Filesystem unavailable',
    fsError: 'Filesystem error',
    processSpawnFailed: 'Failed to spawn process',
    processSpawnFailedAction: 'Check that the command exists and is executable.',
    processKillFailed: 'Failed to kill process',
    storageNotFound: 'Stored value not found',
    storageDecodeFailed: 'Stored data is corrupted',
    storageDecodeFailedAction:
      'Inspect the stored document; it is not valid for its declared format.',
    storageCorrupted: 'Stored data is corrupted',
    storageCorruptedAction:
      'Inspect the backing store; the corrupted entry must be repaired or dropped.',
    storageIoFailed: 'Storage I/O failed',
    storageLocked: 'Storage is locked',
    storageLockedAction: 'Another process holds the store; close it or retry later.',
    wireDuplicateOp: 'Duplicate wire op type',
    wireDuplicateOpAction:
      'Two ops registered the same type; rename one. This is a build-time bug.',
    wireCycle: 'Wire dispatch cycle',
    wireCycleAction: 'An onChange handler re-dispatches endlessly; break the op cycle.',
    wireUnknownRecord: 'Unknown wire record',
    wireUnknownRecordAction: 'The record was written by a newer version; upgrade or drop it.',
    wireWriteFailed: 'Wire journal write failed',
    compactionNoMessages: 'No messages to compact in current history.',
    compactionActiveTurn:
      'Cannot compact while a turn is active. Wait for it to finish, then retry.',
    compactionOverflowFailed:
      'Compaction failed to bring the context under the model window after {{attempts}} attempts.',
    compactionLimitExceeded: 'Compaction limit exceeded ({{limit}}).',
    mcpFileReadFailed: 'Failed to read {{filePath}}: {{error}}',
    mcpJsonParseFailed: 'Invalid JSON in {{filePath}}: {{error}}',
    mcpSchemaInvalid: 'Invalid MCP server config in {{filePath}}: {{error}}',
    mcpResultTooLarge: 'MCP tool result too large: ~{{mb}} MB exceeds {{limitMb}} MB limit',
    swarmMinInputs: 'AgentSwarm requires at least 2 items unless resume_agent_ids is provided.',
    swarmMaxSubagents: 'AgentSwarm supports at most {{count}} subagents.',
    swarmPromptRequired: 'prompt_template is required when items are provided.',
    swarmPromptPlaceholder: 'prompt_template must include the {{placeholder}} placeholder.',
    swarmDuplicatePrompts:
      'Duplicate subagent prompts from items {{indexA}} and {{indexB}}. AgentSwarm requires distinct subagents.',
    tooManyBackgroundTasks: 'Too many background tasks are already running.',
    planModeAlreadyActive: 'Already in plan mode',
    mainAgentNotFound: 'Main agent was not found',
    mainAgentNoModel: 'Main agent has no model bound',
    initFailed: 'Init failed',
    callerAgentNotFound: 'Caller agent "{{agentId}}" does not exist',
    subagentNotFound: 'Agent instance "{{agentId}}" does not exist',
    unknownAgentType: 'Unknown agent type: "{{type}}"',
    callerAgentNoModel: 'Caller agent has no model bound',
    subagentNotSubagent: 'Agent instance "{{agentId}}" is not a subagent',
    subagentWrongParent: 'Agent instance "{{agentId}}" does not belong to this parent agent',
    subagentAlreadyRunning:
      'Agent instance "{{agentId}}" is already running and cannot run concurrently',
    subagentDepthExceeded:
      'Subagent delegation depth exceeded (max {{maxDepth}}) — use a persistent subagent or restructure the delegation',
    rgNotAvailable: 'ripgrep (rg) is not available on PATH',
    pathRejectedEmpty: 'path "{{path}}" rejected (empty)',
    pathRejectedAbsolute: 'path "{{path}}" rejected (absolute)',
    pathRejectedDotdot: 'path "{{path}}" rejected (dotdot segment)',
    pathEscapesWorkspace: 'path "{{path}}" escapes workspace',
    permissionPatternEmpty: 'permission pattern: empty string',
    permissionPatternMissingParen: 'permission pattern: missing closing paren in "{{pattern}}"',
    permissionPatternEmptyTool: 'permission pattern: empty tool name in "{{pattern}}"',
    unknownSession: "unknown session '{{sessionId}}'",
    unknownAgent: "unknown agent '{{agentId}}'",
    agentDoesNotExist: 'Agent "{{agentId}}" does not exist',
    agentTurnCouldNotStart: 'Agent turn could not be started',
    oauthTokenProviderNotConfigured: 'OAuth token provider is not configured.',
    cronExpressionMustBeString: 'cron expression must be a string',
    cronExpressionEmpty: 'cron expression is empty',
    cronStepEmpty: 'cron {{name}} step is empty in "{{term}}"',
    bashToolNotRegistered: 'Bash tool is not registered.',
    mcpSseClientClosed: 'MCP SSE client is closed',
    mcpSseClientClosedDuringStartup: 'MCP SSE client was closed during startup',
    mcpOAuthStoreKeyInvalid: 'Invalid MCP OAuth store key: "{{name}}"',
    mcpOAuthFlowAlreadyDone: 'OAuth flow already completed or cancelled',
    mcpStdioCommandEmpty: 'MCP stdio command must not be empty',
    mcpStdioClientClosed: 'MCP stdio client is closed',
    mcpStdioClientClosedDuringStartup: 'MCP stdio client was closed during startup',
    mcpHttpClientClosed: 'MCP HTTP client is closed',
    mcpHttpClientClosedDuringStartup: 'MCP HTTP client was closed during startup',
    sourceAgentDoesNotExist: 'Source agent "{{sourceAgentId}}" does not exist',
    agentAlreadyExists: 'Agent "{{agentId}}" already exists',
    promptIdsEmpty: 'prompt_ids must not be empty',
    noActivePrompt: 'no active prompt to steer into',
    promptsNotPending: 'one or more prompts are not pending',
    noActiveTurnToSteer: 'no active turn to steer into',
    unknownCommand: 'Unknown command "{{name}}"',
    agentProfileSystemPromptRequired:
      'Agent profile "{{name}}" must define systemPrompt or renderSystemPrompt.',
    webbridgeDaemonNotUp:
      'WebBridge daemon did not come up on {{baseUrl}} — check ~/.kimi-webbridge/logs',
    webbridgeUnsupportedPlatform: 'kimi-webbridge is not supported on {{platform}}/{{arch}}',
    webbridgeStartFailed: 'kimi-webbridge start failed: {{detail}}',
  },

  // ============================================================================
  // agent-core-v2 goal service strings
  // ============================================================================
  v2Goal: {
    cancelledReminder:
      'The user cancelled the current goal. Ignore earlier active-goal reminders for that goal. Handle the next user request normally unless the user starts or resumes a goal.',
    forkClearedReminder:
      'This fork does not have a current goal. Ignore earlier active-goal reminders from the source session. Handle requests normally unless the user starts a new goal.',
    completionCriterionEmpty:
      'A goal needs a completion criterion — a concrete, verifiable condition for "done".',
    completionCriterionTooShort:
      'The completion criterion is too short (minimum {{min}} characters). Describe a concrete, checkable condition for "done".',
    pausedRateLimit: 'Paused after provider rate limit',
    pausedConnectionError: 'Paused after provider connection error',
    pausedAuthError: 'Paused after provider authentication error',
    pausedApiError: 'Paused after provider API error',
    pausedModelConfig: 'Paused after model configuration error',
    pausedRuntime: 'Paused after runtime error',
    pausedContinuationFailure: 'Paused after goal continuation failure',
    pausedProviderFiltered: 'Paused after provider safety policy block',
    budgetLimited: 'Budget limited after goal budget reached',
    llmNotSet: 'LLM not set, send "/login" to login',
    budgetStopReminder:
      "The goal's hard budget was reached. Stop immediately. Do not call any more tools. Write a brief final status message.",
    budgetToolsRejected:
      'Goal budget exhausted; tool calls are rejected. Write your final message.',
    staleToolResult: 'Goal changed since this turn started; ignored stale goal tool call.',
    continuationPromptFallback:
      'Continue working toward the active goal. Keep the self-audit brief.',
    onlyMainAgent: 'Goals are only supported by the main agent',
    objectiveCannotBeEmpty: 'Goal objective cannot be empty',
    objectiveTooLong: 'Goal objective cannot exceed {{max}} characters',
    goalAlreadyExistsReplace: 'A goal already exists; use replace to start a new one',
    cannotPause: 'Cannot pause a goal in status "{{status}}"',
    cannotResume: 'Cannot resume a goal in status "{{status}}"',
    blockedByHook: 'Blocked by UserPromptSubmit hook',
    pausedAfterInterruption: 'Paused after interruption',
    pausedAfterResume: 'Paused after agent resume',
    noCurrentGoal: 'No current goal',
    budgetBlockReason:
      'Budget limited after goal budget reached: {{budgets}} (turn {{turnBudget}}, token {{tokenBudget}}, wall-clock {{wallClockBudget}}ms)',
  },

  // ============================================================================
  // agent-core-v2 MCP strings
  // ============================================================================
  v2Mcp: {
    authToolDescription: 'Authenticate with MCP server "{{serverName}}" via OAuth',
    authToolDescriptionBlock:
      'This server requires an OAuth login that has not yet been completed. Calling this tool starts the authorization flow:\n\n1. The tool prints an authorization URL.\n2. **You must show that URL to the user verbatim** and ask them to open it in a browser, sign in, and approve the kimi-code client.\n3. The tool blocks (up to {{timeoutMinutes}} minutes) until the browser redirects back to the local callback listener.\n4. On success, kimi-code reconnects the MCP server and the real tools replace this synthetic tool.\n\nTake no arguments. Treat the URL as sensitive — do not modify it or strip query parameters.',
    authTimeoutSuffix:
      ' (timeout {{timeoutMinutes}} min). If you cancel, call this tool again to restart the flow.',
    authErrorUrlSuffix:
      '\n\nAuthorization URL (still valid if the listener has not timed out): {{authorizationUrl}}',
    discoveringOAuth: 'Discovering OAuth metadata for {{serverName}}…',
    alreadyAuthorized: 'Already authorized; reconnecting {{serverName}}…',
    authorizedReconnected:
      'MCP server "{{serverName}}" already had valid OAuth credentials. Reconnected; real tools are available now.',
    openUrl: 'Open this URL in your browser to authorize "{{serverName}}":',
    waitingForCallback: 'Waiting for the OAuth callback...',
    authorizedReconnecting: 'Authorized — reconnecting {{serverName}}…',
    authenticated:
      'MCP server "{{serverName}}" authenticated successfully. The real MCP tools have replaced this synthetic authenticate tool.',
    oauthFailed: 'OAuth flow for MCP server "{{serverName}}" did not complete: {{message}}',
    requiresOAuth: '{{name}} requires OAuth — run /mcp-config login {{name}}',
    toolNameCollision:
      '"{{toolName}}" -> {{qualified}} (collides with "{{collidesWith}}" from the same server)',
    serverCollisionSummary:
      'MCP server "{{serverName}}" registered {{count}} tool name(s) that collide',
    losingToolsDropped: 'the losing tools were dropped: {{summary}}',
    outputTruncated:
      '\n\n[Output truncated: exceeded {{limit}} character limit. Use pagination or more specific queries to get remaining content.]',
    binaryPartTooLarge:
      '[{{kind}}_url dropped: ~{{approxMb}} MB exceeds {{capMb}} MB per-part limit. Try a smaller resource.]',
  },

  // ============================================================================
  // agent-core-v2 auth / model / loop strings
  // ============================================================================
  v2Auth: {
    noProvider: 'no provider configured; complete onboarding via /login or the providers endpoint',
    loginRequired: 'OAuth provider "{{providerKey}}" requires login before it can be used.',
  },

  v2Loop: {
    maxStepsExceeded:
      'Turn exceeded maxSteps={{maxSteps}}. If max_steps_per_turn is too small, raise it in config.toml (loop_control.max_steps_per_turn), or run "/update-config" to update it, then "/reload".',
    providerSafetyBlocked: 'Provider safety policy blocked the response.',
  },

  v2Fs: {
    pathNotFound: 'path does not exist',
    pathIsDirectory: 'path is a directory',
    pathNotDirectory: 'path is not a directory',
    pathAlreadyExists: 'path already exists',
    permissionDenied: 'permission denied',
    directoryNotEmpty: 'directory not empty',
    fsUnavailable: 'filesystem unavailable',
    fsError: 'filesystem error',
    opFailed: '{{op}} failed: {{reason}}',
  },

  v2Storage: {
    notFound: 'Stored value not found',
    decodeFailed: 'Stored data is corrupted',
    corrupted: 'Stored data is corrupted',
    ioFailed: 'Storage I/O failed',
    locked: 'Storage is locked',
  },

  v2Wire: {
    duplicateOp: 'Duplicate wire op type',
    cycle: 'Wire dispatch cycle',
    unknownRecord: 'Unknown wire record',
    writeFailed: 'Wire journal write failed',
  },

  v2Model: {
    fileNotFound: 'file not found: {{fileId}}',
    fileTooLarge: 'upload size {{seen}} bytes exceeds limit {{limit}} bytes',
  },

  // ============================================================================
  // kap-server service manager strings
  // ============================================================================
  remoteControl: {
    disconnected: 'Remote Control disconnected: {{error}}',
    connectionSilent: 'Remote Control {{label}} connection silent for {{seconds}}s; reconnecting…',
    messageError: 'Remote Control message error: {{error}}',
    httpMessageError: 'Remote Control HTTP message error: {{error}}',
    httpForwardingFailed: 'Remote Control HTTP forwarding failed: {{error}}',
  },
  svc: {
    common: {
      description: 'Kimi Code local server (managed by `kimi server install`)',
    },
    schtasks: {
      alreadyExists: 'Scheduled task "{{name}}" already exists. Rerun with --force to replace it.',
      installButRunFailed: 'Task {{status}} but /Run failed: {{error}}.',
      installed: 'Kimi server scheduled task {{status}} ({{name}}, port {{port}}).',
      nothingToRemove: 'Scheduled task was not installed; nothing to remove.',
      deleteFailed: 'schtasks /Delete failed: {{error}}',
      removed: 'Scheduled task removed ({{name}}).',
      notInstalled: 'Scheduled task is not installed. Run `kimi server install` first.',
      runFailed: 'schtasks /Run failed: {{error}}',
      started: 'Kimi server started ({{name}}).',
      endFailed: 'schtasks /End failed: {{error}}',
      stopped: 'Kimi server stopped ({{name}}).',
      endFailedRestart: 'schtasks /End failed during restart: {{error}}',
      runFailedRestart: 'schtasks /Run failed during restart: {{error}}',
      restarted: 'Kimi server restarted ({{name}}).',
      statusReplaced: 'replaced',
      statusInstalled: 'installed',
    },
    systemd: {
      alreadyExists:
        'systemd unit already installed at {{path}}. Rerun with --force to replace it.',
      installed: 'Kimi server systemd unit {{status}} at {{path}} (port {{port}}).',
      nothingToRemove: 'systemd unit was not installed; nothing to remove.',
      removed: 'systemd unit removed ({{path}}).',
      notInstalled: 'systemd unit is not installed. Run `kimi server install` first.',
      startFailed: 'systemctl --user start failed: {{error}}',
      started: 'Kimi server started ({{name}}).',
      stopFailed: 'systemctl --user stop failed: {{error}}',
      stopped: 'Kimi server stopped ({{name}}).',
      restartFailed: 'systemctl --user restart failed: {{error}}',
      restarted: 'Kimi server restarted ({{name}}).',
    },
    launchd: {
      alreadyExists: 'LaunchAgent already installed at {{path}}. Rerun with --force to replace it.',
      installed: 'Kimi server LaunchAgent {{status}} at {{path}} (port {{port}}).',
      nothingToRemove: 'LaunchAgent was not installed; nothing to remove.',
      removed: 'LaunchAgent removed ({{path}}).',
      notInstalled: 'LaunchAgent is not installed. Run `kimi server install` first.',
      kickstartBootstrapFailed:
        'launchctl kickstart + bootstrap both failed: {{error1}} / {{error2}}',
      kickstartFailedAfterBootstrap: 'launchctl kickstart failed after bootstrap: {{error}}',
      started: 'Kimi server started ({{name}}).',
      killBootoutFailed: 'launchctl kill + bootout both failed: {{error1}} / {{error2}}',
      stopped: 'Kimi server stopped ({{name}}).',
      kickstartRestartFailed: 'launchctl kickstart -k failed: {{error}}',
      restarted: 'Kimi server restarted ({{name}}).',
    },
    systemdUnit: {
      cannotContainCRLF: '{{label}} cannot contain CR or LF characters.',
    },
  },

  serverErrors: {
    indexHtmlNotAFile: 'index.html is not a file',
    paginationMutuallyExclusive: 'before_id and after_id are mutually exclusive',
    invalidCursorId: 'unknown pagination cursor "{{id}}"; restart from the first page',
  },

  // ============================================================================
  // agent-core-v2 tool output strings
  // ============================================================================
  toolsV2: {
    reading: 'Reading {{path}}',
    writing: 'Writing {{path}}',
    editing: 'Editing {{path}}',
    searching: 'Searching {{pattern}}',
    searchingFor: "Searching for '{{pattern}}' in {{path}}",
    globAborted: 'Glob aborted',
    grepAborted: 'Grep aborted',
    noMatches: 'No matches found',
    noNonSensitiveMatches: 'No non-sensitive matches found',
    grepTimedOut: 'Grep timed out after {{seconds}}s. Try a more specific path or pattern.',
    grepTimedOutPartial: 'Grep timed out after {{seconds}}s; partial results returned',
    grepFailed: 'Failed to grep: {{reason}}',
    grepNoResults: 'No matches found. Try a different pattern or path.',
    globTimedOut: 'Glob timed out after {{seconds}}s; partial results returned.',
    globNoSensitiveMatches:
      'No non-sensitive matches found ({{count}} sensitive file(s) filtered).',
    globTruncated: 'Only the first {{count}} matches are returned.',
    sensitiveFilesFiltered: 'Filtered {{count}} sensitive file(s).',
    foundMatches: 'Found {{count}} matches',
    bufferTruncated:
      '[stdout truncated at {{bytes}} bytes; results may be incomplete — use a more specific pattern]',
    grepBufferTruncated: '[stdout truncated at {{bytes}} bytes; incomplete trailing line omitted]',
    paginationTruncated:
      'Results truncated to {{headLimit}} lines (total: {{total}}). Use offset={{nextOffset}} to see more.',
    writeAppended: 'Appended {{bytes}} bytes to {{path}}',
    writeWrote: 'Wrote {{bytes}} bytes to {{path}}',
    writeFailedParentNotFound: 'Failed to write {{path}}: parent directory does not exist.',
    parentNotDirectory: 'Parent path is not a directory: {{parent}}.',
    writeTargetIsDirectory: 'Cannot write to {{path}}: it is a directory.',
    editNoChanges: 'No changes to make: old_string and new_string are exactly the same.',
    editReplaced: 'Replaced {{count}} {{occurrences}} in {{path}}',
    occurrence: 'occurrence',
    occurrences: 'occurrences',
    webSearch: {
      searching: 'Searching: {{preview}}',
      noResults: 'No search results found.',
      cancelled: 'Search cancelled: {{message}}',
      timedOut: 'Search timed out: {{message}}',
      authFailed: 'Search failed (authentication): {{message}}',
      networkFailed: 'Search failed (network): {{message}}',
      failed: 'Search failed: {{message}}',
      citeReminder:
        'When you rely on a result in your answer, cite it inline as a markdown link, e.g. [title](url).',
    },
    fetchUrl: {
      fetching: 'Fetching: {{preview}}',
      emptyBody: 'The response body is empty.',
      failedHttp: 'Failed to fetch URL. Status: {{status}}. {{message}}',
      networkError: 'Failed to fetch URL due to network error: {{url}}. {{message}}',
      passthroughNote: 'The returned content is the full response body, returned verbatim.',
      extractedNote: 'The returned content is the main text extracted from the page.',
      citeReminder:
        'If you use it in your answer, cite this page as a markdown link, e.g. [title](url).',
      invalidUrl: 'Invalid URL: "{{url}}"',
      unsupportedScheme: 'Unsupported URL scheme "{{scheme}}" — only http(s) allowed.',
      privateAddress: 'Refusing to fetch private address: "{{host}}"',
      privateHost: 'Refusing to fetch private host: "{{host}}"',
      privateResolved:
        'Refusing to fetch host "{{host}}": resolves to private address "{{address}}".',
      tooManyRedirects: 'Too many redirects while fetching "{{url}}" (limit {{limit}}).',
      bodyTooLarge: 'Response body too large: {{bytes}} bytes exceeds maxBytes ({{maxBytes}}).',
      contentExtractionFailed:
        'Failed to extract meaningful content from the page. The page may require JavaScript to render.',
    },
    memory: {
      memoryAction: 'Memory: {{action}}',
      unknownAction: 'Unknown memory action: {{action}}',
      searchQueryRequired: 'Search requires a `query` parameter.',
      noEntriesFound: 'No memory entries found for query: "{{query}}"',
      foundEntries: 'Found {{count}} memory entr{{plural}}:\n',
      readPathRequired: 'Read requires a `path` parameter.',
      writePathRequired: 'Write requires a `path` parameter (filename).',
      writeContentRequired: 'Write requires `content` parameter.',
      deletePathRequired: 'Delete requires a `path` parameter.',
      invalidFilename:
        'Invalid memory filename: "{{path}}". Use a plain filename without path separators or "..".',
      written: 'Memory written to {{path}}\ntitle: {{title}}\ntype: {{type}}',
      notFound: 'Memory file not found: {{path}}',
      deleted: 'Deleted: {{path}}',
      deletedNotCommitted: 'Deleted: {{path}} (not committed to the memory repo)',
      noFilesFound: 'No memory files found.',
      listHeader: 'Memory files ({{count}}):\n',
      writtenCommitted:
        'Memory written to {{path}}\ntitle: {{title}}\ntype: {{type}}\ncommit: {{sha}}',
      writtenNotCommitted:
        'Memory written to {{path}} but NOT committed to the memory repo.\ntitle: {{title}}\ntype: {{type}}',
      logHeader: 'Memory commits ({{count}}):\n',
      logLine: '  {{sha}} {{date}} {{message}}',
      reverted: 'Reverted {{sha}}',
      revertFailed: 'Revert failed for {{sha}}',
      writeNeedsReference:
        'Memory content must reference an existing git commit sha.\npath: {{path}}',
    },
    memoryGraph: {
      action: 'Memory graph: {{action}}',
      unknownAction: 'Unknown memory graph action: {{action}}',
      writeRequired: 'Write requires `text`.',
      scopeAllNotWritable:
        'Writes cannot target `scope: "all"`; use `project` or `global`. `all` is a read selector.',
      queryRequired: 'Recall requires a `query` parameter.',
      idRequired: 'This action requires an `id` parameter.',
      wrote: 'Recorded {{count}} memories.',
      alreadyRecorded: 'That note is already recorded; nothing changed.',
      blockedByCode: 'Blocked by the memory code.',
      noResults: 'No related memories.',
      pinned: 'Pinned.',
      forgot: 'Forgot.',
      noMemories: 'No memories yet.',
      listAtomsHeader: 'Atoms ({{count}}):',
      listConceptsHeader: 'Concepts ({{count}}):',
      listProceduresHeader: 'Procedures ({{count}}):',
      exported: 'Exported {{atoms}} atoms, {{concepts}} concepts, {{notes}} notes to {{path}}.',
      replayed: 'Replayed {{count}} memories.',
      ruleRequired: 'Propose requires a JSON `rule` object.',
      invalidRule: 'The proposed rule is not valid JSON.',
      proposed: 'Proposal recorded. Ask the user to approve it.',
      indexRequired: 'Approve requires an `index`.',
      approved: 'Rule approved and added to the memory code.',
      approveFailed: 'Could not approve that proposal.',
      labelRequired: 'Label requires both `id` and `label`.',
      labeled: 'Label updated.',
      reconsolidateTextRequired: 'Reconsolidate requires `text`.',
      reconsolidated: 'Recorded {{count}} atoms; superseded: {{superseded}}.',
      noAuditEntries: 'No audit entries yet.',
      statsLine:
        'atoms {{atoms}}  concepts {{concepts}}  procedures {{procedures}}  edges {{edges}}  notes {{notes}}  pinned {{pinned}}  suppressed {{suppressed}}',
      noTrace: 'No recall trace.',
      rebuilt: 'Memory rebuilt from notes.',
    },
    bash: {
      startingBackground: 'Starting background: {{preview}}',
      running: 'Running: {{preview}}',
    },
    sandbox: {
      writeBlockedReadOnly:
        'Sandbox mode "{{mode}}" blocks writes to the filesystem. Set `[sandbox] mode = "off"` (or "workspace-write") to allow writes.',
      writeBlockedOutsideWorkspace:
        'Sandbox mode "{{mode}}" blocks writes outside the workspace root "{{workspace}}". Target path "{{path}}" is outside it.',
      codeExecutionBlocked:
        'Sandbox mode "{{mode}}" blocks code execution (run_code). Set `[sandbox] mode = "off"` to allow it.',
      toolBlockedReadOnly:
        'Sandbox mode "{{mode}}" allows read-only tools only; "{{tool}}" can mutate files or system state and is refused. Set `[sandbox] mode = "off"` to allow it.',
      toolBlockedUndeclared:
        'Sandbox mode "{{mode}}" refuses "{{tool}}" because the tool does not declare whether it has side effects (fail closed). Set `[sandbox] mode = "off"` to allow it.',
      shellBlockedReadOnly:
        'Sandbox mode "{{mode}}" refuses shell commands ("{{tool}}") because a shell command cannot be proven write-free. Set `[sandbox] mode = "off"` to run shell commands.',
      shellBlockedNoBackend:
        'Sandbox mode "{{mode}}" would need an OS sandbox backend to confine shell commands ("{{tool}}") and none is available on this host — refusing to run (fail closed). Set `[sandbox] mode = "off"` to run unsandboxed.',
      writeBlockedUnverifiable:
        'Sandbox mode "{{mode}}" allows file writes inside the workspace only; "{{tool}}" does not declare which files it writes, so it is refused (fail closed). Set `[sandbox] mode = "off"` to allow it.',
      externalSubagentBackendBlocked:
        'Sandbox mode "{{mode}}" blocks external subagent backends ("{{backend}}" would run as a separate process outside engine control). Set `[sandbox] mode = "off"` to allow it.',
    },
    spill: {
      retrievalHint:
        'Full output spilled to {{path}} — read it with the Read tool to see the complete result.',
    },
    sessionQuery: {
      mainAgentOnly: 'The session_query tool is available to the main agent only.',
      unknownOperation: 'Unknown session_query operation.',
    },
    swarm: {
      launching: 'Launching agent swarm: {{description}}',
      childDescription: '{{description}} #{{index}} ({{profileName}})',
      multipleDenied:
        'AgentSwarm must be called one swarm at a time. Multiple AgentSwarm calls are not forbidden, but issue them sequentially: call one AgentSwarm, wait for its result, then call the next; or merge the work into a single AgentSwarm when one swarm can cover it.',
      multipleDeniedMixed:
        'AgentSwarm must be called one swarm at a time. Multiple AgentSwarm calls are not forbidden, but issue them sequentially: call one AgentSwarm, wait for its result, then call the next; or merge the work into a single AgentSwarm when one swarm can cover it. AgentSwarm also must not be combined with other tools in the same response.',
      mixedDenied:
        'AgentSwarm must be the only tool call in a model response. Retry with a single AgentSwarm call by itself, then call any other tools after it returns.',
      agentDeniedInSwarmMode:
        'The Agent tool is not available in swarm mode. Use AgentSwarm to dispatch subagents in parallel instead. If you need a single subagent, use AgentSwarm with one item or one resume_agent_ids entry.',
    },
    plugin: {
      cannotInstallLocal: 'Cannot install plugin at {{path}}: {{message}}',
      cannotInstallRemote: 'Cannot install plugin from {{source}}: {{message}}',
      noMcpServer: 'Plugin "{{id}}" does not declare MCP server "{{server}}"',
      notFound: 'Plugin "{{id}}" is not installed',
      rootNotAbsolute: 'Plugin root must be an absolute path (got "{{path}}")',
      rootNotExist: 'Plugin root does not exist: {{path}}',
      rootNotDirectory: 'Plugin root is not a directory: {{path}}',
      noGithubMeta: 'Plugin "{{id}}" has no GitHub metadata',
    },
    oldStringNotFound:
      'old_string not found in {{path}}, the file contents may be out of date. Please use the Read Tool to reload the content.',
    oldStringNotUnique:
      'old_string is not unique in {{path}} (found {{count}} occurrences). To replace every occurrence, set replace_all=true. To replace only one occurrence, include more surrounding context in old_string.',
    planMode: {
      alreadyActive: 'Plan mode is already active. Use ExitPlanMode when the plan is ready.',
      enterFailed: 'Failed to enter plan mode.',
      enterFailedDetail: 'Failed to enter plan mode: {{message}}',
      exitOnlyInPlanMode:
        'ExitPlanMode can only be called while plan mode is active. Use EnterPlanMode (or /plan) first.',
      exitFailed: 'Failed to exit plan mode.',
      exitFailedDetail: 'Failed to exit plan mode: {{message}}',
      readFailed: 'Failed to read plan file.',
      readFailedDetail: 'Failed to read plan file: {{message}}',
      noPlanFile:
        'No plan file found. Write the plan to the current plan file first, then call ExitPlanMode.',
      noPlanFileDetail:
        'No plan file found. Write your plan to {{path}} first, then call ExitPlanMode.',
      selectedApproach:
        'Selected approach: {{label}}\nExecute ONLY the selected approach. Do not pick-and-choose individual tasks from other approaches.',
      planSaved: 'Plan saved to: {{path}}\n\n',
      planApproved:
        'Plan mode deactivated. All tools are now available.\n{{savedTo}}## Approved Plan:\n{{plan}}',
      planAutoApproved:
        "Plan mode deactivated. All tools are now available.\nNote: this plan was auto-approved without user review — the user has NOT explicitly approved it. Follow the user's original instructions on whether to proceed with execution; if they asked you to stop, wait, or only summarize after planning, do not start executing.\n{{savedTo}}## Plan (auto-approved, not user-reviewed):\n",
      exitedPlanMode: 'Exited plan mode. {{prefix}}{{plan}}',
      approvalDismissed: 'Plan approval dismissed. Plan mode remains active.',
      rejected: 'Plan rejected by user. Plan mode deactivated.',
      rejectedWithFeedback: 'User rejected the plan. Feedback:\n\n{{feedback}}',
      revisionsRequested: 'User requested revisions. Plan mode remains active.',
      rejectedStaysActive: 'Plan rejected by user. Plan mode remains active.',
    },
    goal: {
      invalidStatus: 'Invalid goal status. Use `active`, `complete`, or `blocked`.',
      notCompleted: 'Goal not completed: no active goal.',
      notBlocked: 'Goal not blocked: no active goal.',
      notResumed: 'Goal not resumed: no current goal.',
      resumed: 'Goal resumed.',
      budgetNotSet: 'Goal budget not set: no current goal.',
      budgetStale: 'Goal budget not set: the current goal changed.',
      notCreatedStale: 'Goal not created: the current goal changed.',
      goalChanged: 'Goal not updated: the current goal changed.',
      creating: 'Creating a goal',
    },
    selectTools: {
      notAvailable: 'select_tools is not available for the current model.',
      loaded: 'Loaded: {{tools}}',
      alreadyAvailable: 'Already available: {{tools}}',
      unknown: 'Unknown tool: {{name}}. Pick from the latest announced tools list.',
    },
    glob: {
      rootNotDirectory: '{{root}} is not a directory',
      rootNotExist: '{{root}} does not exist',
    },
    task: {
      notFound: 'Task not found: {{taskId}}',
      outputTruncatedHint:
        'Only the last {{bytes}} bytes are shown above. Use the Read tool with the output_path to see the full content.',
      outputCompleteHint:
        'The preview above is the complete output. Use the Read tool with the output_path to see the full content.',
      stillRunningHint:
        'The task is still running after waiting. Do not block on it again — the result arrives automatically.',
      truncatedFull: '[Truncated. Full output: {{path}}]',
      truncatedNoLog: '[Truncated. No persisted full log is available for this task.]',
      noOutput: '[no output available]',
      snapshotRetrieved: 'Task snapshot retrieved.',
      stoppedByUser: 'Stopped by TaskStop',
      alreadyTerminal: 'Task already in terminal state',
      stopFailed: 'Failed to stop task: {{taskId}}',
    },
    agent: {
      promptEmpty: 'prompt must not be empty or whitespace-only',
      cannotSetSubagentTypeOnResume:
        'Cannot set subagent_type when resuming an existing agent. Resume by agent id only.',
      stoppedBeforeFinish: 'The subagent was stopped before it finished.',
      statusRunning: 'status: running',
      autoNotification: 'automatic_notification: true',
      completionNotice:
        'next_step: The completion arrives automatically in a later turn — do NOT wait, poll, or call TaskOutput on it; continue with your current work.',
      resumeHint:
        'resume_hint: To continue or recover this subagent, call Agent(resume="{{agentId}}", prompt="Pick up where you left off; redo the last tool call if its result was never observed.").',
      statusCompleted: 'status: completed',
      statusFailed: 'status: failed',
      unknownError: 'unknown error',
    },
    read: {
      notExist: '"{{path}}" does not exist.',
      notFile: '"{{path}}" is not a file.',
      pathEmpty: 'File path cannot be empty.',
    },
    readMedia: {
      pathEmpty: 'File path cannot be empty.',
      isTextFile: '"{{path}}" is a text file. Use Read to read text files.',
      notSupported:
        '"{{path}}" is not a supported image or video file. Use Read for text files, or Bash or an MCP tool for other binary formats.',
      noImageSupport:
        'The current model does not support image input. Tell the user to use a model with image input capability.',
      noVideoSupport:
        'The current model does not support video input. Tell the user to use a model with video input capability.',
      fileEmpty: '"{{path}}" is empty.',
      fileTooLarge:
        '"{{path}}" is {{size}} bytes, which exceeds the maximum {{max}}MB for media files.',
      regionOnlyForImages: 'region and full_resolution apply only to image files.',
      cannotReadRegion: 'Cannot read region from "{{path}}": {{error}}',
    },
    abort: {
      aborted: 'Aborted',
      abortedByUser: 'Aborted by the user',
      operationAborted: 'This operation was aborted',
      beforeSearch: 'Aborted before search started',
    },
    editReplacedOne: 'Replaced 1 occurrence in {{path}}',
    pathNotFile: '{{path}} is not a file.',
    cron: {
      matchesNone: 'cron {{name}} field matches no values',
    },
    execution: {
      resolveFailed: 'Tool "{{toolName}}" failed to resolve execution: {{error}}',
      blocked: 'Tool call "{{toolName}}" was blocked',
      skipped: 'Tool skipped because a previous tool call stopped the turn.',
      failed: 'Tool "{{toolName}}" failed: {{error}}',
      abortedHook: 'Tool "{{toolName}}" aborted during onDidExecuteTool hook.',
      hookFailed: 'onDidExecuteTool hook failed for "{{toolName}}": {{error}}',
      notFound: 'Tool "{{toolName}}" not found',
      invalidArgs: 'Invalid args for tool "{{toolName}}": {{error}}',
      noResult: 'Tool "{{toolName}}" returned no result.',
      wrongType: 'Tool "{{toolName}}" returned a {{type}} instead of a tool result.',
      malformedOutput:
        'Tool "{{toolName}}" returned a result with a missing or malformed "output" field.',
      userInterrupted:
        'The user manually interrupted "{{toolName}}" (and anything else running at the same time). This was a deliberate user action, not a system error, timeout, or capacity limit. Do not retry automatically or guess at the cause — wait for the user\'s next instruction.',
      aborted: 'Tool "{{toolName}}" was aborted',
      emptyOutput: 'Tool output is empty.',
      nonTextOutput: 'Tool returned non-text content.',
    },
  },
} as const;

export default en;

