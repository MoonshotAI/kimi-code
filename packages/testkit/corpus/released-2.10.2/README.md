# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.10.2 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.10.2 --interactive-tools` installed the package without install scripts and drove its dist/main.mjs in an `old-workspace` workspace with a temporary HOME, a separate KIMI_CODE_HOME, TZ=UTC and a loopback testkit provider and a loopback HTML server, running user prompts through its KAP server on the same session:

- Prompt 1 "Run a background smoke task and wait for it." -> The background task finished. (background Bash sleep 30 stopped with TaskStop, background Bash printing legacy-task-payload-4242 with disable_timeout, WaitFor with timeout 30 and task_id, TaskOutput with task_id only, TaskList)
- Prompt 2 "Run a command that needs manual approval." -> The manually approved command finished. (sent with permissionMode manual and approved through /interactions; Bash with timeout 30)
- Prompt 3 "Update notes, track todos and load the project skill." -> Notes, todos and skill updated. (Write, Read, Edit on notes.txt, Grep, Glob, TodoList, Skill compat-skill from .agents/skills, CronCreate followed by CronDelete so no scheduled job remains)
- Between prompts the writer set plan_mode through POST /profile and ran "Draft a short plan and exit plan mode." -> The plan review finished. (plan Write and ExitPlanMode approved through /interactions), then restored plan_mode false and permission_mode yolo.
- Last prompt "Read the media file and check the workspace." -> The media and workspace checks are done. (ReadMediaFile pixel.png with full_resolution true, foreground Bash ls with timeout 45 and disable_timeout false, FetchURL on the loopback HTML server, Agent subagent, AskUserQuestion answered through /interactions, GetGoal).

The writer ran its KAP server with image_in capability so media tools were available, used /interactions to answer every approval and question without leaving pending prompts, set the session title via POST /profile, and kept no background command or cron job running at shutdown. expected/last-sent.json and expected/first-sent.json record the model context of the last main request as @moonshot-ai/kimi-code@2.10.2 sent it, and expected/turns.json holds the turns its KAP server returned.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
