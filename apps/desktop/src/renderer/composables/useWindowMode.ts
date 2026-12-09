import { onMounted, ref } from 'vue';

export type WindowMode = 'windowed' | 'fullscreen';

const STORAGE_KEY = 'kimi-window-mode';

interface WindowModeBridge {
  isFullscreen?: () => Promise<boolean>;
  setFullscreen?: (fullscreen: boolean) => void;
}

function bridge(): WindowModeBridge | undefined {
  return (window as { kimiDesktop?: WindowModeBridge }).kimiDesktop;
}

function readStored(): WindowMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'fullscreen' ? 'fullscreen' : 'windowed';
  } catch {
    return 'windowed';
  }
}

function writeStored(mode: WindowMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    return;
  }
}

export function useWindowMode() {
  const mode = ref<WindowMode>(readStored());

  function setMode(next: WindowMode): void {
    mode.value = next;
    writeStored(next);
    bridge()?.setFullscreen?.(next === 'fullscreen');
  }

  onMounted(() => {
    void bridge()
      ?.isFullscreen?.()
      .then((fullscreen) => {
        mode.value = fullscreen ? 'fullscreen' : 'windowed';
        return fullscreen;
      })
      .catch(() => null);
  });

  return { mode, setMode };
}
