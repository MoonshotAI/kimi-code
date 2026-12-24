import { ThrottledUpdates } from './throttled-updates';

export const LIVE_ARGS_UNTHROTTLED_CHARS = 512;
export const LIVE_ARGS_INTERVAL_MS = 250;

export class LiveToolArgs extends ThrottledUpdates {
  constructor() {
    super(LIVE_ARGS_INTERVAL_MS);
  }

  showArgs(toolCallId: string, length: number, send: () => void): void {
    if (length <= LIVE_ARGS_UNTHROTTLED_CHARS) send();
    else this.show(toolCallId, send);
  }
}
