import { storeToRefs } from 'pinia';
import { nextTick, watch } from 'vue';
import { openMarketplacePlugins, openPluginSettings, useActiveSkills, useAppDialogs, useModelSwitching } from '../client/composables';
import { authStore, modelsStore } from '../client/stores';
import { newSessionComposerText, type NewSessionOptions } from '../internal-page/internalPage';
import { provideInternalPage, type InternalPageNavigator } from '../internal-page/useInternalPage';

const SKILL_WAIT_TIMEOUT_MS = 5_000;

export interface InternalPageComposer {
  loadComposerForEdit: (text: string) => void;
  focusComposer: () => void;
}

export interface InternalPageHost {
  composer: () => InternalPageComposer | null;
  createSession: () => void;
  openSettingsAt: (apply: () => void) => Promise<void>;
}

export function useInternalPageNavigation(host: InternalPageHost): InternalPageNavigator {
  const { skills, skillsLoaded } = useActiveSkills();
  const { selectModel } = useModelSwitching();
  const { openLogin, settingsInitialTab } = useAppDialogs();
  const { activeModels } = storeToRefs(modelsStore());
  const { signedIn } = storeToRefs(authStore());

  async function waitForWorkspaceSkills(): Promise<void> {
    if (skillsLoaded.value) return;
    let stop: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SKILL_WAIT_TIMEOUT_MS);
      stop = watch(skillsLoaded, (loaded) => {
        if (loaded) resolve();
      });
    });
    stop?.();
    clearTimeout(timer);
  }

  function openNewSessionFromInternalPage(options: NewSessionOptions): void {
    host.createSession();
    void (async () => {
      await nextTick();
      if (options.modelId !== undefined) {
        const modelId = activeModels.value.find((model) => model.id === options.modelId)?.id;
        if (modelId !== undefined) await selectModel(modelId);
      }
      if (options.prompt === undefined && options.skillId === undefined) return;
      let skill: { name: string; path: string } | undefined;
      if (options.skillId !== undefined) {
        await waitForWorkspaceSkills();
        skill = skills.value.find((item) => item.name === options.skillId);
      }
      const text = newSessionComposerText({ prompt: options.prompt, skill });
      if (text !== '') host.composer()?.loadComposerForEdit(text);
      host.composer()?.focusComposer();
    })();
  }

  return provideInternalPage({
    signedIn: () => signedIn.value,
    openLogin: () => openLogin(),
    openSettings: (tab) => {
      void host.openSettingsAt(() => { settingsInitialTab.value = tab; });
    },
    openPlugins: (target) => {
      if ('pluginId' in target) {
        openPluginSettings(target.pluginId);
      } else if (target.view === 'installed') {
        openPluginSettings();
      } else {
        openMarketplacePlugins();
      }
    },
    openNewSession: openNewSessionFromInternalPage,
  });
}
