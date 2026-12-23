import type { EditorState } from 'prosemirror-state';

const MAX_STASHED_STATES = 50;

interface StashedEditorState {
  state: EditorState;
  mark?: string;
}

const stashed = new Map<string, StashedEditorState>();

type StashedStateDroppedListener = (sessionId: string, state: EditorState) => void;

const stateDroppedListeners = new Set<StashedStateDroppedListener>();

export function onStashedStateDropped(listener: StashedStateDroppedListener): () => void {
  stateDroppedListeners.add(listener);
  return () => stateDroppedListeners.delete(listener);
}

function notifyStateDropped(sessionId: string, state: EditorState): void {
  for (const listener of stateDroppedListeners) listener(sessionId, state);
}

export function stashEditorState(sessionId: string, state: EditorState, mark?: string): void {
  stashed.delete(sessionId);
  stashed.set(sessionId, mark === undefined ? { state } : { state, mark });
  while (stashed.size > MAX_STASHED_STATES) {
    const oldest = stashed.keys().next().value;
    if (oldest === undefined) break;
    const evicted = stashed.get(oldest);
    stashed.delete(oldest);
    if (evicted !== undefined) notifyStateDropped(oldest, evicted.state);
  }
}

export function takeEditorState(sessionId: string, mark?: string): EditorState | undefined {
  const entry = stashed.get(sessionId);
  if (entry === undefined) return undefined;
  stashed.delete(sessionId);
  return entry.mark === mark ? entry.state : undefined;
}

export function discardStashedEditorState(sessionId: string): void {
  void takeEditorState(sessionId);
}

export function clearStashedEditorStates(): void {
  for (const [sessionId, entry] of stashed) notifyStateDropped(sessionId, entry.state);
  stashed.clear();
}
