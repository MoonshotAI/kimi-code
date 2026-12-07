import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface BrowserSite {
  readonly origin: string;
  readonly saves: number;
  readonly files: readonly string[];
  readonly cancels: number;
  readonly decisions: readonly string[];
  readonly feedback: number;
  readonly waiting: number;
  release(): void;
  close(): Promise<void>;
}

const SAVE_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Save receipt</title>
<h1>Save receipt</h1><p>Save sends the receipt to the server.</p><button type="button">Save</button>
<script>document.querySelector('button').addEventListener('click', async () => {
  await fetch('/save', { method: 'POST' });
});</script></html>`;

const UPLOAD_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Upload receipt</title>
<h1>Upload receipt</h1><label>Receipt <input type="file"></label>
<script>const input = document.querySelector('input');
input.addEventListener('change', async () => {
  await fetch('/files', { method: 'POST', body: JSON.stringify(Array.from(input.files, file => file.name)) });
});
input.addEventListener('cancel', async () => { await fetch('/cancel', { method: 'POST' }); });
</script></html>`;

const DESK_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Draft desk</title>
<h1>Draft desk</h1>
<button type="button" id="delete">Delete draft</button>
<button type="button" id="status">Show status</button>
<button type="button" id="sync">Sync in the background</button>
<p id="result">No decision yet</p>
<script>const result = document.getElementById('result');
const report = (decision) => {
  result.textContent = decision;
  return fetch('/decision', { method: 'POST', body: decision });
};
document.getElementById('delete').addEventListener('click', () => report(confirm('Delete the draft?') ? 'Draft deleted' : 'Draft kept'));
document.getElementById('status').addEventListener('click', () => {
  alert('Everything is up to date');
  report('Status acknowledged');
});
document.getElementById('sync').addEventListener('click', async () => {
  result.textContent = 'Syncing';
  await fetch('/later', { method: 'POST' });
  alert('Sync finished');
  report('Sync acknowledged');
});
</script></html>`;

const EDITOR_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Draft editor</title>
<h1>Draft editor</h1><label>Draft <textarea></textarea></label>
<script>window.addEventListener('beforeunload', (event) => {
  if (document.querySelector('textarea').value !== '') event.preventDefault();
});</script></html>`;

const NEXT_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Next page</title><h1>Next page</h1></html>`;

const FORM_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Feedback form</title>
<h1>Feedback form</h1>
<form method="post" action="/feedback"><label>Comment <input name="comment"></label><button type="submit">Send feedback</button></form>
<script>window.addEventListener('beforeunload', (event) => {
  if (document.querySelector('input').value !== '') event.preventDefault();
});</script></html>`;

const SENT_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Feedback sent</title><h1>Feedback sent</h1></html>`;

const PAGES: Readonly<Record<string, string>> = {
  '/save': SAVE_PAGE, '/upload': UPLOAD_PAGE, '/desk': DESK_PAGE, '/editor': EDITOR_PAGE, '/next': NEXT_PAGE, '/form': FORM_PAGE,
};

function readBody(request: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

export async function startBrowserSite(): Promise<BrowserSite> {
  let saves = 0;
  let cancels = 0;
  let feedback = 0;
  const files: string[] = [];
  const decisions: string[] = [];
  const waiting: ServerResponse[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const page = request.method === 'GET' ? PAGES[path] : undefined;
    if (page !== undefined) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(page);
    } else if (request.method === 'POST' && path === '/save') {
      saves += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/cancel') {
      cancels += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/feedback') {
      feedback += 1;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(SENT_PAGE);
    } else if (request.method === 'POST' && path === '/later') {
      waiting.push(response);
    } else if (request.method === 'POST' && path === '/decision') {
      void readBody(request).then((decision) => {
        decisions.push(decision);
        response.writeHead(204).end();
      });
    } else if (request.method === 'POST' && path === '/files') {
      void readBody(request).then((body) => {
        try {
          const names: unknown = JSON.parse(body);
          if (!Array.isArray(names) || !names.every((name): name is string => typeof name === 'string')) throw new Error('Expected file names');
          files.push(...names);
          response.writeHead(204).end();
        } catch {
          response.writeHead(400).end('Expected a JSON array of file names');
        }
      });
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    get saves() { return saves; },
    get files() { return [...files]; },
    get cancels() { return cancels; },
    get decisions() { return [...decisions]; },
    get feedback() { return feedback; },
    get waiting() { return waiting.length; },
    release() {
      for (const response of waiting.splice(0)) response.writeHead(204).end();
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
      server.closeAllConnections();
    }),
  };
}
