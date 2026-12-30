# Tower multi-agent collaboration (Experimental)

Tower is an experimental multi-agent collaboration mode. It splits larger development tasks into missions (subtasks) that workers execute asynchronously in parallel within a Git repository, reducing the time spent waiting on sequential work.

Once enabled, the main agent becomes the tower and coordinates these workers. While workers run in the background, you can check progress, ask the tower to relay messages, redirect work or reprioritize, and stop any agent at any time.

For build missions, the tower also arranges independent reviews of each worker's completed changes. Every mission has its own branch and Git worktree. Workers develop and commit in their respective worktrees, while reviewers inspect the corresponding branches read-only. The tower routes messages and completion reports, and merges only branches that pass its checks.

Tower is therefore neither an ordinary subagent call nor an AgentSwarm task. You must enable it explicitly. It persists repository state during collaboration and provides merge checks and cleanup commands. Tower's strengths are **responsiveness** and **parallel development**.

::: warning
In ordinary Tower mode, only the tower coordinator supports Ask When Needed. Workers and reviewers run automatically with Never Ask permissions and do not request approval for individual actions. In handover mode, the coordinator also switches to Never Ask (see Handover mode below).
:::

## When Tower fits

Use Tower when the work can run in parallel and you are comfortable with the extra token consumption and disk usage.

Good candidates include:

- The task can be split into relatively independent missions with clear verification methods, so parallel work reduces waiting time.
- Requirements are still evolving and you expect to provide new input, redirect work, or change priorities frequently.
- You want every fix reviewed carefully, with its own branch and corresponding review.

## Enable Tower

Tower is off by default. Enable the experiment in one of the following ways.

