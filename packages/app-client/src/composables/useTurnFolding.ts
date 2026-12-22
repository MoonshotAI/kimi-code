
import { ref } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';

const KEY_TURN_FOLDING = 'kimi-web.turn-folding';

function loadTurnFolding(): boolean {
  return safeGetString(KEY_TURN_FOLDING) === '1';
}

const turnFolding = ref<boolean>(loadTurnFolding());

function setTurnFolding(on: boolean): void {
  turnFolding.value = on;
  safeSetString(KEY_TURN_FOLDING, on ? '1' : '0');
}

export function useTurnFolding() {
  return {
    turnFolding,
    setTurnFolding,
  };
}
