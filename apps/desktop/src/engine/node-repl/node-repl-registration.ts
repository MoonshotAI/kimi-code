import type { AgentCoreTool, ContextInjectionContext, IDisposable, IAgentScopeHandle, ISessionScopeHandle, Scope } from '@moonshot-ai/agent-core-v2';
import {
  IAgentLifecycleService,
  IAgentReminderService,
  IAgentToolRegistryService,
  IAgentToolSelectService,
  ISessionManager,
  ISessionWorkspaceContext,
  MAIN_AGENT_ID,
} from '@moonshot-ai/agent-core-v2';
import { failedContentToolReturn, syntheticToolFailure, textToolReturn } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolPrepared';
import { literalRulePattern, matchesGlobRuleSubject } from '@moonshot-ai/agent-core-v2/tool/rule-match';
import { NODE_REPL_CDP_DOMAINS } from '../../shared/node-repl-browser';
import { NODE_REPL_DEFAULT_TIMEOUT_S, NODE_REPL_MAX_TIMEOUT_S, NodeReplSessions, formatNodeReplResult } from './node-repl';

export const DESKTOP_NODE_REPL_TOOL_NAME = 'mcp__desktop_node__repl';
export const DESKTOP_NODE_REPL_REMINDER_VARIANT = 'desktop_node_repl';

export const DESKTOP_NODE_REPL_SELECT_REMINDER = 'Kimi Code Desktop provides a persistent Node.js REPL for running JavaScript: call select_tools with `mcp__desktop_node__repl` to load it when a quick script, calculation, data transformation or library experiment would help.';
export const DESKTOP_NODE_REPL_DIRECT_REMINDER = 'Kimi Code Desktop provides a persistent Node.js REPL for running JavaScript: call `mcp__desktop_node__repl` when a quick script, calculation, data transformation or library experiment would help.';

const TOOL_DESCRIPTION = `Run JavaScript in a persistent Node.js REPL that belongs to this conversation.

- Variables, functions and loaded modules persist between calls until the REPL is reset or restarted. Top-level await is supported, and let and const declarations can be declared again.
- Each call returns the value of the last expression, formatted like util.inspect, plus anything written to stdout or stderr. Thrown errors come back with their stack. Output written after a call returns, for example from timers, is reported with the next call.
- The working directory is the workspace, and the environment matches shell commands. Load modules with require(); it resolves packages from the workspace and also loads ES modules. Dynamic import() is not available.
- timeout is in seconds (default ${NODE_REPL_DEFAULT_TIMEOUT_S}, max ${NODE_REPL_MAX_TIMEOUT_S}). A call that runs past its timeout, such as an infinite loop, stops the REPL process; the next call starts a fresh REPL and earlier state is gone.
- Set reset=true to discard all state and start a fresh REPL before running code; code may be omitted.
- Use it for calculations, data processing, and quick experiments with libraries, APIs and JavaScript behavior. Use the shell tool for builds, tests and other commands.

Built-in browser over the Chrome DevTools Protocol (CDP):
- The global \`browser\` scripts tabs of the app's built-in browser under the same control rules as \`mcp__desktop_browser__run\` (tab IDs are shared). await browser.tabs() lists tabs, await browser.open(url) opens a background tab under your control, and browser.tab(id) wraps an existing tab; call await tab.activate() to take control of it.
- A tab has send(method, params), on(event, handler) (resolves to an unsubscribe function), off(event, handler), once(event, timeoutMs), navigate(url), waitForLoad(state = 'complete'), release() and close(). Enable a domain (for example Page.enable) before relying on its events, and subscribe before the action that fires them.
- Only the ${NODE_REPL_CDP_DOMAINS.join(', ')} domains work. Cookie, storage, credential, file, download, Target and Browser methods are rejected, and so is Page.navigate: use tab.navigate(url). On a BROWSER_USER_TAKEOVER error, stop browser calls for this turn.
- Example: const tab = await browser.open('https://example.com'); await tab.waitForLoad(); const { result } = await tab.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true }); await tab.close(); result.value`;

const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    code: { type: 'string', description: 'JavaScript to evaluate. The value of the last expression is returned.' },
    timeout: {
      type: 'integer',
      minimum: 1,
      maximum: NODE_REPL_MAX_TIMEOUT_S,
      description: `Seconds to wait before stopping the REPL (default ${NODE_REPL_DEFAULT_TIMEOUT_S}).`,
    },
    reset: { type: 'boolean', description: 'Discard all REPL state and start a fresh process before running code.' },
  },
  additionalProperties: false,
} as const;

interface NodeReplInput {
  readonly code: string;
  readonly timeoutS: number;
  readonly reset: boolean;
}

interface NodeReplReminderDisclosure {
  readonly select: boolean;
}

function parseInput(input: unknown): NodeReplInput | string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return 'Arguments must be an object.';
  const record = input as Record<string, unknown>;
  const code = record['code'] ?? '';
  const timeout = record['timeout'] ?? NODE_REPL_DEFAULT_TIMEOUT_S;
  const reset = record['reset'] ?? false;
  if (typeof code !== 'string') return '`code` must be a string.';
  if (typeof reset !== 'boolean') return '`reset` must be a boolean.';
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > NODE_REPL_MAX_TIMEOUT_S) {
    return `\`timeout\` must be a whole number of seconds from 1 to ${NODE_REPL_MAX_TIMEOUT_S}.`;
  }
  if (code.trim() === '' && !reset) return 'Provide `code` to run, or set `reset` to true.';
  return { code, timeoutS: timeout, reset };
}

