export interface KimiPluginDisposable {
  dispose(): void;
}

export interface KimiPluginAsyncDisposable {
  dispose(): void | Promise<void>;
}

export type KimiPluginHybridDisposable = (() => void) & KimiPluginDisposable;

export type KimiPluginTitleSpec = string | Record<string, string>;

export type KimiPluginViewHandle = KimiPluginHybridDisposable & {
  setTitle(title: KimiPluginTitleSpec): Promise<void>;
};

export type KimiPluginStorageScope = 'global' | 'workspace';

export interface KimiPluginStorageOptions {
  readonly scope?: KimiPluginStorageScope;
}

export type KimiPluginTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export type KimiPluginPermissionScope =
  | 'session:read'
  | 'session:write'
  | 'session:interactions'
  | 'workspace:read'
  | 'workspace:files'
  | 'workspace:git'
  | 'workspace:sessions'
  | 'workspace:all'
  | 'tools:register'
  | 'hooks:register'
  | 'commands:register'
  | 'mentions:register'
  | 'providers:register'
  | 'plugins:manage';

export type KimiPluginSandboxPermission =
  | 'clipboardRead'
  | 'clipboardWrite'
  | 'downloads'
  | 'media'
  | 'openExternal';

export type KimiPluginTrustLevel = 'sandbox' | 'local-process';

export type KimiPluginActivationEvent =
  | 'onStartup'
  | 'onSessionOpen'
  | 'onToolCall'
  | `onToolCall:${string}`;

export interface KimiPluginPageDeclaration {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  readonly url?: string;
}

export interface KimiPluginPanelDeclaration extends KimiPluginPageDeclaration {
  readonly expandable?: boolean;
  readonly keepAlive?: boolean;
}

export interface KimiPluginSessionCardDeclaration {
  readonly id: string;
  readonly title: string;
  readonly url?: string;
  readonly order?: number;
  readonly collapsed?: boolean;
}

export interface KimiPluginMarketplaceDeclaration {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly page?: string;
}

export interface KimiPluginSettingOption {
  readonly label: string;
  readonly value: string;
}

export interface KimiPluginSettingDeclaration {
  readonly key: string;
  readonly title: string;
  readonly description?: string;
  readonly type: 'string' | 'number' | 'boolean' | 'select' | 'secret';
  readonly default?: string | number | boolean;
  readonly options?: readonly KimiPluginSettingOption[];
}

export interface KimiPluginPermissionsDeclaration {
  readonly network?: readonly string[];
  readonly sandbox?: readonly KimiPluginSandboxPermission[];
  readonly scopes?: readonly KimiPluginPermissionScope[];
}

export interface KimiPluginHookDeclaration {
  readonly event: string;
  readonly matcher?: string;
  readonly command: string;
  readonly timeout?: number;
}

export interface KimiPluginManifest {
  readonly $schema?: string;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly apiVersion?: 1;
  readonly description?: string;
  readonly icon?: string;
  readonly main?: string;
  readonly backend?: string | { readonly entry: string; readonly env?: Record<string, string> };
  readonly trustLevel?: KimiPluginTrustLevel;
  readonly activationEvents?: readonly KimiPluginActivationEvent[];
  readonly pages?: readonly KimiPluginPageDeclaration[];
  readonly panels?: readonly KimiPluginPanelDeclaration[];
  readonly sessionCards?: readonly KimiPluginSessionCardDeclaration[];
  readonly marketplaces?: readonly KimiPluginMarketplaceDeclaration[];
  readonly settings?: readonly KimiPluginSettingDeclaration[];
  readonly permissions?: KimiPluginPermissionsDeclaration;
  readonly skills?: string | readonly string[];
  readonly agents?: string | readonly string[];
  readonly commands?: string | readonly string[];
  readonly locales?: string;
  readonly systemPrompt?: string;
  readonly systemPromptPath?: string;
  readonly sessionStart?: { readonly skill: string };
  readonly mcpServers?: Record<string, Record<string, unknown>>;
  readonly hooks?: readonly KimiPluginHookDeclaration[];
}

export interface KimiPluginEnvironment {
  readonly pluginId: string;
  readonly version: string;
  readonly hostVersion: string;
  readonly sdkVersion: string;
  readonly theme: 'light' | 'dark';
  readonly locale: string;
  readonly hostKind: 'desktop' | 'web';
  readonly uriScheme: 'kimi-code' | 'kimi-code-canary';
}

