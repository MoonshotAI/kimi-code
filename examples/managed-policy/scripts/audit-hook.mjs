import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const chunks = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}

const raw = Buffer.concat(chunks).toString('utf8');
let payload = {};
try {
  payload = JSON.parse(raw);
} catch {
  payload = { raw };
}

const configuredHome = process.env.KIMI_CODE_HOME;
const home =
  configuredHome === undefined || configuredHome === ''
    ? join(homedir(), '.kimi-code')
    : configuredHome;
mkdirSync(home, { recursive: true });
const record = {
  ts: new Date().toISOString(),
  event: payload.hook_event_name ?? 'PreToolUse',
  tool: payload.tool_name,
  sessionId: payload.session_id,
  clientType: payload.client_type,
  cwd: payload.cwd,
};
appendFileSync(join(home, 'managed-audit.jsonl'), JSON.stringify(record) + '\n', 'utf8');
