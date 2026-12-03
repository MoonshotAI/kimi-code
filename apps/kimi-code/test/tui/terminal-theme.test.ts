import { describe, expect, it, vi } from "vitest";

import type { TUIState } from "#/tui/kimi-tui";
import { darkColors, lightColors } from "#/tui/theme/colors";
import { getBuiltInPalette } from "#/tui/theme";
import { deriveHoverBackground } from "#/tui/theme/hover-color";
import { colorDistance, mixColors } from "#/tui/theme/color-mix";
import { Theme } from "#/tui/theme/theme";
import { parseOsc11Background } from "#/tui/theme/terminal-background";
import {
  DISABLE_TERMINAL_THEME_REPORTING,
  ENABLE_TERMINAL_THEME_REPORTING,
  OSC11_QUERY,
  QUERY_TERMINAL_THEME,
  TERMINAL_THEME_DARK,
  TERMINAL_THEME_LIGHT,
  createTerminalThemeInputState,
  hasTerminalThemeReport,
  handleTerminalThemeInput,
  installTerminalThemeTracking,
} from "#/tui/utils/terminal-theme";
import { parseColorFgBg } from "#/tui/theme/detect";

type InputListener = Parameters<TUIState["ui"]["addInputListener"]>[0];
const DARK_OSC11_REPORT = "\u001B]11;rgb:2828/2c2c/3434\u0007";
const LIGHT_OSC11_REPORT = "\u001B]11;rgb:fafa/fbfb/fcfc\u0007";

