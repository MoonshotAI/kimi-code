import { ipcRenderer } from 'electron';
import '../../../src/main/browser/browser-overlay-preload';

ipcRenderer.on('kimi:browser-overlay-shown', (_event, payload: unknown) => {
  ipcRenderer.send('e2e:overlay-shown', payload);
});
