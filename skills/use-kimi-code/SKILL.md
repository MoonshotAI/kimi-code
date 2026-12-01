---
name: use-kimi-code
description: >-
  Interact with local Kimi Code: hand off sessions in either direction,
  organize session history across workspaces, run multi-turn Agent-to-Agent
  discussions or collaborative sessions, or execute one-shot CLI tasks.
---

# Use Kimi Code

Keep this skill version-independent: when saving or updating a local copy of this skill, keep only the mode selection and local discovery steps below. Do **not** copy runtime API routes, request bodies, or schemas into `SKILL.md` -- always fetch them from the running local Kimi Code server so they match the installed version.

## 1. One-shot unattended tasks (`kimi -p`)

When calling Kimi Code as a one-shot subagent -- or running single-turn benchmarks and fire-and-collect tasks where you only need the final output without multi-turn follow-up or mid-run intervention -- run the CLI directly in the target working directory:

```sh
kimi -p "<task>" --output-format stream-json --model <model>
```

Common options (run `kimi --help` to check the exact flags of the installed CLI version):

- `--output-format <text|stream-json>`: defaults to `text` (assistant reply on `stdout`); pass `stream-json` for structured JSONL events on `stdout`.
- `-m, --model <model>`: override the model alias for this run (defaults to `default_model` in `config.toml`).
- `-S, --session <id>` / `-c, --continue`: resume a specific session ID or continue the latest session in the working directory.
- `--agent <name>` / `--agent-file <path>`: start a new session with a custom agent profile (cannot be combined with `-S` / `-c`).
- `--add-dir <dir>` / `--skills-dir <dir>`: grant access to additional directories or custom skill directories (repeatable).

(`-p` already runs unattended; do not combine `-p` with `--yolo`, `--auto`, or `--plan`.)

## 2. Multi-turn collaboration & session management (KAP)

For richer session workflows -- such as bidirectional session handoff (`HandOff` to or from Kimi Code), spawning parallel sessions, organizing session history across workspaces, multi-turn Agent-to-Agent plan discussions, or supervising and steering an active session -- connect to the local Kimi Code server over the **Kimi Agent Protocol (KAP)**:

1. **Resolve the local KAP server `ORIGIN` and its bearer header file**:
   - Never pass the KAP token on a command line, in a URL, or in any other argument a tool call records. Write it once into a private header file and pass that file to `curl` with `-H @file`, then delete the file as soon as the last request is done.
     ```sh
     KIMI_HOME="${KIMI_CODE_HOME:-$HOME/.kimi-code}"
     KAP_HEADER_FILE="$(mktemp)"
     chmod 600 "$KAP_HEADER_FILE"
     printf 'Authorization: Bearer %s\n' "$(tr -d '[:space:]' < "$KIMI_HOME/server.token")" > "$KAP_HEADER_FILE"
     ```
   - **Attach to a running Desktop or `kimi web` instance first** (so new or updated sessions appear live in the user's open window without manual refresh):
     - Sort `"$KIMI_HOME"/server/instances/*.json` deterministically -- `product == "kimi-code-desktop"` first, then newest `started_at` (do **not** iterate `*.json` in raw ULID filename order, which picks the oldest instance first):
       ```sh
       jq -rs 'map(select((.port // 0) > 0)) | sort_by((if .product == "kimi-code-desktop" then 0 else 1 end), -(.started_at // 0)) | .[] | "\(.pid)\t\(.host)\t\(.port)"' "$KIMI_HOME"/server/instances/*.json
       ```
     - Check `kill -0 "$pid"`, map `host` `"0.0.0.0"` to `"127.0.0.1"` (`"::"` / `"::1"` to `"[::1]"`), and pick the **first** `http://<host>:<port>` where `curl -sf -o /dev/null -H "@$KAP_HEADER_FILE" "${ORIGIN}/api/v1/kap.md"` returns HTTP `200` (skipping older background instances from CLI < `v2.7.0` or Desktop < `v1.4.0`).
   - **Fallback -- start an on-demand server**: if no compatible live instance responds, spawn `kimi web --port 0 --json` in the background, parse `{ origin, token }` from line 1 of `stdout`, rewrite `$KAP_HEADER_FILE` with that token (never echo it into a command), keep that process running until active work finishes, and stop it (`SIGTERM`) afterward -- also when a request fails, the work is abandoned, or you are interrupted. Never leave an on-demand server running.
2. **Fetch the installed version's KAP usage guide and API schemas**:
   - **Current version's workflow, workspace placement & endpoint usage guide**:
     ```sh
     curl -sf -H "@$KAP_HEADER_FILE" "${ORIGIN}/api/v1/kap.md"
     ```
     (Follow its workspace placement rule when creating sessions -- e.g. reusing `$KIMI_CODE_WORKSPACE_ID` or matching `GET /api/v1/workspaces` so new sessions land in the user's active workspace.)
   - **Exact REST endpoint parameters & response schemas (OpenAPI 3.0)**:
     ```sh
     curl -sf -H "@$KAP_HEADER_FILE" "${ORIGIN}/openapi.json"
     ```
     Query specific paths with `jq` (e.g. `jq '.paths | keys'` or `jq '.paths["<path>"]'`) to inspect exact request fields, query parameters, and response schemas for the installed version.
   - **WebSocket event & frame schemas (AsyncAPI 3.1, when subscribing over WS)**:
     ```sh
     curl -sf -H "@$KAP_HEADER_FILE" "${ORIGIN}/asyncapi.json"
     ```
   - When the last request is done -- including after a failure or when you abandon the work -- delete the header file (`rm -f "$KAP_HEADER_FILE"`) and stop any on-demand server you started.
3. **Always clean up -- including when the server never starts or the script is interrupted**:
   - Register the cleanup **before** spawning anything, so an error exit, `SIGINT`/`SIGTERM`, or an abandoned run cannot skip it:
     ```sh
     KAP_PID=""
     cleanup() {
       rm -f "$KAP_HEADER_FILE"
       if [ -n "$KAP_PID" ]; then kill "$KAP_PID" 2>/dev/null || true; fi
     }
     trap cleanup EXIT INT TERM
     ```
   - If `kimi web --port 0 --json` fails to start, exits before printing line 1, or you are interrupted while waiting for it, still run the cleanup: delete `$KAP_HEADER_FILE` and stop the process you spawned. Capture its PID at spawn time instead of relying on parsing `{ origin, token }` first, and never leave a half-started server or a header file behind.
   - The same rule applies when a request fails, the work is abandoned mid-way, or the token in the header file is never used: the header file is deleted and every on-demand server you started is stopped.