function workDirOf(session: ISessionScopeHandle): string {
  try {
    return session.accessor.get(ISessionWorkspaceContext).workDir;
  } catch {
    return process.cwd();
  }
}

function loadsToolsOnDemand(handle: IAgentScopeHandle): boolean {
  try {
    return handle.accessor.get(IAgentToolSelectService).enabled();
  } catch {
    return true;
  }
}

function replReminder(handle: IAgentScopeHandle) {
  return (context: ContextInjectionContext<NodeReplReminderDisclosure>) => {
    const select = loadsToolsOnDemand(handle);
    if (context.lastInjection !== undefined && context.lastDisclosure?.select === select) return undefined;
    return {
      content: select ? DESKTOP_NODE_REPL_SELECT_REMINDER : DESKTOP_NODE_REPL_DIRECT_REMINDER,
      disclosure: { select },
    };
  };
}

export function createDesktopNodeReplTool(session: ISessionScopeHandle, repls: NodeReplSessions): AgentCoreTool {
  const workDir = (): string => workDirOf(session);
  return {
    name: DESKTOP_NODE_REPL_TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: TOOL_PARAMETERS,
    prepare({ args }) {
      const parsed = parseInput(args);
      if (typeof parsed === 'string') return syntheticToolFailure(parsed, { approvalRule: DESKTOP_NODE_REPL_TOOL_NAME });
      const { code } = parsed;
      const runsCode = code.trim() !== '';
      const preview = code.length > 50 ? `${code.slice(0, 50)}…` : code;
      return {
        type: 'execute',
        prepared: {
          description: runsCode ? `Running JavaScript: ${preview}` : 'Resetting the Node.js REPL',
          display: { kind: 'command', command: code, cwd: workDir() },
          approvalRule: literalRulePattern(DESKTOP_NODE_REPL_TOOL_NAME, code),
          matchesRule: (ruleArgs, decision) => matchesGlobRuleSubject(ruleArgs, code, decision),
        },
      };
    },
    async execute(ctx) {
      const parsed = parseInput(ctx.args);
      if (typeof parsed === 'string') return failedContentToolReturn(parsed);
      const { code, reset, timeoutS } = parsed;
      const runsCode = code.trim() !== '';
      const repl = repls.get(session.id, workDir);
      if (reset) await repl.reset();
      if (!runsCode) return textToolReturn('The REPL was reset. The next call starts a fresh Node.js process.');
      const formatted = formatNodeReplResult(await repl.run(code, { timeoutMs: timeoutS * 1000, signal: ctx.signal }));
      const output = reset ? `The REPL was reset before running this code.\n\n${formatted.output}` : formatted.output;
      return formatted.isError ? failedContentToolReturn(output) : textToolReturn(output);
    },
  };
}

export function registerDesktopNodeRepl(core: Scope, repls: NodeReplSessions = new NodeReplSessions()): IDisposable {
  const sessions = core.accessor.get(ISessionManager);
  if (sessions.onDidCreateSession === undefined) throw new Error('Session creation hooks are unavailable');
  const attached = new Map<string, () => void>();
  let disposed = false;

  const attachSession = (session: ISessionScopeHandle): void => {
    if (disposed || attached.has(session.id)) return;
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    let main: IDisposable | undefined;
    const attachMain = (handle: IAgentScopeHandle | undefined): void => {
      if (handle === undefined || main !== undefined) return;
      const registration = handle.accessor.get(IAgentToolRegistryService)
        .register(createDesktopNodeReplTool(session, repls), { source: 'mcp', disclosure: 'deferred' });
      const reminder = handle.accessor.get(IAgentReminderService).register(DESKTOP_NODE_REPL_REMINDER_VARIANT, replReminder(handle));
      main = { dispose: () => { reminder.dispose(); registration.dispose(); } };
    };
    const created = lifecycle.onDidCreateScope(({ context, handle }) => {
      if (context.agentId === MAIN_AGENT_ID) attachMain(handle);
    });
    const closed = lifecycle.onDidClose((context) => {
      if (context.agentId !== MAIN_AGENT_ID) return;
      main?.dispose();
      main = undefined;
    });
    attached.set(session.id, () => {
      created.dispose();
      closed.dispose();
      main?.dispose();
      main = undefined;
      repls.close(session.id);
    });
    attachMain(lifecycle.handleOf(MAIN_AGENT_ID));
  };
  const detachSession = (sessionId: string): void => {
    attached.get(sessionId)?.();
    attached.delete(sessionId);
  };

  const subscriptions: IDisposable[] = [sessions.onDidCreateSession((event) => attachSession(event.handle))];
  if (sessions.onDidCloseSession !== undefined) {
    subscriptions.push(sessions.onDidCloseSession(({ sessionId }) => detachSession(sessionId)));
  }
  for (const session of sessions.list()) attachSession(session);

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const subscription of subscriptions) subscription.dispose();
      for (const sessionId of attached.keys()) detachSession(sessionId);
      repls.dispose();
    },
  };
}
