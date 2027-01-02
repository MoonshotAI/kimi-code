import { contextBridge, webFrame } from 'electron';
import { browserBridge } from '../../../src/main/ipc/bridge/browserBridge';

contextBridge.exposeInMainWorld('kimiDesktop', browserBridge);
contextBridge.exposeInMainWorld('kimiE2eSetZoom', (factor: number) => {
  webFrame.setZoomFactor(factor);
  return webFrame.getZoomFactor();
});
