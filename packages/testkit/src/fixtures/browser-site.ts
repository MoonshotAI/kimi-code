import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface BrowserSite {
  readonly origin: string;
  readonly saves: number;
  readonly files: readonly string[];
  readonly cancels: number;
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

export async function startBrowserSite(): Promise<BrowserSite> {
  let saves = 0;
  let cancels = 0;
  const files: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (request.method === 'GET' && (path === '/save' || path === '/upload')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(path === '/save' ? SAVE_PAGE : UPLOAD_PAGE);
    } else if (request.method === 'POST' && path === '/save') {
      saves += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/cancel') {
      cancels += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/files') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        try {
          const names: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
      server.closeAllConnections();
    }),
  };
}
