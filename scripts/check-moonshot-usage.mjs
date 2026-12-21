import { randomUUID } from 'node:crypto';

const key = process.env.MOONSHOT_API_KEY;
if (!key) {
  console.error(
    'Set MOONSHOT_API_KEY first. Usage: MOONSHOT_API_KEY=sk-xxx node scripts/check-moonshot-usage.mjs [model ...]',
  );
  process.exit(1);
}
const base = (process.env.MOONSHOT_BASE_URL ?? 'https://api.moonshot.ai/v1').replace(/\/$/, '');
const models = process.argv.slice(2);
if (models.length === 0) models.push('kimi-k3.1-pro');

const rule =
  'Always read the surrounding code before editing, keep changes minimal, match existing naming, run relevant tests, and report exactly what was verified.';
const filler = Array.from({ length: 80 }, (_, i) => `Rule ${i + 1}: ${rule}`).join('\n');

function parseMain(usage) {
  const cached = usage.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens;
  return {
    inputOther: (usage.prompt_tokens ?? 0) - (cached ?? 0),
    output: usage.completion_tokens ?? 0,
    inputCacheRead: cached,
    inputCacheCreation: 0,
  };
}

function parseSimple(usage) {
  const read =
    usage.cached_tokens ??
    usage.prompt_tokens_details?.cached_tokens ??
    usage.prompt_cache_hit_tokens ??
    usage.cache_read_input_tokens;
  const write = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  const cached = (read ?? 0) + write;
  const prompt = usage.prompt_tokens ?? 0;
  return {
    inputOther: cached > prompt ? prompt : prompt - cached,
    output: usage.completion_tokens ?? 0,
    inputCacheRead: read,
    inputCacheCreation: write,
  };
}

async function once(model, nonce) {
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      prompt_cache_key: nonce,
      messages: [
        { role: 'system', content: `Session ${nonce}.\n${filler}` },
        { role: 'user', content: 'Reply with the single word OK.' },
      ],
    }),
  });
  if (!res.ok) return { error: `HTTP ${res.status} ${(await res.text()).slice(0, 200)}` };
  let usage;
  for (const line of (await res.text()).split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const chunk = JSON.parse(data);
      usage = chunk.usage ?? chunk.choices?.[0]?.usage ?? usage;
    } catch {}
  }
  return { usage };
}

for (const model of models) {
  const nonce = randomUUID();
  console.log(`### ${model}`);
  for (const round of [1, 2]) {
    const result = await once(model, nonce);
    if (result.error) {
      console.log(`  #${round} ERROR ${result.error}`);
      break;
    }
    console.log(`  #${round} raw    ${JSON.stringify(result.usage)}`);
    if (result.usage) {
      console.log(`  #${round} main   ${JSON.stringify(parseMain(result.usage))}`);
      console.log(`  #${round} simple ${JSON.stringify(parseSimple(result.usage))}`);
    }
  }
}
