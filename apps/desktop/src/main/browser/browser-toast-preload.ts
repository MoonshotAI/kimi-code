import { contextBridge, ipcRenderer } from 'electron';

import {
  asBrowserToastEvent,
  asBrowserToastMeasured,
  isBrowserToastSurfaceConfig,
  type BrowserToastRendererBridge,
} from '../../shared/browser-toast';

const bridge: BrowserToastRendererBridge = {
  ready: () => ipcRenderer.send('kimi:browser-toast-ready'),
  measured: (payload) => {
    const parsed = asBrowserToastMeasured(payload);
    if (parsed !== null) ipcRenderer.send('kimi:browser-toast-measured', parsed);
  },
  emitEvent: (payload) => {
    const parsed = asBrowserToastEvent(payload);
    if (parsed !== null) ipcRenderer.send('kimi:browser-toast-event', parsed);
  },
  writeClipboardText: (text) =>
    typeof text === 'string'
      ? ipcRenderer.invoke('kimi:write-clipboard-text', text).then(
          (ok) => ok === true,
          () => false,
        )
      : Promise.resolve(false),
  onConfig: (cb) => {
    const listener = (_event: unknown, payload: unknown): void => {
      if (isBrowserToastSurfaceConfig(payload)) cb(payload);
    };
    ipcRenderer.on('kimi:browser-toast-config', listener);
    return () => ipcRenderer.removeListener('kimi:browser-toast-config', listener);
  },
};

contextBridge.exposeInMainWorld('kimiBrowserToast', bridge);