export interface KimiPluginPickedFile {
  readonly name: string;
  readonly mimeType: string;
  readonly type: string;
  readonly size: number;
  readonly text: string;
  readonly bytes: Uint8Array;
}

export type KimiPluginSaveFileResult =
  | { readonly saved: true; readonly fileName: string }
  | { readonly saved: false };

export interface PluginOpenBrowserOptions {
  readonly tabKey?: string;
  readonly title?: string;
  readonly activate?: boolean;
  readonly muted?: boolean;
  readonly requestAudio?: boolean;
}

export type KimiPluginOpenBrowserOptions = PluginOpenBrowserOptions;

export type KimiPluginMountCleanup =
  | void
  | (() => void)
  | KimiPluginDisposable
  | Promise<void | (() => void) | KimiPluginDisposable>;

export interface KimiPluginPageRegistration {
  readonly id: string;
  readonly title?: KimiPluginTitleSpec;
  readonly icon?: string;
  readonly url?: string;
  readonly html?: string;
  mount?(el: HTMLElement): KimiPluginMountCleanup;
}

export interface KimiPluginMarketplacePageRegistration {
  readonly title?: KimiPluginTitleSpec;
  readonly url?: string;
  readonly html?: string;
  mount?(el: HTMLElement): KimiPluginMountCleanup;
}

export interface KimiPluginPanelRegistration<TParams = unknown> {
  readonly id: string;
  readonly title?: KimiPluginTitleSpec;
  readonly icon?: string;
  readonly expandable?: boolean;
  readonly keepAlive?: boolean;
  readonly url?: string;
  readonly html?: string;
  mount?(el: HTMLElement, params?: TParams): KimiPluginMountCleanup;
  onParams?(params: TParams): void | Promise<void>;
}

export interface KimiPluginSessionCardData {
  readonly badge?: string;
  readonly tone?: KimiPluginTone;
  readonly defaultExpanded?: boolean;
  readonly collapsed?: boolean;
  readonly summary?: string;
  readonly progress?: { readonly ratio: number; readonly tone?: KimiPluginTone };
  readonly rows?: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly tone?: KimiPluginTone;
  }>;
  readonly toggles?: ReadonlyArray<{
    readonly id?: string;
    readonly label: string;
    readonly checked: boolean;
    onChange?(checked: boolean): void | Promise<void>;
  }>;
  readonly actions?: ReadonlyArray<{
    readonly id?: string;
    readonly label: string;
    onClick?(): void | Promise<void>;
  }>;
}

export interface KimiPluginSessionCardHandle extends KimiPluginDisposable {
  setSummary(text: string, tone?: KimiPluginTone): void;
  setTitle(title: KimiPluginTitleSpec): Promise<void>;
  update(data: KimiPluginSessionCardData | null): void;
}

export interface KimiPluginSessionCardRegistration {
  readonly id: string;
  readonly title?: KimiPluginTitleSpec;
  readonly order?: number;
  readonly collapsed?: boolean;
  readonly url?: string;
  readonly html?: string;
  mount?(el: HTMLElement, card: KimiPluginSessionCardHandle): KimiPluginMountCleanup;
}

export interface KimiPluginWorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly path?: string;
  readonly cwd?: string;
  readonly branch?: string | null;
  readonly prNumber?: number | null;
}

export interface KimiPluginSessionSummary {
  readonly id: string;
  readonly title?: string;
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly updatedAt?: string | number;
  readonly archived?: boolean;
  readonly clientKind?: string;
}

export interface KimiPluginSessionDetail extends KimiPluginSessionSummary {
  readonly modes?: Record<string, unknown>;
  readonly worktree?: Record<string, unknown> | null;
  readonly todos?: ReadonlyArray<Record<string, unknown>>;
  readonly pendingInteractions?: ReadonlyArray<Record<string, unknown>>;
}

export interface KimiPluginSessionTurn {
  readonly id?: string;
  readonly ordinal?: number;
  readonly kind?: string;
  readonly status?: string;
  readonly outcome?: string;
  readonly prompt_ids?: readonly string[];
  readonly items?: ReadonlyArray<{
    readonly type: string;
    readonly text?: string;
    readonly prompt_ids?: readonly string[];
    readonly [key: string]: unknown;
  }>;
}