For a persistent setting, add this to `config.toml` (by default, `~/.kimi-code/config.toml` — use `[experimental.cli]` for `kimi` / `kimi web` or `[experimental.desktop]` for the desktop app; see [Config files](../configuration/config-files.md#experimental)):

```toml
[experimental.cli]
tower = true
```

You can also enable **Tower mode** in `/lab` and apply the change for the same effect. To enable it only for the current process, set this environment variable before launch:

```sh
KIMI_CODE_EXPERIMENTAL_TOWER=1 kimi
```

Set the environment variable before launch. If you modify `/lab` or `config.toml` while Kimi Code is running, restart Kimi Code: Tower tools and the worker profile load only at process startup. `/tower` appears in the command list only after the experiment is enabled.

Before starting, check out the local branch that should receive the changes and inspect the worktree:

```sh
cd /path/to/project
git status
```

Tower can merge only into a local branch, not a remote-tracking ref or tag. If the branch passed to `/tower <base-branch>` does not exist, Tower creates it from the current checkout. Using an existing branch with a clean worktree is the safest option.

::: warning
Tower may snapshot uncommitted and untracked files into worker branches; when creating a new base branch, it may also commit those changes to that branch. In a directory that is not yet a Git repository, Tower initialization runs `git init` and creates an initial commit containing the existing files. Check for secrets and large files first.
:::

## Run a workflow

1. **Activate Tower.** In most cases, run `/tower on`. On first initialization, Tower uses the current local branch as the base; on later activations, it reuses the recorded base. This command only enables Tower and sends no objective.

   If HEAD is detached (no branch is checked out), or you need to change the base, run `/tower <base-branch>` instead, for example `/tower feature/my-objective`.

   You can toggle Tower at any time, including in the middle of a session. On models that support dynamic tool loading, the Tower tools arrive through a `<tools_added>` announcement and load with `select_tools` after `/tower on`; on models without dynamic tool loading, tools registered mid-session do not reach the model — create a new session there to use Tower.

2. **Send the development objective.** Enter the task as a normal chat message, for example: "Split the checkout documentation update into independent missions, test each one, and merge only branches that pass independent review." It is best to include how to verify the work and what completion means. Tower initializes `.tower/`, plans missions, and starts workers whose dependencies are satisfied in the background. When a worker finishes or Tower receives an inbox message, Tower resumes automatically, so you do not need to poll repeatedly.

3. **Let the work proceed in the background.** Workers commit changes on their branches. For build missions, Tower assigns independent reviewers; for artifact missions, it presents the deliverables for acceptance. Tower rebases when needed and merges approved missions in dependency order. Handle approval prompts and questions about scope or priority when they appear.

4. **Verify the merged result.** Inspect `git status`, the base branch history, and the final diff, and run the tests or acceptance checks you care about. These checks are only a baseline safeguard and do not replace human acceptance.

5. **Clean up and exit.** After every mission is merged or abandoned, run `/tower teardown` to clean up removable mission worktrees, then `/tower off` to exit Tower. See [Stop, teardown, and restart](#stop-teardown-and-restart) for the differences between these actions.

## Choose a mission kind

Tower supports three mission kinds. Choose according to what the worker may write and what must happen before the mission closes.

- **Build (`kind: "build"`)**: reserves its scope for code changes, requires a committed diff and independent clean review, and performs a real merge.
- **Artifact (`kind: "artifact"`)**: typically for one-off deliverables such as training outputs or industry analysis. Deliverables are committed first, then merged once the user confirms — no independent reviewer required.
- **Survey (`kind: "survey"`)**: treats its scope as informational, remains read-only, and closes with zero diff, no review, and no Git merge.

Use `artifact` when the work reads business inputs but must write deliverables. For example: "Create an artifact mission for the quarterly analysis. Commit `reports/q3/summary.html` and `reports/q3/data.csv`, then show me those files for acceptance."

The worker commits all deliverables inside the reserved scope and marks `reports/q3/summary.html` and `reports/q3/data.csv` as key artifacts; uncommitted files are not accepted or merged. Tower presents the key artifacts and the number of additional committed files, with an optional full manifest when you want more detail. The acceptance authorizes the entire current tip, including changes not shown in the key-artifact list. Requested changes trigger rework, and any new commit or rebase requires fresh acceptance. Acceptance depends on the user's merge intent; the permission mode only determines how Tower handles unclear intent.

## Check status and intervene

You do not need to understand the worker communication protocol to monitor and intervene in Tower.

- **Read the dashboard:** `/tower` or `/tower status` reads the current state directly without triggering a new model request. It shows the base, missions, roster, merge checks, inbox count, concurrency, and recent activity.
- **Redirect work:** while Tower is active, send a normal message to add constraints, change priorities, or request a summary. After Tower relays a message to a worker, the worker sees it on the next step without interrupting the current tool call.
- **Inspect or stop an agent:** open `/tasks` to view background agent progress and output, and stop one if needed. For a worker or reviewer you stop deliberately, Tower does not resume, reassign, or replace it unless you say otherwise.
- **Change the base:** run `/tower <base-branch>` again. Tower re-evaluates existing missions against the new base, and only stale branches need a rebase. The main checkout must be on the recorded base before merging.
- **Provider overload vs. quota exhaustion:** when an inbox wake fails, Tower distinguishes provider-side transient failures from model quota exhaustion, and neither counts toward the consecutive no-progress wake limit. **Provider overload or transient failures** (such as 529 overload, non-quota HTTP 429 rate limits, 5xx errors, or connection timeouts) pause wakes briefly and retry automatically: after the provider's suggested wait time, or with exponential backoff from 1 minute up to 15 minutes. **Model quota exhaustion** retries on a longer schedule: after the provider's suggested wait time, or with exponential backoff from 15 minutes up to 2 hours.

Each workspace can have only one tower coordinator. If another session is already using Tower for this project, the current session cannot enable it. Close Tower in the original session first.

## Handover mode (experimental)

Handover mode adds a bounded delegation window on top of Tower: for an agreed period, the tower coordinator acts as the product decision-maker. It diagnoses the repository from first principles, freezes acceptance criteria and drives TDD, and decides whether to follow your direction hints — instead of stopping to ask you at every choice. You can give directions or give nothing and use defaults.

Handover mode has no separate experiment flag: it only requires the existing `tower` experiment flag and Tower mode to be on.

1. **Start handover and collect the charter once (shift handover on an existing board, zero-input defaults supported).** Run `/tower handover` in the terminal (optionally with initial notes or direction hints). If ordinary Tower is off, it is enabled through the normal Tower-on path first (existing `.tower` missions and branches are preserved), and the terminal notes that any later interaction exits handover while running workers keep running. Only that short command line appears as the user message in the timeline or queue; the detailed collection playbook is injected to the model as a hidden `injection` message by Tower itself. Before asking questions, the main agent reads the live tower state read-only (`tower.status()`, `tower.missions()`, unread inbox, open mission scopes and branch changes, the objective you were already pursuing in this session, `lastHandover`, and `package.json` scripts for baseline `verifyCommands`), then asks the 4 questions in the table below in a single `AskUserQuestion` dialog (items you already stated clearly in your notes are not asked again; **if all four are already stated in notes, no dialog is shown and it starts directly**; pressing Esc cancels collection without starting or changing permissions).
2. **Start directly, take over the live board, and iterate (no second "Confirm handover" dialog).** Right after the 4 answers arrive, the main agent calls `tower.handover.start` directly — no charter confirmation card and no second confirmation question. Code persists the frozen charter (including `verifyCommands`, open-at-start `inheritedMissionIds`, and all pre-handover mission IDs), switches main permission to Never Ask (tools run automatically and `AskUserQuestion` is disabled), and creates `.tower/HANDOVER.md` with the frozen charter, an `Inherited Live Board` snapshot, and a `Final Handoff Summary` section. The main agent replies with a few short lines (started, deadline, Never Ask, default remote-side-effect hold, and one-sentence takeover plan) and takes over the live board first (no cancelling or respawning running workers; answers escalations, routes reviews and merges ready branches), then iterates the first-principles loop below. Delayed/off-peak start does not add a 5th question: state it in `/tower handover` notes (e.g. `/tower handover 23:30 开始`) or in `Other` on the duration question (e.g. `23:00 开始，跑 8 小时`) and it is scheduled.
3. **Code guardrails and two-tier report.** Code enforces the guardrails below during handover; on every exit, code generates the report with zero model calls: **the TUI timeline shows only a compact summary card** (exit reason and restored permission, duration and base commit count, mission status counts, a one-line business conclusion, unfinished items, running agent count and names, deferred remote command and repeated-friction counts, a verification-boundary reminder, and the bold full-report path). **The full report** is saved to `.tower/HANDOVER-REPORT.md` (latest copy) and archived per run under `.tower/handover-reports/<timestamp>-<exitKind>.md` without overwriting earlier runs. In the TUI, once `tower.handover.start` actually succeeds, code also appends a persistent handover-active notice card to the transcript (cancelling collection creates none) and the exit summary card stays in the timeline too. While running, a persistent `handover` chip shows next to `tower` in the bottom footer bar (updated live on start, every exit, and session restore/resume via `getStatus()`). `/status` shows a `Handover` row (`off`, running with remaining minutes and deadline, or `closing`), telling you that any message exits handover. Start notice cards are not replayed across process restarts, while the `handover` footer chip reappears from the restored handover state.
4. **Restore the scene.** Every exit path restores your previous main permission mode and keeps ordinary Tower on; running workers are not killed and ordinary Tower inbox wakes can still coordinate remaining in-flight work.

The 4 contract questions and options (the first option in each row is the default, all allow `Other`):

| Question | Default first option | Other options and rules |
| --- | --- | --- |
| Vision | When open missions or a stated objective already exist: continuing the current objective and in-flight missions | The default vision is synthesized by the main agent as one coherent paragraph considering both together: existing clues (naming real mission titles or your objective) come first, and domain-quality supplement goals derived from domain first principles and concrete examples are woven into the closing goal sentences at the end of the vision (not string-concatenated boilerplate). Only when the board has no open missions and you gave no prior objective does the first option fall back to deriving the meta goal from first principles. Other candidates cover converging near-ready branches, clearing blockers/unread escalations, or extending the current direction; you can also write `Other` (direction hints are non-binding: the main agent may adapt or decline them with a recorded reason). |
| Red lines | Reuse last handover's red lines when a previous run left boundaries/forbidden scopes; otherwise Balanced (may cut old features to ship new ones, no DB schema changes, no push or deploy) | Balanced, Careful, Open, or custom red lines via `Other`; forbidden paths become `forbiddenScopes` (applied to branches started before handover too). Option descriptions and the post-start brief flag collisions with open mission scopes or branch files. |
| Delivery level | Last run's `deliveryLevel` when set, otherwise `demo` (Demo 演示级) | Three enum values: `poc` (PoC 原型级, minimal cost to validate hypotheses with explicitly recorded simplifications, evidence over polish), `demo` (Demo 演示级, coherent demoable/playable main loop with non-critical edges recorded as known limits, balanced cost), and `commercial` (商业产品级, full exception/boundary/concurrency/consistency/regression coverage at highest time and token cost, fewer complete bets over half-baked ones). No level relaxes red lines or test honesty; `Final Handoff Summary` must state actual maturity for that level (PoC never presented as commercially ready). |
| Duration | Last run's duration when it was not 8 hours, otherwise 8 hours (default) | 4, 12, 24 hours, or custom hours via `Other`. |

If a previous handover ran and exited in this workspace, its frozen charter is saved atomically on stop into `lastHandover` in `.tower/comms/state.json` and returned to the main agent via `tower.status().lastHandover` (main-only, no extra tool call). Default-value precedence is **explicit instructions in your current `/tower handover` message > last handover charter > built-in presets**: Q2's first option becomes reusing last red lines (showing last `boundaries` and `forbiddenScopes` and re-checking collisions against today's open missions, passing last `boundaries`/`forbiddenScopes` verbatim on start), `verifyCommands` default to last run's list after checking referenced scripts still exist, delivery level defaults to `lastHandover.deliveryLevel` when present (explicit current-message instructions win), duration defaults to last run's hours when not 8, and Q1 still anchors on the live board while using last `vision`/`directions` for continuity without re-proposing already-merged goals.

`deliveryLevel` is part of the frozen charter, persisted in `state.json` and written to `.tower/HANDOVER.md` Frozen Charter, shown on the start notice and exit report (`交付级预期` row), and injected by code into both full and sparse handover reminders (plus `tower.status().lastHandover.deliveryLevel` for reuse). It governs acceptance depth, reviewer focus, budget/convergence trade-offs (commercial may defer or cleanly abandon unripe bets rather than merging half-baked work), and honest maturity claims in `Final Handoff Summary`. Label-to-enum mapping at start is fixed: 商业产品级 → `commercial`, Demo 演示级 → `demo`, PoC 原型级 → `poc`.

**Delayed / scheduled start (`startAt`)**: does not add a 5th question. Before it starts, a pending schedule is persisted as `scheduledHandover` in `state.json` (separate from active `handover`) and a scheduled notice card is shown. While waiting:

- **Permission and main loop unchanged**: permission stays at the current mode (never switches early to Never Ask), handover reminders and the `handover` footer chip stay off, and the main agent does not run the handover loop early; pre-existing ordinary Tower work continues.
- **Auto-start at `startAt`**: triggered by both a precise `setTimeout` and the reconcile tick, atomically promoting `scheduledHandover` to an active `handover`, switching permission to `auto`, writing a fresh board snapshot and `HANDOVER.md` at start, sending the start notice, and waking the main agent. **Duration `hours` is measured from actual start.** If the process was not running at `startAt` and resumes later than `min(30 minutes, half of duration)` late, the schedule is cancelled with a notice instead of starting at an unintended hour.
- **Cancellation**: **any message you send before start** (or `/tower off`, or main-agent `handover.stop`) cancels the schedule immediately with a notice, so it never starts unexpectedly later. The pending record is persisted, so restarting the session during the wait restores the timer and fires on time.

The main agent keeps rolling diagnosis, acceptance contracts, decisions, and handoff summary sections in `.tower/HANDOVER.md` (alongside the frozen charter and board snapshot) and iterates this loop:

- **Meta goal and domain standard**: cultural work must have culture (coherent narrative, real motives, experience — not labels and slogans), research must follow science (falsifiable, controlled variables, reproducible, no data leakage), and coding must reflect real engineering (state flows, invariants, root causes — not swallowed exceptions and shims). Human-supplied directions become the first focus of diagnosis when given, and pre-handover objectives plus the vision's supplement goals both anchor the meta goal rather than being dropped for an unrelated shiny idea.
- **Diagnose concrete gaps**: list 3–5 specific places where the current repo fails that standard, with file or runtime examples and reasons, not vague adjectives; re-rank priorities alongside remaining inherited work.
- **Freeze acceptance criteria + TDD (for new bets planned during handover)**: pick a gap and write executable tests or fixed-state scenario assertions before implementation code. Run them red against the unimplemented baseline and record the result. Mark acceptance items in `tower.plan` as `{ text, acceptance: true }`. **Inherited pre-handover missions** were planned before the charter, so they do not get backfilled red-first history — keep their context (adjust tasks or scope via `tower.mission` only when justified), require an independent review and a `verifyCommands` run before merging them, and if an inherited branch already touches `forbiddenScopes`, have its worker remove those changes on the branch (or abandon the mission) rather than loosening `forbiddenScopes`.
- **Build and verify independently**: workers implement until green; reviewers check intent and test integrity (weakening or deleting tests, loosened assertions, or empty assertions are P1). The main agent decides how much extra playtesting or external web reference to pull in (reference only, never a spec). If a contract itself is wrong, void that version explicitly and write a new one rather than loosening it in place.
- **Re-diagnose on the new baseline after merging**: update `Decisions`, append to `Handoff Draft`, and refresh `Final Handoff Summary` (business capability shipped per merge with SHA and reviewer verdict, checks actually run, changed or deferred directions, remaining risks) so it is already current if a human message exits early; then re-inspect the current repo and remaining inherited work instead of mechanically checking off a stale list.

Hard guardrails enforced by code:

- **No self-approval or self-rewrite**: build branches cannot use a `tower` self-review and require an independent reviewer. Once the agent calls `tower.handover.stop` (or handover exits on timeout), handover is locked: **the main agent cannot restart it to rewrite the charter or extend the deadline until the human sends a new message**.
- **`AskUserQuestion` disabled during handover**: while handover is active, Tower's own tool hook rejects `AskUserQuestion` directly (even if main permission mode leaves `auto`), so an unattended run does not block on a question dialog. This applies only while handover is active: **any message you send exits handover immediately while ordinary Tower stays on and keeps handling inbox wakes**, restoring your pre-handover permission mode. If that mode is `yolo` (Ask When Needed) or `manual` (Always Ask), later ordinary-Tower turns can still prompt you for risky-action approvals or questions (those are permission/question prompts outside handover, not in-handover `AskUserQuestion`). The exit report and exit notice state the actual permission mode after exit and what it does.
- **Forbidden scopes cannot be bypassed**: the merge gate rejects any branch touching charter `forbiddenScopes`, even if mission `scope` is widened and review is clean.
- **Remote side effects are code-held by default**: during handover, `git push` (non-`--dry-run`), `gh` write subcommands / non-GET or body-bearing `gh api`, and package `publish` are blocked by code for both main and workers (including wrappers like `bash -c` / `eval`) and auto-deduplicated into `.tower/HANDOVER-DEFERRED.md`; local commits and local merges into base still work. Only when you explicitly authorize remote actions in your notes or an `Other` answer does the charter carry `allowExternalSideEffects: true` to turn this hold off. Blocked commands are listed in the exit report's deferred-remote-actions section.
- **Worker field notes (main is read-only)**: workers/reviewers can write dead ends, declined directions, or verified evidence (`dead-end` / `declined` / `evidence`) via `tower.handover.note({ kind, text })` into shared `.tower/HANDOVER-NOTES.md` (exact duplicates skipped, 128 KB cap). Both main and workers read via `tower.handover.notes()`, but **the main sandbox has no `tower.handover.note` method** and must not edit the file — notes are field advice/evidence, not orders. Refusing the same merge gate on the same branch tip 3 times is also counted by code and called out in the refusal and exit report.
- **Acceptance tasks cannot be dropped**: `acceptance: true` tasks cannot be dropped with `task_drop` during handover (`openTasks` gate still requires them done). The main agent can still mark the whole mission `abandoned` to discard an unworthy bet without merging it.
- **Convergence and anti-gaming**: build reviews with `p2` and `merge: "merge"` pass the gate without forced rework (P1 still blocks, and `p2` merge verdicts also require background verification tasks to have finished rather than merging while tests are still running); each branch has a cumulative budget of 5 review rounds for the run (new reviewer names do not reset it, pre-handover reviews do not count). Idle-wake progress is measured by mission status, completed tasks, and branch commit SHAs — editing journal prose does not count — with a 15-minute cooldown after 3 consecutive no-progress idle turns. Provider overload and quota exhaustion still use the existing wake backoffs.
- **Deadline closing and auto-exit**: after the deadline, a 10-minute closing grace blocks new `tower.plan` and new worker spawns (reviewers are still allowed). After grace ends, code exits handover and restores permissions on its periodic reconcile tick (**even while the main agent is mid-turn**; the running turn is not force-aborted and no extra model summary turn is started — code prints the report directly).
- **Known limits**: code **does not enforce a fixed test command suite** — how to verify and playtest is the main agent's choice under its frozen acceptance contracts, with tests and evidence recorded in `.tower/HANDOVER.md` for your review. Only human input in the session that owns the Tower workspace (with Tower active) exits its handover.

On every exit (human message, main-agent `handover.stop`, timeout auto-exit, or `/tower off`), code generates the report with zero model calls and no rewriting of quoted prose. TUI and the model's tool result receive only the **compact summary**; the full report is written to `.tower/HANDOVER-REPORT.md` and archived to `.tower/handover-reports/<timestamp>-<exitKind>.md`. The full report has 10 fixed sections: §1 summary excerpt and §2 business gaps/trade-offs (verbatim `Final Handoff Summary` and top-level `Diagnosis`/`Decisions` items, falling back to Diagnosis/Decisions when unfilled); §3/§4 created vs. inherited open missions (contract-level business title, goal sentence, and task-count/branch/merge-commit/latest-review line — no field names, schemas, or assertions); §5 measured non-merge commits on `base`; §6 **Not done (code-verified open missions and blockers)**; §7 **Verification boundary and unverified claims** (no checks run at exit, declared `verifyCommands` does not prove execution, independent review coverage, and journal `实际运行的验证` quoted as unverified self-report); §8 **Deferred remote actions and repeated merge-gate frictions**; §9 **Live scene and takeover** (running agents, branches, absolute worktree paths, takeover steps, worker field-notes excerpt, and raw record paths); §10 Charter red lines, declared `verifyCommands`, and original vision. Three common exit paths:

- **You send any message**: code immediately exits handover, stops handover wakes, and restores your original permission without confirmation, leaving background workers running. Code prints the structured report right away, then the main agent only adds a short sentence confirming exit (plus at most a couple of sentences on subjective trade-offs) and responds to your message. Simply asking the main agent for progress is such a message, so it exits handover with the code-generated report.
- **The main agent stops early**: it calls `tower.handover.stop` and gives the handoff summary (self-restart stays locked until you speak).
- **Time runs out**: after deadline plus the 10-minute grace, code exits handover, restores permissions, and prints the code-generated report (see the deadline closing rule above).

By default handover blocks remote pushes, `gh` writes, and package publishes via code (queued into `.tower/HANDOVER-DEFERRED.md` for you unless you explicitly authorize `allowExternalSideEffects`), and never opens PRs, deploys, touches staging or production, or stops services or containers it did not start; it also defaults to zero paid external model or image-generation calls unless your red lines explicitly budget them. You can also call `tower.handover.start({ vision, deliveryLevel?, startAt?, allowExternalSideEffects?, boundaries?, directions?, forbiddenScopes?, verifyCommands?, hours? })` and `tower.handover.stop({ reason? })` via `TowerExec` (main agent only).

## Understand merges and rebases

Before merging a mission, Tower confirms that it is complete and that its branch is up to date with the base. A build mission requires a valid clean review and merge approval, usually from an independent reviewer. An artifact mission instead requires tower-recorded acceptance on the exact branch tip; an independent review cannot substitute for it. A survey remains zero-diff and needs no review. Changes must stay within the mission scope, the main checkout must be on the recorded base, and there must be no conflicting uncommitted changes.

For a build or artifact mission, after the base advances, if the worker is idle and the worktree is clean, Tower can rebase the mission branch onto the new base in the corresponding worktree. If there are no conflicts, a build mission's existing clean review binding is preserved; an artifact mission always requires fresh acceptance after the tip moves. If a conflict occurs, the rebase is aborted and the worker resolves it.

Let Tower handle merges and rebases; do not run additional Git integration commands yourself. Do not edit files under `.tower/comms/` directly: status, notifications, and merge checks depend on these records. You can inspect branches and worktrees read-only.

## Stop, teardown, and restart

These actions clean up different things:

| Action | What it does | What remains |
| --- | --- | --- |
| `/tower off` | Exits Tower mode in the current session without stopping background agents or cleaning up files | `.tower/`, mission branches, and worktrees |
| `/tower teardown` | Asks the agent to remove eligible mission worktrees and report the result; worktrees with uncommitted changes or running agents are not removed | Mission branches and `.tower/comms/` audit records; Tower mode stays on |
| Exit Kimi Code or close the session | Stops Tower workers and reviewers; they must be spawned again later | On-disk `.tower/` state, branches, and worktrees |

After Kimi Code restarts, if another session takes over the current project, the previous session's roster entries become inactive, but missions and worktrees are preserved. The new coordinator must spawn workers again. A project cannot have multiple tower coordinators at the same time.

## Mode exclusivity and secondary model

Tower is mutually exclusive with Goal, Plan, and swarm modes. Entering Tower exits Plan or swarm and pauses the active goal; activating a goal or entering Plan or swarm also exits Tower. Tower state remains on disk, and you can return later with `/tower on`.

`TodoList` is unavailable while Tower is active. Entering Tower clears any existing todo list so it does not linger in todo panels or in summaries created by context compaction, and undoing earlier turns keeps it cleared. Exiting Tower restores `TodoList` without bringing back the cleared list.

Without `[secondary_model]`, workers inherit Tower's current model; when a single candidate model is configured, newly spawned workers bind it automatically; when two or more candidates are configured, Tower must name one of the available models for every worker it spawns, following the selection rule, and with `follow_main` it can pass `inherit` to use Tower's current model. Reviewers inherit Tower's current model by default, so the merge-gate review runs on the same model as the tower; a reviewer switches to another model only when an explicit available alias is passed. See [Subagent model pool](../configuration/config-files.md#subagent-model-pool) for configuration details.

You can explicitly choose the model for an individual new spawn in a normal message. For example, assuming `smart/slow` is configured in the pool:

- "Spawn the worker agent-docs with smart/slow."
- "Use smart/slow for the reviewer of feat/build-gemm."

When a pool is configured, the allowed choices are aliases from `[secondary_model.models]`, models expanded from `providers`, and `inherit` (Tower's current model) when `follow_main` is set. Without a pool, any explicit `model` is rejected, including aliases that exist only in `[models]`. The `model` parameter is always present, even for single-entry pools, so a reviewer can explicitly use the pool model.

To control token costs, list a single cheaper model in `[secondary_model.models]` so workers use it automatically, or configure multiple candidates with a `rule` guiding when to use cheaper models; either workers or reviewers can still target a specific pool alias for a single spawn.

## Safety and resource cost

Worktrees isolate writes, but they are not a security sandbox. Workers can read repository content and run tools with your permissions. In Never Ask mode, workers and reviewers do not request your approval for individual actions, but they inherit the parent profile's [`tools` and `disallowedTools`](../customization/agents.md#agent-file-format) restrictions and refuse those tools before execution. A `tools` allowlist always keeps `TowerExec` and the other Tower worker protocol tool names (`TowerComplete`, `TowerSend`, `TowerFinding`, `TowerReview`, `TowerMission`) so workers can coordinate with the tower; `disallowedTools` still applies to them. Tower workers do not have the `Agent` tool and cannot spawn subagents. Mission scopes and merge checks are process constraints, not security boundaries.

Each worker and reviewer has an independent model context and consumes tokens separately. Tower's planning, message routing, recovery, and merge turns also consume tokens. More agents increase pressure on quota, CPU, and disk. Tower caps concurrently running workers and reviewers at a combined total of 256. `/tower status` shows the current numeric budget and running count without starting a model turn. Start with a small number of independent missions and remove finished worktrees to reclaim disk space.

## Next steps

- [Slash commands](../reference/slash-commands.md#modes-run-control) — `/tower` command forms
- [Environment variables](../configuration/env-vars.md#environment-switches) — `KIMI_CODE_EXPERIMENTAL_TOWER` and related runtime switches
- [Agents and Sub-Agents](../customization/agents.md) — simpler delegation for focused subtasks
