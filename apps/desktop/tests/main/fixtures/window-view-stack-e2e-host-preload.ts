import { contextBridge } from 'electron';
import { browserBridge } from '../../../src/main/ipc/bridge/browserBridge';

contextBridge.exposeInMainWorld('kimiDesktop', browserBridge);
