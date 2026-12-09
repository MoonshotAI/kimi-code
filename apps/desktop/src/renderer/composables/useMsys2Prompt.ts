import { onMounted, ref } from 'vue';
import type { Msys2InstallResult, Msys2Status } from '../../shared/msys2';

interface Msys2Bridge {
  getMsys2Status?: () => Promise<Msys2Status>;
  installMsys2?: () => Promise<Msys2InstallResult>;
  skipMsys2Prompt?: () => Promise<boolean>;
}

function bridge(): Msys2Bridge | undefined {
  return (window as { kimiDesktop?: Msys2Bridge }).kimiDesktop;
}

export function useMsys2Prompt() {
  const open = ref(false);
  const busy = ref(false);
  const error = ref<string | undefined>();
  const installed = ref(false);

  onMounted(() => {
    void bridge()
      ?.getMsys2Status?.()
      .then((status) => {
        if (status.shouldPrompt) open.value = true;
        return status;
      })
      .catch(() => null);
  });

  async function install(): Promise<void> {
    const api = bridge();
    if (api?.installMsys2 === undefined) return;
    busy.value = true;
    error.value = undefined;
    try {
      const result = await api.installMsys2();
      if (result.ok) {
        installed.value = true;
        open.value = false;
      } else {
        error.value = result.error ?? 'winget-failed';
      }
    } catch {
      error.value = 'winget-failed';
    } finally {
      busy.value = false;
    }
  }

  async function skip(): Promise<void> {
    busy.value = true;
    try {
      await bridge()?.skipMsys2Prompt?.();
      open.value = false;
    } catch {
      return;
    } finally {
      busy.value = false;
    }
  }

  function close(): void {
    open.value = false;
  }

  return { open, busy, error, installed, install, skip, close };
}
