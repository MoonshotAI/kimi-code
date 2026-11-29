import { contextBridge, ipcRenderer } from 'electron';

import {
  asBrowserChatLayerFavicons,
  asBrowserChatLayerCommand,
  asBrowserChatLayerEvent,
  isBrowserChatLayerViewModel,
  type BrowserChatLayerCommand,
  type BrowserChatLayerEvent,
  type BrowserChatLayerFavicons,
  type BrowserChatLayerViewModel,
} from '../../shared/browser-chat-layer';

interface BrowserChatLayerBridge {
  ready: () => void;
  send: (event: BrowserChatLayerEvent) => void;
  onView: (cb: (view: BrowserChatLayerViewModel) => void) => () => void;
  onCommand: (cb: (command: BrowserChatLayerCommand) => void) => () => void;
  favicons: () => Promise<BrowserChatLayerFavicons>;
}

const bridge: BrowserChatLayerBridge = {
  favicons: async () => asBrowserChatLayerFavicons(await ipcRenderer.invoke('kimi:browser-chat-layer-favicons')) ?? [],
  ready: () => ipcRenderer.send('kimi:browser-chat-layer-ready'),
  send: (event) => {
    const checked = asBrowserChatLayerEvent(event);
    if (checked !== null) ipcRenderer.send('kimi:browser-chat-layer-event', checked);
  },
  onView: (cb) => {
    const listener = (_event: unknown, payload: unknown): void => {
      if (isBrowserChatLayerViewModel(payload)) cb(payload);
    };
    ipcRenderer.on('kimi:browser-chat-layer-view', listener);
    return () => ipcRenderer.removeListener('kimi:browser-chat-layer-view', listener);
  },
  onCommand: (cb) => {
    const listener = (_event: unknown, payload: unknown): void => {
      const command = asBrowserChatLayerCommand(payload);
      if (command !== null) cb(command);
    };
    ipcRenderer.on('kimi:browser-chat-layer-command', listener);
    return () => ipcRenderer.removeListener('kimi:browser-chat-layer-command', listener);
  },
};

contextBridge.exposeInMainWorld('kimiChatLayer', bridge);
