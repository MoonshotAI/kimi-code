import { watch, type Ref } from 'vue';

export interface StartupPopupCandidate {
  kind: string;
  evaluate: () => Promise<boolean>;
  show: () => void;
  showDuringOnboarding?: boolean;
}

export interface StartupPopupDeps {
  ready: Ref<boolean>;
  onboarding: Ref<boolean>;
  candidates: readonly StartupPopupCandidate[];
}

export function useStartupPopup(deps: StartupPopupDeps): void {
  let decided = false;

  async function decide(): Promise<void> {
    const onboarding = deps.onboarding.value;
    const candidates = deps.candidates.filter((candidate) => !onboarding || candidate.showDuringOnboarding === true);
    const results = candidates.map((candidate) => candidate.evaluate().catch(() => false));
    for (const [index, candidate] of candidates.entries()) {
      if (await results[index]) {
        candidate.show();
        return;
      }
    }
  }

  watch(
    deps.ready,
    (ready) => {
      if (!ready || decided) return;
      decided = true;
      void decide();
    },
    { immediate: true },
  );
}
