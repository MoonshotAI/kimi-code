import type { BrowserBounds } from './browser-bounds';

export const PREVIEW_CHAT_WINDOW_NAME = 'kimi-preview-chat';

export interface PreviewChatBridge {
  previewChatSupported: boolean;
  previewChatSetBounds(bounds: BrowserBounds): Promise<void>;
  previewChatSetVisible(visible: boolean): Promise<void>;
  previewChatFocus(): Promise<void>;
  previewChatClose(): Promise<void>;
}
