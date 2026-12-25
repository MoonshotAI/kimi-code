import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [repo, out] = process.argv.slice(2).map((path) => resolve(path));
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'zod-contract-'));
const requests = [];
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (body !== '') requests.push(JSON.parse(body));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.end(`${chunk({ role: 'assistant', content: 'done' })}${chunk({}, 'stop')}data: [DONE]\n\n`);
  });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
writeFileSync(join(home, 'config.toml'), `default_model = "m"\n[providers.m]\ntype = "openai"\nbase_url = "http://127.0.0.1:${server.address().port}/v1"\napi_key = "unused"\n[models.m]\nprovider = "m"\nmodel = "m"\nmax_context_size = 200000\n`);
const child = spawn(process.execPath, [join(repo, 'apps/kimi-code/dist/main.mjs'), '-p', 'hi'], {
  cwd: home, stdio: 'inherit', timeout: 90_000,
  env: { ...process.env, HOME: home, KIMI_CODE_HOME: home, KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_DISABLE_TELEMETRY: '1', KIMI_CODE_BASE_URL: 'http://127.0.0.1:9' },
});
await new Promise((done) => child.on('close', done));
server.close();
const tools = requests.find((request) => request.tools !== undefined)?.tools;
if (tools === undefined) throw new Error('No request carried tools');
writeFileSync(join(out, 'tools.json'), JSON.stringify(tools, null, 2));
console.log(`RESULT ${tools.length} tools`);
