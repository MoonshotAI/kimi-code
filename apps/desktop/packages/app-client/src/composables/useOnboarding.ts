import { ref } from 'vue';
import { followUiPreferences, loadOnboarded, saveOnboarded, UI_PREFERENCE_KEYS } from '@moonshot-ai/app-core/lib';

function readInjectedOnboarded(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('kimi_onboarded') === '1';
}

function createOnboarding() {
  const injectedOnboarded = readInjectedOnboarded();
  const onboarded = ref<boolean>(injectedOnboarded || loadOnboarded());

  function reloadOnboarded(): void {
    onboarded.value = injectedOnboarded || loadOnboarded();
  }

  function setOnboarded(done: boolean): void {
    onboarded.value = done;
    saveOnboarded(done);
    if (done) {
      (window as { kimiDesktop?: { setOnboarded?: () => void } }).kimiDesktop?.setOnboarded?.();
    }
  }

  function followOnboarding(): () => void {
    if (injectedOnboarded && !loadOnboarded()) saveOnboarded(true);
    return followUiPreferences([UI_PREFERENCE_KEYS.onboardingCompleted], reloadOnboarded);
  }

  return { onboarded, setOnboarded, followOnboarding };
}

let sharedOnboarding: ReturnType<typeof createOnboarding> | undefined;

export function useOnboarding() {
  sharedOnboarding ??= createOnboarding();
  return sharedOnboarding;
}
