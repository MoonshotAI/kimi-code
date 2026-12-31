---
"@moonshot-ai/kap-server": patch
---

Run UserPromptSubmit before queue admission so PUT /api/v1/sessions/{id}/prompts/{prompt_id} acknowledges only after the hook settles and rejects blocked prompts with the PROMPT_BLOCKED (40303) error envelope without opening a turn, queue entry, or wire record (cancelling during the check returns an unsubmitted receipt); legacy POST /prompts and POST /steer keep returning HTTP 200 blocked items, promoting a queued prompt never reruns the hook, and steer queue states are no longer emitted (the optional wire field stays for compatibility), while historical 1.x blocked turns still replay.
