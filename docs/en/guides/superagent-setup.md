# SuperAgent setup (let a coding agent walk you through it)

> This page is a setup script for a coding agent: it takes SuperAgent from "enabled but nothing ever happens" to actually taking work. If you are a person, ask your coding agent to read this page and follow it.
>
> SuperAgent's principle is **take as little human attention as possible, and give as much value as possible**. Setup follows the same rule: one question at a time, each with a recommended answer you can accept with one word.

## How to run the setup

- **Read only this page first** and run the probe below once. Read nothing else until every answer is collected.
- **Ask one question per message** and wait for the answer. Skip a question the probe already answers.
- **Keep each message under 300 words** unless the operator asks for more. Give each question a recommended answer and one sentence on why it matters.
- **Do not execute while asking.** Collect every answer, send one message with the full plan, and execute only after the operator confirms.
- **Never ask for a secret in the chat.** Steps that need the operator's hands (creating an account, signing a CLI in, entering an app secret) go into one message with the exact commands to run in their own terminal.
- **Teach the principle through the questions**, one sentence at a time.

## 1. Probe

Run from the checkout, once, and keep the result to yourself:

```sh
bun --version; git --version; gh --version | head -1
gh api user --jq .login
echo "${KIMI_CODE_EXPERIMENTAL_SUPERAGENT:-unset}"
ls "${KIMI_CODE_HOME:-$HOME/.kimi-code}/superagent" 2>/dev/null
```

- **Operator login:** the `gh api user` result is the recommendation for question 5.
- **Existing state directory:** an earlier setup. Ask whether to continue it and keep its configuration.
- **Missing prerequisites** (a `gh` that is not signed in, for example) become items of the plan, not questions.

## 2. Questions

Ask in the order of the work: where events come from, who may ask for work, then what a ticket does.

**Sources**

1. **Sources.** Local inbox only, or GitHub as well? Add Feishu only if the team works there. [GitHub only, unless the team works in Feishu.]
2. **Repository.** Which `owner/name` repository should the superagent watch?
3. **Agent account.** Which GitHub account posts comments and opens pull requests? [A dedicated account, never the operator's own: everything it writes appears under that name.] Which environment variable holds its token? [`SUPERAGENT_GITHUB_TOKEN`]
4. **Feishu** (if used): which chats, and which users may ask? [Recommend an Encrypt Key as well: without one the webhook verifies only the static verification token, so anyone who learns it can replay or forge events.]

**Authorization**

5. **Who may ask for work?** [Only `<operator login>`: a short list keeps the team's noise low while the operator learns how the agent behaves.]
6. **Accept mode.** Start in `observe`, or go straight to `auto`? [`observe`: it only records what it would have accepted until you review it.]

**Execution**

7. **Working directory.** Is one git worktree of the current project per ticket fine? [Yes; worktrees live under the state directory and branches use the `agent/` prefix.]

Do not ask about values with a good default; list them in the plan instead: branch prefix `agent/`; the two built-in rules `copy` and `bug-report`; `observe` to start; no automatic merge (people merge).

## 3. Plan

Send one message under 300 words: which settings will be written, which accounts and CLIs are needed, what the operator must do, and the defaults. Ask for one confirmation.

## 4. Execute

1. **Operator steps first:** create the agent account and export its token; sign a CLI in when needed. Wait until the operator says it is done, then verify.
2. **Write the configuration** in `~/.kimi-code/config.toml`:
   ```toml
   [experimental]
   superagent = true

   [superagent]
   accept_mode = "observe"
   allowed = ["<operator login>"]

   [superagent.github]
   repo = "owner/name"
   token_env = "SUPERAGENT_GITHUB_TOKEN"
   mention = "@<agent account>"
   ```
   You can also change the policy after the server is up with `PATCH /api/v1/superagent/policy`; once patched, the policy belongs to the API until `POST /policy:reset` hands it back to the configuration.
3. **Restart the server:** the experiment flag is read at startup only, so restart `kimi web` (or `kimi superagent start --daemon`).

## 5. Verify and hand over

`kimi superagent status` exits 0 when the runtime is healthy. **Exit code 3 means setup is still waiting**: the output lists each missing item and the setting that fixes it.

Try it once:

- Local inbox: drop a JSON file into `<inbox_dir>/inbox/` (`actor.id` and `text` are required); a ticket appears on the panel within a minute.
- GitHub: from an account on the allowed list, comment `@<agent account> <request>` on an issue in the repository.

Then give the operator three rules: **start narrow**, **tune for less noise**, and **own what it says**. To read more, start with [SuperAgent mode](./superagent.md).
