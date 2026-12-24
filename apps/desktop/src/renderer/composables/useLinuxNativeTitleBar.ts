import { readonly, ref, type Ref } from 'vue';

import { prefersNativeTitleBar } from '../core/lib';

interface LinuxNativeTitleBarBridge {
  setLinuxNativeTitleBar?: (enabled: boolean) => Promise<{ status: string }>;
}

function bridge(): LinuxNativeTitleBarBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as typeof window & { kimiDesktop?: LinuxNativeTitleBarBridge }).kimiDesktop;
}

export function useLinuxNativeTitleBar(): {
  nativeTitleBar: Readonly<Ref<boolean>>;
  canSetNativeTitleBar: () => boolean;
  setNativeTitleBar: (enabled: boolean) => Promise<{ status: string } | undefined>;
} {
  const nativeTitleBar = ref(prefersNativeTitleBar);

  function canSetNativeTitleBar(): boolean {
    return typeof bridge()?.setLinuxNativeTitleBar === 'function';
  }

  async function setNativeTitleBar(on: boolean): Promise<{ status: string } | undefined> {
    const b = bridge();
    if (typeof b?.setLinuxNativeTitleBar !== 'function') return undefined;
    const result = await b.setLinuxNativeTitleBar(on);
    if (result.status === 'relaunching') nativeTitleBar.value = on;
    return result;
  }

  return { nativeTitleBar: readonly(nativeTitleBar), canSetNativeTitleBar, setNativeTitleBar };
}
