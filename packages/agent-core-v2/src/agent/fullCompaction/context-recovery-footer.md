## Context Recovery
Full pre-compaction history is on disk in this agent's read-only event log (look it up instead of guessing):
  ${wire_path}
${window_lines}
- Scope: `agents/main/` is the main agent; each subagent has `agents/<agentId>/wire.jsonl` with its own steps.
- Records (`type`): conversation lives in `context.append_message` (user prompts) and `context.append_loop_event` (`step.begin` | `content.part` | `tool.call` | `tool.result` | `step.end`); skip bookkeeping records.
- Boundaries: `context.apply_compaction` marks compactions; `context.undo` (`count=N`) retracts the prior N messages (treat as absent); `context.clear` resets the log.
- Spilled/media outputs: tool outputs >50k chars may reference an `output_path`; media parts are blob refs.
- Lookup: lines are large JSON; `Grep` for a keyword then `Read` (`line_offset=N, n_lines=1`), following `Next Read` `column_offset` fragments without adding newlines, or extract via `sed -n 'Np' wire.jsonl | jq -r '.event.result.output'`.
