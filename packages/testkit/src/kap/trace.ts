import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { KapFrame } from '#/kap/frames';
import type { KapExchange } from '#/kap/rest';

interface TraceEvent {
  readonly at: string;
  readonly direction: 'request' | 'response' | 'socket' | 'sent' | 'received';
  readonly label: string;
  readonly detail?: unknown;
}

const visible = new Set(['type', 'status', 'code', 'activity', 'outcome', 'kind', 'change', 'compacting', 'accepted_as', 'request_id', 'session_id', 'turn_id', 'prompt_id', 'agent_id']);

function summary(value: unknown): unknown {
  if (value instanceof FormData) return { multipart: [...value.keys()] };
  if (!value || typeof value !== 'object') return undefined;
  const entries = Object.entries(value);
  const fields = entries.map(([key]) => key);
  const properties = entries.filter(([key, item]) => visible.has(key) && ['boolean', 'string', 'number'].includes(typeof item));
  return { fields, ...Object.fromEntries(properties) };
}

export class KapTrace {
  private readonly pending: Promise<TraceEvent>[] = [];

  constructor(readonly name: string, private readonly outcome?: () => string | undefined) {}

  request(method: string, path: string, body: unknown): void {
    this.add('request', method + ' ' + path, summary(body));
  }

  response(exchange: Promise<KapExchange>): void {
    const at = new Date().toISOString();
    this.pending.push(exchange.then(({ status, method, path, body }) => {
      let detail: unknown;
      if (body) {
        try {
          const envelope = JSON.parse(body) as { data?: unknown };
          detail = { envelope: summary(envelope), data: summary(envelope?.data) };
        } catch {
          detail = 'invalid JSON';
        }
      }
      return { at, direction: 'response', label: 'HTTP ' + String(status) + ' ' + method + ' ' + path, detail };
    }));
  }

  failed(method: string, path: string): void {
    this.add('response', method + ' ' + path + ' failed');
  }

  socket(event: 'connecting' | 'open' | 'closed' | 'failed'): void {
    this.add('socket', 'WS ' + event);
  }

  frame(direction: 'sent' | 'received', frame: KapFrame): void {
    this.add(direction, frame.type, summary(frame));
  }

  async result() {
    return { name: this.name, outcome: this.outcome?.(), events: await Promise.all(this.pending) };
  }

  private add(direction: TraceEvent['direction'], label: string, detail?: unknown): void {
    this.pending.push(Promise.resolve({ at: new Date().toISOString(), direction, label, detail }));
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function writeKapReport(parent: string, traces: readonly KapTrace[]): Promise<string> {
  const cases = await Promise.all(traces.map(trace => trace.result()));
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'run-'));
  const sections = cases.map(({ name, outcome, events }) => {
    const rows = events.map(event => {
      const label = escapeHtml(event.label);
      const detail = escapeHtml(JSON.stringify(event.detail ?? {}, null, 2));
      return `<tr><td>${event.at}</td><td>${event.direction}</td><td>${label}</td><td><pre>${detail}</pre></td></tr>`;
    });
    return `<h2>${escapeHtml(name)} ${escapeHtml(outcome ?? '')}</h2><table><thead><tr><th>UTC</th><th>Direction</th><th>Event</th><th>Fields</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  });
  const html = `<!doctype html><meta charset="utf-8"><title>KAP cases</title>
<style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}td,th{vertical-align:top;text-align:left;border-bottom:1px solid #bbb;padding:.5rem}pre{white-space:pre-wrap;margin:0}</style>
<h1>KAP cases</h1>${sections.join('')}`;
  await Promise.all([
    writeFile(join(dir, 'cases.json'), JSON.stringify(cases, null, 2) + '\n'),
    writeFile(join(dir, 'index.html'), html),
  ]);
  return join(dir, 'index.html');
}
