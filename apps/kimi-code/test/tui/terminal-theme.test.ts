import { TuiAltScreen, TuiDomScreen, TuiMainScreen, type TUI } from "@moonshot-ai/pi-tui";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { darkColors, lightColors } from "#/tui/theme/colors";
import { getBuiltInPalette } from "#/tui/theme";
import { deriveHoverBackground } from "#/tui/theme/hover-color";
import { colorDistance, mixColors } from "#/tui/theme/color-mix";
import { Theme } from "#/tui/theme/theme";
import { parseOsc11BackgroundTheme } from "#/tui/theme/terminal-background";
import { installTerminalThemeTracking } from "#/tui/utils/terminal-theme";

import { VirtualTerminal } from "../../../../packages/pi-tui/test/virtual-terminal";

const COLOR_QUERY = /\u001B\]10;\?\u0007\u001B\]11;\?\u0007(?:\u001B\]4;\d+;\?\u0007){16}\u001B\[c/g;
const DEVICE_ATTRIBUTES = "\u001B[?1;2c";

const HOSTS: readonly [string, (terminal: VirtualTerminal) => TUI][] = [
  ["TuiMainScreen", (terminal) => new TuiMainScreen(terminal)],
  ["TuiAltScreen", (terminal) => new TuiAltScreen(terminal)],
  ["TuiDomScreen", (terminal) => new TuiDomScreen(terminal)],
];

function startHost(create: (terminal: VirtualTerminal) => TUI) {
  const terminal = new VirtualTerminal(40, 6);
  const writes: string[] = [];
  const write = terminal.write.bind(terminal);
  terminal.write = (data: string) => {
    writes.push(data);
    write(data);
  };
  const host = create(terminal);
  host.start();
  onTestFinished(() => host.stop());
  const output = () => writes.join("");
  const colorQueries = () => output().match(COLOR_QUERY)?.length ?? 0;
  let answered = 0;
  const answerColorQueries = (background: string | undefined) => {
    for (; answered < colorQueries(); answered++) {
      if (background !== undefined) terminal.sendInput(`\u001B]11;${background}\u0007`);
      terminal.sendInput(DEVICE_ATTRIBUTES);
    }
  };
  return { host, terminal, output, colorQueries, answerColorQueries };
}

describe("terminal theme tracking", () => {
  it("reads the theme from the background a terminal reports", () => {
    expect(parseOsc11BackgroundTheme("\u001B]11;rgb:2828/2c2c/3434\u0007")).toBe("dark");
    expect(parseOsc11BackgroundTheme("\u001B]11;rgb:fafa/fbfb/fcfc\u001B\\")).toBe("light");
    expect(parseOsc11BackgroundTheme("not a color report")).toBeNull();
  });

  for (const [name, create] of HOSTS) {
    it(`follows the terminal background, asked again when the terminal turns light or dark, on ${name}`, async () => {
      const { host, terminal, output, colorQueries, answerColorQueries } = startHost(create);
      const onTheme = vi.fn();
      const onBackground = vi.fn();
      const dispose = installTerminalThemeTracking(host, onTheme, onBackground);
      expect(output()).toContain("\u001B[?2031h");
      answerColorQueries("rgb:2828/2c2c/3434");
      await vi.waitFor(() => expect(onBackground).toHaveBeenLastCalledWith("#282C34"));
      expect(onTheme).toHaveBeenLastCalledWith("dark");

      const queries = colorQueries();
      terminal.sendInput("\u001B[?997;2n");
      expect(colorQueries()).toBeGreaterThan(queries);
      answerColorQueries("rgb:fafa/fbfb/fcfc");
      await vi.waitFor(() => expect(onTheme).toHaveBeenLastCalledWith("light"));
      expect(onBackground).toHaveBeenLastCalledWith("#FAFBFC");

      dispose();
      expect(output()).toContain("\u001B[?2031l");
      const calls = onTheme.mock.calls.length;
      terminal.sendInput("\u001B[?997;1n");
      answerColorQueries("rgb:0000/0000/0000");
      await Promise.resolve();
      expect(onTheme).toHaveBeenCalledTimes(calls);
    });
  }

  it("takes the theme the terminal reports when it does not report its background", async () => {
    const { host, terminal, answerColorQueries } = startHost(HOSTS[1]![1]);
    const onTheme = vi.fn();
    const onBackground = vi.fn();
    installTerminalThemeTracking(host, onTheme, onBackground);
    answerColorQueries(undefined);
    terminal.sendInput("\u001B[?997;2n");
    answerColorQueries(undefined);
    await vi.waitFor(() => expect(onTheme).toHaveBeenCalledWith("light"));
    expect(onTheme).toHaveBeenCalledOnce();
    expect(onBackground).not.toHaveBeenCalled();
  });
});

describe("terminal hover colors", () => {
  it.each([
    ["#000000", "#F5F5F5", "#111111"],
    ["#282C34", "#F5F5F5", "#33373F"],
    ["#FAFBFC", "#1A1A1A", "#ECEDEE"],
    ["#FFFFFF", "#1A1A1A", "#F1F1F1"],
  ])("derives a subtle hover from %s", (background, foreground, expected) => {
    expect(deriveHoverBackground(background, foreground)).toBe(expected);
  });

  it("reduces the lightness shift when needed to preserve text contrast", () => {
    expect(deriveHoverBackground("#888888", "#1A1A1A")).toBe("#838383");
  });
});

describe('transcript group colors', () => {
  it('mixes existing colors and measures their distance', () => {
    expect(mixColors('#000000', '#FFFFFF', 0.45)).toBe('#737373');
    expect(mixColors('#454545', '#FFFFFF', 0.35)).toBe('#868686');
    expect(mixColors('#454545', '#FFFFFF', 0.65)).toBe('#bebebe');
    expect(colorDistance('#888888', '#1E1E1E')).toBeCloseTo(183.60, 2);
  });

  it('uses the detected background and falls back from the palette brightness', () => {
    const light = new Theme(lightColors);
    expect(light.terminalBackground()).toBe('#FFFFFF');
    light.setTerminalBackground('#FAFBFC');
    expect(light.terminalBackground()).toBe('#FAFBFC');

    const dark = new Theme(darkColors);
    expect(dark.terminalBackground()).toBe('#000000');
    dark.setTerminalBackground('#1E1E1E');
    expect(dark.terminalBackground()).toBe('#1E1E1E');
  });
});

describe('ColorPalette warning token', () => {
  it('has a defined warning color in both themes', () => {
    expect(darkColors.warning).toBeTruthy();
    expect(lightColors.warning).toBeTruthy();
    expect(darkColors.warning).not.toBe(lightColors.warning);
  });

  it('resolves the correct palette by theme name', () => {
    expect(getBuiltInPalette('dark')).toBe(darkColors);
    expect(getBuiltInPalette('light')).toBe(lightColors);
  });
});