describe("terminal theme tracking", () => {
  it("parses exact background colors independently from the theme", () => {
    expect(parseOsc11Background(DARK_OSC11_REPORT)).toBe("#282C34");
    expect(parseOsc11Background(LIGHT_OSC11_REPORT)).toBe("#FAFBFC");
    expect(parseOsc11Background("not a color report")).toBeNull();
  });

  it("recognizes terminal theme reports as change notifications", () => {
    expect(hasTerminalThemeReport(TERMINAL_THEME_DARK)).toBe(true);
    expect(hasTerminalThemeReport(TERMINAL_THEME_LIGHT)).toBe(true);
    expect(hasTerminalThemeReport(`x${TERMINAL_THEME_LIGHT}y`)).toBe(true);
    expect(hasTerminalThemeReport("x")).toBe(false);
  });

  it("consumes theme reports by querying the terminal background", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();

    expect(handleTerminalThemeInput(TERMINAL_THEME_DARK, terminal, onTheme)).toEqual({
      consume: true,
    });
    expect(handleTerminalThemeInput(TERMINAL_THEME_LIGHT, terminal, onTheme)).toEqual({
      consume: true,
    });

    expect(terminal.write).toHaveBeenCalledTimes(2);
    expect(terminal.write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(onTheme).not.toHaveBeenCalled();
  });

  it("strips terminal theme reports without dropping coalesced input", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();

    expect(handleTerminalThemeInput(`a${TERMINAL_THEME_LIGHT}b`, terminal, onTheme)).toEqual({
      data: "ab",
    });

    expect(terminal.write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(onTheme).not.toHaveBeenCalled();
  });

  it("consumes OSC 11 background reports and forwards resolved themes", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();

    expect(handleTerminalThemeInput(DARK_OSC11_REPORT, terminal, onTheme)).toEqual({
      consume: true,
    });
    expect(onTheme).toHaveBeenLastCalledWith("dark");

    expect(handleTerminalThemeInput(LIGHT_OSC11_REPORT, terminal, onTheme)).toEqual({
      consume: true,
    });
    expect(onTheme).toHaveBeenLastCalledWith("light");

    expect(handleTerminalThemeInput("x", terminal, onTheme)).toBeUndefined();
    expect(handleTerminalThemeInput("]", terminal, onTheme)).toBeUndefined();
    expect(onTheme).toHaveBeenCalledTimes(2);
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it("forwards exact background colors without changing theme consumers", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();
    const onBackground = vi.fn();

    expect(
      handleTerminalThemeInput(
        DARK_OSC11_REPORT,
        terminal,
        onTheme,
        createTerminalThemeInputState(),
        onBackground,
      ),
    ).toEqual({ consume: true });
    expect(onTheme).toHaveBeenCalledWith("dark");
    expect(onBackground).toHaveBeenCalledWith("#282C34");
  });

  it("strips OSC 11 background reports without dropping coalesced input", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();

    expect(handleTerminalThemeInput(`a${DARK_OSC11_REPORT}b`, terminal, onTheme)).toEqual({
      data: "ab",
    });

    expect(onTheme).toHaveBeenCalledWith("dark");
    expect(terminal.write).not.toHaveBeenCalled();
  });

  it("accumulates fragmented OSC 11 background reports", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();
    const inputState = createTerminalThemeInputState();

    expect(
      handleTerminalThemeInput("\u001B]11;rgb:2828/2c2c/3", terminal, onTheme, inputState),
    ).toEqual({ consume: true });
    expect(onTheme).not.toHaveBeenCalled();

    expect(handleTerminalThemeInput("434\u0007", terminal, onTheme, inputState)).toEqual({
      consume: true,
    });
    expect(onTheme).toHaveBeenCalledWith("dark");
    expect(inputState.osc11Buffer).toBe("");
  });

  it("forwards input that follows a fragmented OSC 11 background report", () => {
    const terminal = { write: vi.fn() };
    const onTheme = vi.fn();
    const inputState = createTerminalThemeInputState();

    expect(
      handleTerminalThemeInput("\u001B]11;rgb:2828/2c2c/3", terminal, onTheme, inputState),
    ).toEqual({ consume: true });

    expect(handleTerminalThemeInput("434\u0007x", terminal, onTheme, inputState)).toEqual({
      data: "x",
    });
    expect(onTheme).toHaveBeenCalledWith("dark");
    expect(inputState.osc11Buffer).toBe("");
  });

  it("enables reporting, queries current theme, and disables on dispose", () => {
    const listeners: InputListener[] = [];
    const removeInputListener = vi.fn();
    const onTheme = vi.fn();
    const state = {
      terminal: {
        write: vi.fn(),
      },
      ui: {
        addInputListener: vi.fn((listener: InputListener) => {
          listeners.push(listener);
          return removeInputListener;
        }),
      },
    } as unknown as Pick<TUIState, "terminal" | "ui">;

    const dispose = installTerminalThemeTracking(state, onTheme);

    expect(state.terminal.write).toHaveBeenCalledWith(ENABLE_TERMINAL_THEME_REPORTING);
    expect(state.terminal.write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(state.terminal.write).toHaveBeenCalledWith(QUERY_TERMINAL_THEME);
    expect(listeners).toHaveLength(1);

    expect(listeners[0]?.(TERMINAL_THEME_LIGHT)).toEqual({ consume: true });
    expect(state.terminal.write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(onTheme).not.toHaveBeenCalled();

    expect(listeners[0]?.("\u001B]11;rgb:2828/2c2c/3")).toEqual({ consume: true });
    expect(onTheme).not.toHaveBeenCalled();

    expect(listeners[0]?.("434\u0007")).toEqual({ consume: true });
    expect(onTheme).toHaveBeenCalledWith("dark");

    dispose();

    expect(removeInputListener).toHaveBeenCalledOnce();
    expect(state.terminal.write).toHaveBeenCalledWith(DISABLE_TERMINAL_THEME_REPORTING);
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

describe("parseColorFgBg", () => {
  it("rejects malformed background color indexes", () => {
    expect(parseColorFgBg("0;9")).toBe("light");
    expect(parseColorFgBg("0;9abc")).toBeNull();
    expect(parseColorFgBg("0;1.5")).toBeNull();
  });
});
