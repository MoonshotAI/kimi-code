import type { ConversationItem, ConversationTurn } from '../../protocol/conversation';

export type ModelContextSource = 'reminder' | 'skill' | 'hook' | 'trigger' | 'tool_schema';

export interface ModelContextTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}

export interface ModelContextItem {
  readonly type: 'model_context';
  readonly item_id: string;
  readonly status: 'ended';
  readonly created_at: string;
  readonly source: ModelContextSource;
  readonly name?: string;
  readonly path?: string;
  readonly text: string;
  readonly tools?: readonly ModelContextTool[];
}

export interface ModelContextEntry {
  readonly at: number;
  readonly item: ModelContextItem;
}

export interface ModelContextSnapshot {
  readonly system_prompt?: string;
  readonly tools?: readonly ModelContextTool[];
}

export type DebugConversationItem = ConversationItem | ModelContextItem;

export type DebugConversationTurn = Omit<ConversationTurn, 'items'> & { items: DebugConversationItem[] };

export function withModelContext(
  turn: ConversationTurn,
  entries: readonly ModelContextEntry[] | undefined,
): DebugConversationTurn {
  if (entries === undefined || entries.length === 0) return turn;
  const items: DebugConversationItem[] = [];
  let next = 0;
  turn.items.forEach((item, index) => {
    while (next < entries.length && entries[next]!.at <= index) items.push(entries[next++]!.item);
    items.push(item);
  });
  while (next < entries.length) items.push(entries[next++]!.item);
  return { ...turn, items };
}

export function modelContextToolsOf(value: unknown): ModelContextTool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tools = value.flatMap((entry): ModelContextTool[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { name, description, parameters } = entry as Record<string, unknown>;
    if (typeof name !== 'string') return [];
    return [{
      name,
      description: typeof description === 'string' ? description : '',
      parameters: typeof parameters === 'object' && parameters !== null ? (parameters as Record<string, unknown>) : {},
    }];
  });
  return tools.length > 0 ? tools : undefined;
}

export interface DebugConversationTurnsPage {
  readonly turns: DebugConversationTurn[];
  readonly has_more: boolean;
}

interface ModelContextFrameFields {
  readonly session_id: string;
  readonly agent_id: string;
  readonly event_created_at: string;
}

export type ModelContextMessage =
  | (ModelContextFrameFields & { readonly type: 'turns' } & DebugConversationTurnsPage)
  | (ModelContextFrameFields & { readonly type: 'item.ended'; readonly turn_id: string; readonly item: ModelContextItem })
  | (ModelContextFrameFields & { readonly type: 'model_context.snapshot' } & ModelContextSnapshot);