export interface KimiPluginSessionEvent {
  readonly type:
    | 'turn.start'
    | 'turn.end'
    | 'message.delta'
    | 'thinking.delta'
    | 'tool.call'
    | 'interaction.pending'
    | 'todos.updated'
    | 'modes.updated'
    | 'goal.updated'
    | 'session.activated'
    | (string & {});
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly delta?: string;
  readonly fullText?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly status?: string;
  readonly data?: Record<string, unknown>;
}

export type KimiPluginRunPromptStreamChunk =
  | { readonly type: 'message.delta' | 'thinking.delta'; readonly delta: string; readonly fullText: string }
  | {
      readonly type: 'tool.call';
      readonly toolCallId?: string;
      readonly toolName?: string;
      readonly status?: string;
    }
  | { readonly type: 'interaction.pending'; readonly interaction: unknown };

export interface KimiPluginRunPromptOptions {
  readonly prompt?: string;
  readonly text?: string;
  readonly sessionId?: string;
  readonly hidden?: boolean;
  readonly tools?: 'none' | 'default';
  readonly title?: string;
  readonly workspaceId?: string;
  readonly model?: string;
  readonly agentProfileId?: string;
  readonly permissionMode?: 'manual' | 'auto';
  readonly worktree?: { readonly sourceBranch?: string };
  readonly navigateToChat?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly cancelOnAbort?: boolean;
  onStream?(chunk: KimiPluginRunPromptStreamChunk): void;
}

export interface KimiPluginRunPromptResult {
  readonly sessionId: string;
  readonly text: string;
  readonly thinking: string;
  readonly outcome: string;
  readonly turn: KimiPluginSessionTurn;
  readonly promptId?: string;
}

export interface KimiPluginCreateSessionInput {
  readonly hidden?: boolean;
  readonly tools?: 'none' | 'default';
  readonly title?: string;
  readonly workspaceId?: string;
  readonly model?: string;
  readonly agentProfileId?: string;
  readonly permissionMode?: 'manual' | 'auto';
  readonly worktree?: { readonly sourceBranch?: string };
  readonly timeoutMs?: number;
}

export interface KimiPluginPendingApproval {
  readonly interactionId: string;
  readonly approvalId?: string;
  readonly toolName?: string;
  readonly description?: string;
  readonly [key: string]: unknown;
}

export interface KimiPluginPendingQuestion {
  readonly interactionId: string;
  readonly questionId?: string;
  readonly questions?: ReadonlyArray<{
    readonly id: string;
    readonly question?: string;
    readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  }>;
  readonly [key: string]: unknown;
}

export interface KimiPluginToolRegistration<TArgs = Record<string, unknown>> {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Record<string, unknown>;
  readonly disclosure?: 'inline' | 'deferred';
  readonly overwrite?: boolean;
  readonly titleTemplate?: string;
  readonly title?: string | ((args: TArgs) => string | Promise<string>);
  present?(args: TArgs): { readonly label?: string; readonly summary?: string } | Promise<{ readonly label?: string; readonly summary?: string }>;
  execute(args: TArgs, context: Record<string, unknown>): unknown;
}

export interface KimiPluginMentionItem {
  readonly id: string;
  readonly label: string;
  readonly meta?: string;
  readonly description?: string;
}

export interface KimiPluginMentionRegistration {
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  search(query: string): KimiPluginMentionItem[] | Promise<KimiPluginMentionItem[]>;
  resolve?(id: string, item?: KimiPluginMentionItem): string | { readonly content: string } | Promise<string | { readonly content: string }>;
}

export type KimiPluginAttachmentData =
  | Blob
  | Uint8Array
  | ArrayBuffer
  | ArrayBufferView
  | string
  | {
      readonly name?: string;
      readonly mimeType?: string;
      readonly type?: string;
      readonly data: Blob | Uint8Array | ArrayBuffer | ArrayBufferView | string;
    };

export interface KimiPluginInsertReferenceInput {
  readonly label?: string;
  readonly content?: string;
  readonly comment?: string;
  readonly mentionId?: string;
  readonly itemId?: string;
  readonly focus?: boolean;
  readonly image?: KimiPluginAttachmentData;
  readonly attachments?: readonly KimiPluginAttachmentData[];
}

