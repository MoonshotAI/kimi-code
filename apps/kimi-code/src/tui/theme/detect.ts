import { getEarlyInput } from "#/early-input/slot";
import { OSC11_QUERY, TERMINAL_THEME_DETECT_TIMEOUT_MS } from "#/tui/constant/terminal";

import type { ResolvedTheme } from "./colors";
import { parseOsc11BackgroundTheme } from "./terminal-background";

export interface DetectOptions {
  readonly timeoutMs?: number;
}

export async function detectTerminalTheme(opts: DetectOptions = {}): Promise<ResolvedTheme> {
  if (!isInteractiveTerminal()) return "dark";
  if (isColorOptOut()) return "dark";

  const timeoutMs = opts.timeoutMs ?? TERMINAL_THEME_DETECT_TIMEOUT_MS;
  const early = getEarlyInput();
  const fromOsc =
    early?.isShown === true
      ? await raceWithTimeout(early.background, timeoutMs - (performance.now() - early.backgroundAskedAt))
      : await queryOsc11({ timeoutMs });
  if (fromOsc !== null) return fromOsc;

  const fromColorFgBg = parseColorFgBg(process.env["COLORFGBG"]);
  if (fromColorFgBg !== null) return fromColorFgBg;

  return "dark";
}

async function raceWithTimeout(
  background: Promise<ResolvedTheme | null>,
  timeoutMs: number,
): Promise<ResolvedTheme | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      setImmediate(() => {
        resolve(null);
      });
    }, Math.max(0, timeoutMs));
  });
  try {
    return await Promise.race([background, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function isInteractiveTerminal(): boolean {
  return (process.stdin.isTTY ?? false) && (process.stdout.isTTY ?? false);
}

function isColorOptOut(): boolean {
  const env = process.env;
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") return true;
  if (env["FORCE_COLOR"] === "0") return true;
  if (env["CI"] !== undefined && env["CI"] !== "" && env["CI"] !== "0") return true;
  return false;
}

interface RawModeStdin {
  isRaw?: boolean;
  setRawMode(mode: boolean): NodeJS.ReadStream;
  on(event: "data", listener: (data: Buffer) => void): NodeJS.ReadStream;
  off(event: "data", listener: (data: Buffer) => void): NodeJS.ReadStream;
}

async function queryOsc11(opts: { timeoutMs: number }): Promise<ResolvedTheme | null> {
  const stdin = process.stdin as unknown as RawModeStdin;
  if (typeof stdin.setRawMode !== "function") return null;
  if (process.stdin.listenerCount("data") > 0) return null;

  const wasRaw = stdin.isRaw === true;
  let buffer = "";
  let listener: ((data: Buffer) => void) | null = null;
  let timer: NodeJS.Timeout | null = null;

  try {
    if (!wasRaw) stdin.setRawMode(true);

    const result = await new Promise<ResolvedTheme | null>((resolve) => {
      listener = (chunk: Buffer): void => {
        buffer += chunk.toString("utf8");
        const theme = parseOsc11BackgroundTheme(buffer);
        if (theme !== null) resolve(theme);
      };
      stdin.on("data", listener);
      timer = setTimeout(() => {
        resolve(null);
      }, opts.timeoutMs);
      try {
        process.stdout.write(OSC11_QUERY);
      } catch {
        resolve(null);
      }
    });

    return result;
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (listener !== null) stdin.off("data", listener);
    if (!wasRaw) {
      try {
        stdin.setRawMode(false);
      } catch {}
    }
  }
}

export function parseColorFgBg(value: string | undefined): ResolvedTheme | null {
  if (value === undefined || value === "") return null;
  const parts = value.split(";");
  const bgRaw = parts.at(-1);
  if (bgRaw === undefined) return null;
  const bg = parseInt(bgRaw, 10);
  if (!Number.isInteger(bg)) return null;
  const darkBgs = new Set([0, 1, 2, 3, 4, 5, 6, 8]);
  return darkBgs.has(bg) ? "dark" : "light";
}
