import type { TerminalColors, TUI } from "@moonshot-ai/pi-tui";

import { TERMINAL_COLORS_QUERY_TIMEOUT_MS } from "#/tui/constant/terminal";
import type { ResolvedTheme } from "#/tui/theme/colors";
import { backgroundHex, themeOfBackground } from "#/tui/theme/terminal-background";

export function installTerminalThemeTracking(
  ui: Pick<TUI, "queryTerminalColors" | "onTerminalColorSchemeChange" | "setTerminalColorSchemeNotifications">,
  onTheme: (theme: ResolvedTheme) => void,
  onBackground?: (background: string) => void,
): () => void {
  let tracking = true;
  const apply = ({ background }: TerminalColors, reported?: ResolvedTheme) => {
    if (!tracking) return;
    if (background === undefined) {
      if (reported !== undefined) onTheme(reported);
      return;
    }
    onBackground?.(backgroundHex(background));
    onTheme(themeOfBackground(background));
  };
  const query = (reported?: ResolvedTheme) => {
    void ui
      .queryTerminalColors({ timeoutMs: TERMINAL_COLORS_QUERY_TIMEOUT_MS, onLateReply: (colors) => apply(colors) })
      .then((colors) => apply(colors, reported));
  };
  const stopListening = ui.onTerminalColorSchemeChange(query);
  ui.setTerminalColorSchemeNotifications(true);
  query();

  return () => {
    tracking = false;
    stopListening();
    ui.setTerminalColorSchemeNotifications(false);
  };
}
