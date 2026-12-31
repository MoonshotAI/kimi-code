export interface NodeReplBrowserChannel {
  handle(message: Record<string, unknown>): void;
  dispose(): void;
}

export type NodeReplBrowserChannelFactory = (sessionId: string, post: (message: Record<string, unknown>) => void) => NodeReplBrowserChannel;

export const NODE_REPL_CDP_DOMAINS = ['Accessibility', 'CSS', 'DOM', 'DOMSnapshot', 'Emulation', 'Input', 'Log', 'Network', 'Page', 'Performance', 'Runtime'] as const;
