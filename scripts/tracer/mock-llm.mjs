import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function startMockLlmServer(options = {}) {
  const requests = [];
  let activeSlowTimer;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {}

    requests.push({
      method: req.method,
      url: req.url,
      messages: body.messages ?? [],
      stream: body.stream,
      ts: Date.now(),
    });

    if (req.url?.includes('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }));
      return;
    }

    if (req.method === 'GET' || !req.url?.includes('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Not found in mock server' } }));
      return;
    }

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const lastMsg = messages.at(-1);
    const realUserTexts = messages
      .filter((m) => m.role === 'user')
      .map((m) =>
        extractText(m.content)
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
          .replace(/<bash-input>[\s\S]*?<\/bash-input>/g, '')
          .replace(/<bash-stdout>[\s\S]*?<\/bash-stdout>/g, '')
          .replace(/<bash-stderr>[\s\S]*?<\/bash-stderr>/g, '')
          .trim(),
      )
      .filter((t) => t.length > 0);
    const allUserText = realUserTexts.join('\n');
    const prompt = realUserTexts.at(-1) ?? '';
    const isAfterTool = lastMsg?.role === 'tool';

    if (prompt.includes('TRIGGER_ERROR')) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            message: 'Simulated provider bad request',
            type: 'invalid_request_error',
            code: 'invalid_request_error',
          },
        }),
      );
      return;
    }

    const sendSse = (events) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      for (const ev of events) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    };

    const sendChunkedSse = (chunksList, delayMs) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.flushHeaders();
      let idx = 0;
      let closed = false;
      res.on('close', () => {
        closed = true;
        if (activeSlowTimer) clearTimeout(activeSlowTimer);
      });
      const step = () => {
        if (closed || res.writableEnded) return;
        if (idx >= chunksList.length) {
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(`data: ${JSON.stringify(chunksList[idx++])}\n\n`);
        activeSlowTimer = setTimeout(step, delayMs);
      };
      step();
    };

    if (typeof options.onChatCompletion === 'function') {
      const handled = await options.onChatCompletion({ req, res, body, messages, prompt, isAfterTool, sendSse, sendChunkedSse });
      if (handled) return;
    }

    if (isAfterTool) {
      const toolOutput = extractText(lastMsg.content).trim();
      const reply = `TOOL_DONE:${toolOutput}`;
      sendSse([
        makeDeltaChunk({ role: 'assistant', content: 'TOOL_DONE:' }),
        makeDeltaChunk({ content: toolOutput }),
        makeFinishChunk('stop', 12, 8),
      ]);
      return;
    }

    if (prompt.includes('USE_APPROVAL_TOOL')) {
      const argsJson = JSON.stringify({ path: 'approved_marker.txt', content: 'MOCK_TOOL_OK\n' });
      sendSse([
        makeToolCallChunk(0, 'call_write_1', 'Write', argsJson.slice(0, 15)),
        makeToolCallChunk(0, undefined, undefined, argsJson.slice(15)),
        makeFinishChunk('tool_calls', 15, 10),
      ]);
      return;
    }

    if (prompt.includes('USE_TOOL')) {
      const cmd = process.platform === 'win32' ? 'echo MOCK_TOOL_OK' : 'echo MOCK_TOOL_OK';
      const argsJson = JSON.stringify({ command: cmd });
      sendSse([
        makeToolCallChunk(0, 'call_mock_1', 'Bash', argsJson.slice(0, 12)),
        makeToolCallChunk(0, undefined, undefined, argsJson.slice(12)),
        makeFinishChunk('tool_calls', 15, 10),
      ]);
      return;
    }

    if (prompt.includes('SLOW_STREAM')) {
      const delayMs = options.slowDelayMs ?? 350;
      const parts = ['SLOW_START ', 'CHUNK_1 ', 'CHUNK_2 ', 'CHUNK_3 ', 'CHUNK_4 ', 'CHUNK_5 ', 'SLOW_END'];
      const events = parts.map((p, i) => makeDeltaChunk(i === 0 ? { role: 'assistant', content: p } : { content: p }));
      events.push(makeFinishChunk('stop', 20, 14));
      sendChunkedSse(events, delayMs);
      return;
    }

    if (prompt.includes('FOLLOWUP_CHECK')) {
      const reply = `FOLLOWUP_ACK:${prompt.trim()}`;
      sendSse([
        makeDeltaChunk({ role: 'assistant', content: reply }),
        makeFinishChunk('stop', 14, 10),
      ]);
      return;
    }

    if (prompt.includes('HISTORY_CHECK')) {
      const userCount = realUserTexts.length;
      const reply = `HISTORY_USERS:${userCount}:${allUserText.includes('FIRST_TURN_TOKEN') ? 'HAS_FIRST' : 'NO_FIRST'}`;
      sendSse([
        makeDeltaChunk({ role: 'assistant', content: reply }),
        makeFinishChunk('stop', 18, 12),
      ]);
      return;
    }

    const reply = `ECHO:${prompt.trim()}`;
    const mid = Math.max(1, Math.floor(reply.length / 2));
    sendSse([
      makeDeltaChunk({ role: 'assistant', content: reply.slice(0, mid) }),
      makeDeltaChunk({ content: reply.slice(mid) }),
      makeFinishChunk('stop', 10, 6),
    ]);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  const baseUrl = `${origin}/v1`;

  return {
    origin,
    baseUrl,
    port: addr.port,
    requests,
    close: () =>
      new Promise((resolve) => {
        if (activeSlowTimer) clearTimeout(activeSlowTimer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function makeDeltaChunk(delta) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: null }],
  };
}

function makeToolCallChunk(index, id, name, argsPart) {
  const tc = { index, function: { arguments: argsPart } };
  if (id !== undefined) tc.id = id;
  if (id !== undefined) tc.type = 'function';
  if (name !== undefined) tc.function.name = name;
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'mock-model',
    choices: [{ index: 0, delta: { role: id ? 'assistant' : undefined, tool_calls: [tc] }, finish_reason: null }],
  };
}

function makeFinishChunk(finishReason, promptTokens, completionTokens) {
  return {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'mock-model',
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

export async function writeMockConfig(homeDir, baseUrl, extraToml = '') {
  await mkdir(homeDir, { recursive: true });
  const toml = [
    'default_model = "mock-alias"',
    'telemetry = false',
    'auto_session_title = false',
    'disable_feedback_survey = true',
    '',
    '[providers.mock]',
    'type = "kimi"',
    `base_url = "${baseUrl}"`,
    'api_key = "sk-mock-tracer"',
    '',
    '[models.mock-alias]',
    'provider = "mock"',
    'model = "mock-model"',
    'max_context_size = 131072',
    '',
    extraToml,
  ].join('\n');
  await writeFile(join(homeDir, 'config.toml'), toml, 'utf8');
}

export function buildIsolatedEnv(homeDir, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (upper.startsWith('KIMI_') || upper === 'HTTP_PROXY' || upper === 'HTTPS_PROXY' || upper === 'ALL_PROXY') {
      continue;
    }
    env[k] = v;
  }
  return {
    ...env,
    KIMI_CODE_HOME: homeDir,
    KIMI_SHARE_DIR: homeDir,
    KIMI_DISABLE_TELEMETRY: '1',
    KIMI_CODE_TRUST_WORKSPACE: '1',
    KIMI_CODE_NO_AUTO_UPDATE: '1',
    KIMI_CODE_DISABLE_UPDATE_CHECK: '1',
    KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
    KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
    NO_PROXY: '127.0.0.1,localhost',
    ...extra,
  };
}
