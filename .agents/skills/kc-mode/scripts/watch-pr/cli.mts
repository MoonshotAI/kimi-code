import { setTimeout as delay } from "node:timers/promises";
import { parseArgs as parseFlags } from "node:util";
import {
  GhGitHubReader,
  WatcherQueryError,
  discoverStack,
  resolveContext,
} from "./github.mts";
import {
  runSimple,
  statusQueryVerdict,
  verdictFactory,
  type WatchClock,
} from "./policy.mts";
import { renderJson, renderPretty } from "./render.mts";
import type * as T from "./types.mts";
import { parsePrNumber } from "./types.mts";
export interface CliOptions {
  readonly owner: string | null;
  readonly repo: string | null;
  readonly pr: T.PrNumber | null;
  readonly mode: T.WatchMode;
  readonly statusOnly: boolean;
  readonly pretty: boolean;
  readonly polling: T.PollingOptions;
}
const HELP = `Usage: watch-pr [options]

Watch one pull request or a connected stack.
JSON (NDJSON while polling) is the default; --pretty renders human text.

Options:
  --owner <owner>             GitHub repository owner
  --repo <repo>               GitHub repository name
  --pr <number>               pull request number
  --stack                     watch the connected open stack
  --interval <seconds>        poll interval (default: 60)
  --timeout <seconds>         deadline; 0 disables it (default: 0)
  --max-query-errors <count>  consecutive query-error budget (default: 5)
  --status-only               print one status table and exit 0
  --allow-draft               do not treat a draft as a merge gate
  --pretty                    render human text instead of JSON
  -h, --help                  show this help

Exit codes: 0 ready, 2 conflicts, 3 review threads, 4 failing checks, 5 timeout,
6 merge gate, 7 status query, 8 Codex review missing or failed, 64 usage error.
`;
class UsageError extends Error {}
function numeric(
  flag: string,
  value: string,
  accepts: (parsed: number) => boolean,
  expected: string
): number {
  const parsed = value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(parsed) || !accepts(parsed))
    throw new UsageError(`--${flag} must be ${expected}`);
  return parsed;
}
function prNumber(flag: string, value: string): T.PrNumber {
  try {
    return parsePrNumber(Number(value.trim().replace(/^#/, "")));
  } catch {
    throw new UsageError(`--${flag} must be a positive integer`);
  }
}
export function parseArgs(argv: readonly string[]): CliOptions | null {
  const { values } = parseFlags({
    args: [...argv],
    options: {
      owner: { type: "string" },
      repo: { type: "string" },
      pr: { type: "string" },
      stack: { type: "boolean", default: false },
      interval: { type: "string", default: "60" },
      timeout: { type: "string", default: "0" },
      "max-query-errors": { type: "string", default: "5" },
      "status-only": { type: "boolean", default: false },
      "allow-draft": { type: "boolean", default: false },
      pretty: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return null;
  const positive = (parsed: number): boolean => parsed > 0;
  return {
    owner: values.owner ?? null,
    repo: values.repo ?? null,
    pr: values.pr === undefined ? null : prNumber("pr", values.pr),
    mode: values.stack ? "stack" : "single",
    statusOnly: values["status-only"],
    pretty: values.pretty,
    polling: {
      interval: numeric(
        "interval",
        values.interval,
        positive,
        "greater than zero"
      ),
      timeout: numeric(
        "timeout",
        values.timeout,
        (parsed) => parsed >= 0,
        "zero or greater"
      ),
      maxQueryErrors: numeric(
        "max-query-errors",
        values["max-query-errors"],
        (parsed) => Number.isInteger(parsed) && parsed > 0,
        "a positive integer"
      ),
      allowDraft: values["allow-draft"],
    },
  };
}
const isUsageError = (error: unknown): error is Error =>
  error instanceof UsageError ||
  (error instanceof TypeError &&
    "code" in error &&
    String(error.code).startsWith("ERR_PARSE_ARGS_"));
export interface CliRuntime {
  readonly reader: T.GitHubReader;
  readonly clock: WatchClock;
  readonly stdout: (value: string) => void;
  readonly stderr: (value: string) => void;
}
function realRuntime(): CliRuntime {
  return {
    reader: new GhGitHubReader(),
    clock: {
      now: () => performance.now() / 1_000,
      observedAt: () => new Date().toISOString(),
      sleep: async (seconds) => {
        await delay(seconds * 1_000);
      },
    },
    stdout: (value) => process.stdout.write(value),
    stderr: (value) => process.stderr.write(value),
  };
}
export async function main(
  argv: readonly string[],
  runtime: CliRuntime = realRuntime()
): Promise<number> {
  let options: CliOptions | null;
  try {
    options = parseArgs(argv);
  } catch (error) {
    if (!isUsageError(error)) throw error;
    runtime.stderr(`error: ${error.message}\n`);
    return 64;
  }
  if (options === null) {
    runtime.stdout(HELP);
    return 0;
  }
  const render = options.pretty ? renderPretty : renderJson;
  const emit = (verdict: T.ProgressVerdict): void =>
    runtime.stdout(render(verdict));
  let contexts: T.NonEmpty<T.PrContext>;
  try {
    const seed = await resolveContext({
      reader: runtime.reader,
      owner: options.owner,
      repo: options.repo,
      pr: options.pr,
    });
    contexts =
      options.mode === "single"
        ? [seed]
        : await discoverStack(runtime.reader, seed);
  } catch (error) {
    if (!(error instanceof WatcherQueryError)) throw error;
    const verdict = statusQueryVerdict(
      verdictFactory(runtime.clock, options.mode),
      1,
      error.failure
    );
    runtime.stdout(render(verdict));
    return verdict.exitCode;
  }
  const dependencies = { reader: runtime.reader, clock: runtime.clock, emit };
  const verdict = await runSimple({
    dependencies,
    contexts,
    mode: options.mode,
    statusOnly: options.statusOnly,
    options: options.polling,
  });
  runtime.stdout(render(verdict));
  return verdict.exitCode;
}
