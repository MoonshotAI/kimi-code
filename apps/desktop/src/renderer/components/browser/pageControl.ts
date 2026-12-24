import type { InjectionKey } from 'vue';

export interface BrowserPageControl {
  agentId: string;
  threadTitle?: string;
  control: 'thread' | 'user';
  activity?: string;
  refusals: number;
}

export interface BrowserPageControls {
  stateOf: (browserId: string) => BrowserPageControl | null;
  takeOver: (browserId: string) => void;
  handBack: (browserId: string) => void;
  openThread?: (browserId: string) => void;
}

export const BrowserPageControlKey: InjectionKey<BrowserPageControls> = Symbol('browser-page-control');
