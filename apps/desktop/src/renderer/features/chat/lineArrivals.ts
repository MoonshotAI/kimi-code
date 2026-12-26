import type { ChatTurn } from '../../core/client/types';
import type { TowerLineGate } from '../../ui/icons/towerMotion';

export interface LineArrivalsSource {
  sessionId: string | null | undefined;
  turns: readonly ChatTurn[];
  loading: boolean;
}

export interface LineArrivals extends TowerLineGate {
  sync(source: LineArrivalsSource): void;
}

function lineIds(turn: ChatTurn, into: Set<string>): void {
  into.add(turn.id);
  for (const tool of turn.tools ?? []) into.add(tool.id);
  for (const block of turn.blocks ?? []) if (block.kind === 'tool') into.add(block.tool.id);
}

export function createLineArrivals(): LineArrivals {
  const known = new Set<string>();
  const played = new Set<string>();
  let session: string | null | undefined;
  let armed = false;

  function knowTurns(turns: readonly ChatTurn[]): void {
    for (const turn of turns) lineIds(turn, known);
  }

  return {
    sync({ sessionId, turns, loading }) {
      if (sessionId !== session) {
        session = sessionId;
        known.clear();
        played.clear();
        armed = false;
      }
      if (loading) {
        armed = false;
        return;
      }
      if (!armed) {
        knowTurns(turns);
        armed = true;
      } else {
        const at = turns.findIndex((turn) => known.has(turn.id));
        knowTurns(at < 0 ? turns : turns.slice(0, at));
      }
    },
    claim(line, icon) {
      if (!armed || known.has(line)) {
        known.add(line);
        return false;
      }
      const key = `${line}\u0000${icon}`;
      if (played.has(key)) return false;
      played.add(key);
      return true;
    },
  };
}