export type KimiPluginProviderEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type KimiPluginProviderCapability = 'thinking' | 'always_thinking' | 'image_in' | 'video_in';
export type PluginAgentPromptBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string };

export interface PluginAgentModelSpec {
  readonly id: string;
  readonly name?: string;
  readonly wireModel?: string;
  readonly maxContextSize?: number;
  readonly capabilities?: readonly KimiPluginProviderCapability[];
  readonly supportEfforts?: readonly KimiPluginProviderEffort[];
  readonly defaultEffort?: KimiPluginProviderEffort;
  readonly effortWireModels?: Partial<Record<KimiPluginProviderEffort, string>>;
}

export type PluginAgentSessionEvent =
  | { readonly type: 'reasoning' | 'thought_delta'; readonly text: string }
  | { readonly type: 'text' | 'text_delta'; readonly text: string }
  | {
      readonly type: 'tool';
      readonly id: string;
      readonly name?: string;
      readonly title?: string;
      readonly kind?: string;
      readonly input?: unknown;
      readonly locations?: ReadonlyArray<{ readonly path: string; readonly line?: number }>;
      readonly diff?: { readonly path: string; readonly oldText?: string; readonly newText: string };
      readonly outputText?: string;
      readonly status?: 'pending' | 'in_progress' | 'completed' | 'failed';
      readonly isError?: boolean;
    }
  | {
      readonly type: 'retry';
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly nextAttempt?: number;
      readonly delayMs: number;
      readonly error: { readonly name?: string; readonly message: string; readonly statusCode?: number };
    }
  | { readonly type: 'todos'; readonly items: ReadonlyArray<{ readonly title: string; readonly status: 'pending' | 'in_progress' | 'done' }> }
  | { readonly type: 'notification'; readonly title: string; readonly body: string; readonly severity?: 'info' | 'warning' | 'error' }
  | { readonly type: 'context_usage'; readonly usedTokens: number; readonly maxTokens: number }
  | { readonly type: 'compaction'; readonly status: 'in_progress' | 'completed' | 'failed' | 'cancelled' }
  | { readonly type: 'usage'; readonly inputTokens?: number; readonly outputTokens?: number; readonly cachedReadTokens?: number; readonly cachedWriteTokens?: number };

export interface PluginAgentSessionBridge {
  readonly sessionId: string;
  readonly agentId: string;
  readonly persistence?: string;
  emit(event: PluginAgentSessionEvent): void;
  requestApproval(req: {
    readonly toolCallId?: string;
    readonly toolName?: string;
    readonly action?: string;
    readonly description: string;
    readonly command?: string;
    readonly path?: string;
    readonly cwd?: string;
  }): Promise<{ readonly approved: boolean; readonly scope?: 'once' | 'session'; readonly reason?: string }>;
  requestQuestion(req: {
    readonly questions: ReadonlyArray<{
      readonly question: string;
      readonly header?: string;
      readonly multiSelect?: boolean;
      readonly options: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
    }>;
  }): Promise<{ readonly answers: Record<string, string>; readonly dismissed?: boolean }>;
}

export interface PluginAgentSessionController {
  send(turn: {
    readonly turnId: number;
    readonly modelId: string;
    readonly wireModel: string;
    readonly effort: string;
    readonly cwd: string;
    readonly workspaceRoot: string;
    readonly permissionMode: string;
    readonly resetSession: boolean;
    readonly priorContext: string;
    readonly persistence?: string;
    readonly prompt: readonly PluginAgentPromptBlock[];
    readonly signal: AbortSignal;
  }): Promise<{ readonly persistence?: string; readonly text?: string; readonly stopReason?: string; readonly sessionMissing?: boolean }>;
  steer?(input: { readonly prompt: readonly PluginAgentPromptBlock[] }): Promise<{ readonly handled?: boolean } | void>;
  compact?(instruction?: string): Promise<{ readonly persistence?: string; readonly unsupported?: boolean } | void>;
  cancel?(): Promise<void> | void;
  close?(): Promise<void> | void;
}

export interface RegisterPluginAgentSpec {
  readonly id: string;
  readonly name: string;
  readonly models: readonly PluginAgentModelSpec[];
  openSession(session: PluginAgentSessionBridge): PluginAgentSessionController | Promise<PluginAgentSessionController>;
}

