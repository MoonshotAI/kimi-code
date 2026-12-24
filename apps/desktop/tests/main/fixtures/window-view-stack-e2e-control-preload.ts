import { ipcRenderer } from 'electron';
import '../../../src/main/browser/browser-control-preload';

ipcRenderer.on('kimi:browser-control-surface', (_event, payload: unknown) => {
  ipcRenderer.send('e2e:control-surface', payload);
});