export interface AcpLaunchContext {
  readonly sessionId: string;
  readonly agentId: string;
  readonly cwd: string;
  readonly workspaceRoot: string;
  readonly modelId: string;
  readonly wireModel: string;
  readonly effort: string;
  readonly permissionMode: string;
  readonly persistence?: string;
}

export interface AcpLaunchSpec {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
}

export interface RegisterPluginAcpAgentSpec {
  readonly id: string;
  readonly name: string;
  readonly models: readonly PluginAgentModelSpec[];
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
  readonly resolveLaunch?: (ctx: AcpLaunchContext) => AcpLaunchSpec | Promise<AcpLaunchSpec>;
  readonly resolveAuthFallbackLaunch?: (ctx: AcpLaunchContext) => AcpLaunchSpec | undefined | Promise<AcpLaunchSpec | undefined>;
  readonly onOutputLine?: (info: { readonly stream: 'stderr' | 'stdout'; readonly line: string; readonly emit: (ev: PluginAgentSessionEvent) => void }) => void;
  readonly onTurnEnd?: (info: { readonly stopReason?: string; readonly lastText: string }) => { readonly failed: true; readonly message: string } | void;
}

export interface PluginNodeHost {
  getSettings(): Promise<Record<string, unknown>>;
  onSettingsChange(listener: (nextSettings: Record<string, unknown>) => void): { dispose(): void };
  setDiagnostics(items: ReadonlyArray<{ readonly severity: 'info' | 'warn' | 'error'; readonly message: string }>): Promise<void>;
  readonly agents: {
    register(spec: RegisterPluginAgentSpec): Promise<{ dispose(): void }>;
    registerAcp(spec: RegisterPluginAcpAgentSpec): Promise<{ dispose(): void }>;
    unregister(id: string): Promise<void>;
  };
}

export interface KimiPluginInstalledRecord {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly source?: string;
  readonly sourceKind?: string;
  readonly locallyModified?: boolean;
}

export interface KimiPluginContext {
  readonly pluginId: string;
  readonly version: string;
  readonly hostVersion: string;
  readonly sdkVersion: string;
  readonly subscriptions: Array<KimiPluginDisposable | KimiPluginAsyncDisposable | (() => void)>;
  readonly env: KimiPluginEnvironment & {
    get(): KimiPluginEnvironment;
    onChange(listener: (env: KimiPluginEnvironment) => void): KimiPluginHybridDisposable;
  };
  readonly i18n: {
    readonly locale: string;
    t(
      key: string,
      paramsOrFallback?: Record<string, string | number | boolean> | string,
      fallback?: string,
    ): string;
    onChange(listener: (locale: string) => void): KimiPluginHybridDisposable;
  };
  readonly storage: {
    get<T = unknown>(key: string, options?: KimiPluginStorageOptions): Promise<T | null>;
    set(key: string, value: unknown, options?: KimiPluginStorageOptions): Promise<void>;
    delete(key: string, options?: KimiPluginStorageOptions): Promise<void>;
    remove(key: string, options?: KimiPluginStorageOptions): Promise<void>;
    clear(options?: KimiPluginStorageOptions): Promise<void>;
    keys(options?: KimiPluginStorageOptions): Promise<string[]>;
    onChange(
      listener: (event: { readonly key?: string; readonly scope: KimiPluginStorageScope }) => void,
    ): KimiPluginHybridDisposable;
    onChange(
      scope: KimiPluginStorageScope | KimiPluginStorageOptions,
      listener: (event: { readonly key?: string; readonly scope: KimiPluginStorageScope }) => void,
    ): KimiPluginHybridDisposable;
  };
  readonly fs: {
    readText(filePath: string, options?: KimiPluginStorageOptions): Promise<string>;
    writeText(filePath: string, content: string, options?: KimiPluginStorageOptions): Promise<void>;
    readBytes(filePath: string, options?: KimiPluginStorageOptions): Promise<Uint8Array>;
    writeBytes(
      filePath: string,
      data: Uint8Array | ArrayBuffer | ArrayBufferView,
      options?: KimiPluginStorageOptions,
    ): Promise<void>;
    list(
      dirOrOptions?: string | KimiPluginStorageOptions,
      options?: KimiPluginStorageOptions,
    ): Promise<
      Array<{
        readonly name: string;
        readonly path: string;
        readonly isDirectory: boolean;
        readonly size?: number;
      }>
    >;
    delete(
      targetPath: string,
      options?: KimiPluginStorageOptions & { readonly recursive?: boolean },
    ): Promise<void>;
  };
  readonly settings: {
    get<T extends Record<string, unknown> = Record<string, unknown>>(): Promise<T>;
    set(key: string, value: unknown): Promise<void>;
    set(values: Record<string, unknown>): Promise<void>;
    onChange(listener: (values: Record<string, unknown>) => void): KimiPluginHybridDisposable;
  };
  onDeepLink(
    listener: (payload: {
      readonly path?: string;
      readonly query?: Record<string, string>;
      readonly url?: string;
    }) => void,
  ): KimiPluginHybridDisposable;
  openExternal(url: string): Promise<void>;
  readonly runtime: {
    onDeepLink(
      listener: (payload: {
        readonly path?: string;
        readonly query?: Record<string, string>;
        readonly url?: string;
      }) => void,
    ): KimiPluginHybridDisposable;
    openExternal(url: string): Promise<void>;
    reload(): Promise<unknown>;
  };
  readonly clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  readonly permissions: {
    contains(query: {
      readonly scopes?: readonly KimiPluginPermissionScope[];
      readonly sandbox?: readonly KimiPluginSandboxPermission[];
      readonly network?: readonly string[];
    }): Promise<boolean>;
  };
  readonly net: {
    fetch(
      input: string | URL | Request,
      init?: RequestInit & { readonly timeoutMs?: number; readonly bodyBase64?: string },
    ): Promise<Response>;
  };
  readonly backend: {
    call<TResult = unknown>(
      method: string,
      args?: unknown,
      options?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
    ): Promise<TResult>;
  };
  readonly mcp: {
    callTool<TResult = unknown>(
      serverName: string,
      toolName: string,
      args?: Record<string, unknown>,
    ): Promise<TResult>;
  };
  readonly ui: {
    pickFile(options?: { readonly accept?: string }): Promise<KimiPluginPickedFile | null>;
    saveFile(options: {
      readonly fileName: string;
      readonly data: string | Blob | ArrayBuffer | ArrayBufferView;
      readonly mimeType?: string;
    }): Promise<KimiPluginSaveFileResult>;
    openBrowser(url: string, options?: PluginOpenBrowserOptions): Promise<void>;
    registerPage(definition: KimiPluginPageRegistration): KimiPluginViewHandle;
    openPage(id: string): Promise<void>;
    closePage(id?: string): Promise<void>;
    registerMarketplacePage(
      marketplaceId: string,
      definition:
        | KimiPluginMarketplacePageRegistration
        | ((el: HTMLElement) => KimiPluginMountCleanup),
    ): KimiPluginViewHandle;
    registerMarketplacePage(
      definition: KimiPluginMarketplacePageRegistration & { readonly id: string },
    ): KimiPluginViewHandle;
    registerPanel<TParams = unknown>(
      definition: KimiPluginPanelRegistration<TParams>,
    ): KimiPluginViewHandle;
    openPanel(id: string, params?: unknown): Promise<void>;
    closePanel(id?: string): Promise<void>;
    registerSessionCard(
      definition: KimiPluginSessionCardRegistration,
    ): KimiPluginSessionCardHandle;
  };
  readonly session: {
    getCurrent(): Promise<KimiPluginSessionDetail | null>;
    get(sessionId: string): Promise<KimiPluginSessionDetail | null>;
    getMessages(options?: {
      readonly sessionId?: string;
      readonly limit?: number;
      readonly beforeOrdinal?: number;
    }): Promise<unknown>;
    listTurns(options?: {
      readonly sessionId?: string;
      readonly limit?: number;
      readonly beforeOrdinal?: number;
    }): Promise<KimiPluginSessionTurn[]>;
    onEvent(
      listener: (event: KimiPluginSessionEvent) => void,
      options?: { readonly sessionId?: string },
    ): KimiPluginHybridDisposable;
    onEvent(
      sessionId: string,
      listener: (event: KimiPluginSessionEvent) => void,
    ): KimiPluginHybridDisposable;
    sendPrompt(
      textOrOptions:
        | string
        | {
            readonly sessionId?: string;
            readonly text: string;
            readonly background?: boolean;
            readonly navigateToChat?: boolean;
          },
    ): Promise<{ readonly status?: string; readonly promptId?: string; readonly sessionId?: string }>;
    sendPrompt(
      sessionId: string,
      text: string,
    ): Promise<{ readonly status?: string; readonly promptId?: string; readonly sessionId?: string }>;
    runPrompt(input: string | KimiPluginRunPromptOptions): Promise<KimiPluginRunPromptResult>;
    ask(input: string | KimiPluginRunPromptOptions): Promise<KimiPluginRunPromptResult>;
    fillDraft(input: string | { readonly text: string; readonly mode?: 'replace' | 'append' }): Promise<void>;
    steer(textOrOptions: string | { readonly sessionId?: string; readonly text: string }): Promise<void>;
    steer(sessionId: string, text: string): Promise<void>;
    cancel(sessionIdOrOptions?: string | { readonly sessionId?: string }): Promise<void>;
    rename(sessionId: string, title: string): Promise<unknown>;
    rename(options: { readonly sessionId?: string; readonly title: string }): Promise<unknown>;
    generateTitle(
      sessionIdOrOptions?: string | { readonly sessionId?: string; readonly force?: boolean },
      options?: { readonly force?: boolean },
    ): Promise<{ readonly title: string }>;
    compact(
      sessionIdOrOptions?: string | { readonly sessionId?: string; readonly instruction?: string },
      instructionOrOptions?: string | { readonly instruction?: string },
    ): Promise<unknown>;
    undo(
      sessionIdOrOptions?: string | { readonly sessionId?: string; readonly turnId?: string },
      turnIdOrOptions?: string | { readonly turnId?: string },
    ): Promise<unknown>;
    fork(
      sessionIdOrOptions:
        | string
        | { readonly sessionId?: string; readonly title?: string; readonly turnIndex?: number },
      options?: { readonly title?: string; readonly turnIndex?: number },
    ): Promise<{ readonly id: string }>;
    listInteractions(
      sessionIdOrOptions?: string | { readonly sessionId?: string },
    ): Promise<{
      readonly sessionId: string;
      readonly approvals: KimiPluginPendingApproval[];
      readonly questions: KimiPluginPendingQuestion[];
    }>;
    respondApproval(input: {
      readonly sessionId?: string;
      readonly interactionId?: string;
      readonly approvalId?: string;
      readonly decision: 'approved' | 'rejected' | 'cancelled';
      readonly scope?: 'once' | 'session';
      readonly feedback?: string;
    }): Promise<unknown>;
    respondQuestion(input: {
      readonly sessionId?: string;
      readonly interactionId?: string;
      readonly questionId?: string;
      readonly answers?: Record<string, unknown>;
      readonly note?: string;
      readonly dismissed?: boolean;
    }): Promise<unknown>;
  };
  readonly workspace: {
    getCurrent(): Promise<KimiPluginWorkspaceSummary | null>;
    getGitStatus(options?: { readonly timeoutMs?: number }): Promise<{
      readonly branch: string | null;
      readonly headSha: string | null;
      readonly entries: Array<{
        readonly path: string;
        readonly status: string;
        readonly staged: boolean;
      }>;
    }>;
    listFiles(options?: {
      readonly path?: string;
      readonly recursive?: boolean;
      readonly limit?: number;
      readonly timeoutMs?: number;
    }): Promise<
      Array<{
        readonly name: string;
        readonly path: string;
        readonly isDirectory: boolean;
        readonly size?: number;
      }>
    >;
    readText(
      relativePath: string,
      options?: { readonly maxBytes?: number; readonly timeoutMs?: number },
    ): Promise<string>;
    listWorkspaces(): Promise<KimiPluginWorkspaceSummary[]>;
    listSessions(options?: {
      readonly workspaceId?: string;
      readonly includeArchived?: boolean;
      readonly limit?: number;
      readonly offset?: number;
    }): Promise<KimiPluginSessionSummary[]>;
    createSession(input?: KimiPluginCreateSessionInput): Promise<{ readonly id: string }>;
    openSession(sessionIdOrOptions: string | { readonly sessionId: string }): Promise<void>;
    activateSession(sessionIdOrOptions: string | { readonly sessionId: string }): Promise<void>;
    removeMergedWorktree(
      sessionIdOrOptions: string | { readonly sessionId: string; readonly timeoutMs?: number },
      options?: { readonly timeoutMs?: number },
    ): Promise<unknown>;
    removeWorktree(
      sessionIdOrOptions: string | { readonly sessionId: string; readonly timeoutMs?: number },
      options?: { readonly timeoutMs?: number },
    ): Promise<unknown>;
    forkSession(
      sessionIdOrOptions:
        | string
        | {
            readonly sessionId?: string;
            readonly title?: string;
            readonly turnIndex?: number;
            readonly timeoutMs?: number;
          },
      options?: {
        readonly title?: string;
        readonly turnIndex?: number;
        readonly timeoutMs?: number;
      },
    ): Promise<{ readonly id: string }>;
    archiveSession(sessionIdOrOptions: string | { readonly sessionId: string }): Promise<unknown>;
    restoreSession(sessionIdOrOptions: string | { readonly sessionId: string }): Promise<unknown>;
    deleteSession(
      sessionIdOrOptions:
        | string
        | {
            readonly sessionId: string;
            readonly removeWorktree?: boolean;
            readonly timeoutMs?: number;
          },
      options?: { readonly removeWorktree?: boolean; readonly timeoutMs?: number },
    ): Promise<unknown>;
  };
  readonly tools: {
    register<TArgs = Record<string, unknown>>(
      definition: KimiPluginToolRegistration<TArgs>,
    ): KimiPluginDisposable;
  };
  readonly hooks: {
    on(
      event: string,
      listener: (payload: Record<string, unknown>) => unknown,
    ): KimiPluginHybridDisposable;
    on(
      event: string,
      matcher: string | { readonly matcher: string },
      listener: (payload: Record<string, unknown>) => unknown,
    ): KimiPluginHybridDisposable;
  };
  readonly commands: {
    register(definition: {
      readonly name: string;
      readonly description: string;
      run(argsText: string): void | Promise<void>;
    }): KimiPluginDisposable;
  };
  readonly composer: {
    registerMention(definition: KimiPluginMentionRegistration): KimiPluginDisposable;
    registerMentionSource(definition: KimiPluginMentionRegistration): KimiPluginDisposable;
    insertReference(input: KimiPluginInsertReferenceInput): Promise<void>;
  };
  readonly plugins: {
    list(): Promise<KimiPluginInstalledRecord[]>;
    onChange(listener: () => void): KimiPluginHybridDisposable;
    install(options: { readonly source: string }): Promise<unknown>;
    reload(pluginId?: string): Promise<void>;
    openDetails(pluginId: string): Promise<void>;
    exportPackage(
      pluginIdOrOptions: string | { readonly pluginId: string; readonly save?: boolean },
      options?: { readonly save?: boolean },
    ): Promise<{
      readonly pluginId: string;
      readonly version: string;
      readonly fileName: string;
      readonly zipBase64: string;
      readonly sizeBytes: number;
      readonly saved?: boolean;
    }>;
  };
}

export interface KimiPluginBackendContext {
  readonly caller: 'ui' | 'provider' | (string & {});
  readonly pluginId: string;
  readonly pluginRoot: string;
  readonly sessionId?: string | null;
  readonly cwd?: string | null;
  readonly workspaceRoot?: string | null;
}

export type KimiPluginActivate = (ctx: KimiPluginContext) => void | Promise<void>;

type LocalKimiPluginContext = KimiPluginContext;
type LocalKimiPluginManifest = KimiPluginManifest;
type LocalKimiPluginPickedFile = KimiPluginPickedFile;
type LocalPluginOpenBrowserOptions = PluginOpenBrowserOptions;
type LocalKimiPluginBackendContext = KimiPluginBackendContext;
type LocalKimiPluginActivate = KimiPluginActivate;

declare global {
  interface KimiPluginContext extends LocalKimiPluginContext {}
  interface KimiPluginManifest extends LocalKimiPluginManifest {}
  interface KimiPluginPickedFile extends LocalKimiPluginPickedFile {}
  interface PluginOpenBrowserOptions extends LocalPluginOpenBrowserOptions {}
  interface KimiPluginBackendContext extends LocalKimiPluginBackendContext {}
  type KimiPluginActivateFn = LocalKimiPluginActivate;
}
