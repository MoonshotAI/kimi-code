import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { TestkitError, WaitTimeoutError } from '#/errors';
import { waitForEvent } from '#/fixtures/wait';

export interface BrowserSite {
  readonly origin: string;
  readonly interruptedArchiveBytes: number | undefined;
  waitForArchiveInterruption(): Promise<number>;
  readonly saves: number;
  readonly files: readonly string[];
  readonly cancels: number;
  readonly decisions: readonly string[];
  readonly feedback: number;
  readonly shown: readonly string[];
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
  const files = Array.from(input.files);
  if (location.search === '?digest' && files.length === 1) {
    const hash = await crypto.subtle.digest('SHA-256', await files[0].arrayBuffer());
    const output = document.createElement('output');
    output.textContent = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    document.body.append(output);
    input.value = '';
  }
  await fetch('/files', { method: 'POST', body: JSON.stringify(files.map(file => file.name)) });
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

const PLACES_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Store finder</title>
<h1>Store finder</h1>
<button type="button" id="locate">Share location</button>
<button type="button" id="screen">Share screen</button>
<button type="button" id="print">Print the list</button>
<script>const report = (decision) => fetch('/decision', { method: 'POST', body: decision });
document.getElementById('locate').addEventListener('click', () => {
  navigator.geolocation.getCurrentPosition(() => report('Location shared'), (error) => report('Location error ' + error.code));
});
document.getElementById('screen').addEventListener('click', () => {
  navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => report('Screen shared'), (error) => report('Screen sharing failed: ' + error.name));
});
document.getElementById('print').addEventListener('click', () => {
  window.print();
  report('Print returned');
});
</script></html>`;

const PROBE_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Permission probe</title>
<h1>Permission probe</h1>
<button type="button" id="store">Store site data</button>
<button type="button" id="ask">Ask for permissions</button>
<script>const report = (decision) => fetch('/decision', { method: 'POST', body: decision });
navigator.permissions.query({ name: 'geolocation' }).then((location) => report(
  'notifications ' + Notification.permission + ', location ' + location.state + ', cookie "' + document.cookie + '", stored ' + localStorage.getItem('draft'),
));
document.getElementById('store').addEventListener('click', () => {
  document.cookie = 'crew=seven; max-age=3600; path=/';
  localStorage.setItem('draft', 'centrifuge seal');
  report('Site data stored');
});
document.getElementById('ask').addEventListener('click', async () => {
  const notifications = await Notification.requestPermission();
  navigator.geolocation.getCurrentPosition(
    () => report('asked: notifications ' + notifications + ', location shared'),
    (error) => report('asked: notifications ' + notifications + ', location error ' + error.code),
  );
});
</script></html>`;

const MEMBERS_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Members only</title><h1>401 Members only</h1></html>`;

const DOWNLOADS_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Reports</title>
<h1>Reports</h1><a href="/receipt.csv">Download receipt</a><a href="/archive.bin">Download archive</a></html>`;

const PAGES: Readonly<Record<string, string>> = {
  '/save': SAVE_PAGE, '/upload': UPLOAD_PAGE, '/desk': DESK_PAGE, '/editor': EDITOR_PAGE, '/next': NEXT_PAGE, '/form': FORM_PAGE,
  '/places': PLACES_PAGE, '/probe': PROBE_PAGE,
  '/reports': DOWNLOADS_PAGE,
};

const SHOWN = `<script>addEventListener('pageshow', () => navigator.sendBeacon('/shown', document.title));</script>`;

function html(response: ServerResponse, status: number, page: string, headers: Readonly<Record<string, string>> = {}): void {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
  response.end(page.replace('</html>', `${SHOWN}</html>`));
}

function readBody(request: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

const ARCHIVE_PHASE_MS = 5_000;
const ARCHIVE_TOTAL_MS = 10_000;

interface ArchiveTransfer {
  readonly requestNumber: number;
  readonly requestedAt: number;
  bytes: number;
  lastChunkAt?: number;
  interruptedAt?: number;
}

function streamArchive(response: ServerResponse, transfer: ArchiveTransfer, onLastChunk: () => void): void {
  response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="archive.bin"' });
  const chunk = Buffer.alloc(1_024 ** 2, 65);
  const size = 101 * chunk.length;
  function writeMore(): void {
    while (!response.destroyed && transfer.bytes < size) {
      transfer.bytes += chunk.length;
      if (transfer.bytes === size) {
        transfer.lastChunkAt = performance.now();
        onLastChunk();
      }
      if (!response.write(chunk)) {
        response.once('drain', writeMore);
        return;
      }
    }
  }
  writeMore();
}

export async function startBrowserSite(): Promise<BrowserSite> {
  let archive: ArchiveTransfer | undefined;
  const archiveWaiters = new Set<() => void>();
  function archiveChanged(): void {
    for (const notify of archiveWaiters) notify();
  }
  let saves = 0;
  let cancels = 0;
  let feedback = 0;
  const files: string[] = [];
  const decisions: string[] = [];
  const shown: string[] = [];
  const waiting: ServerResponse[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const page = request.method === 'GET' ? PAGES[path] : undefined;
    if (request.method === 'GET' && path === '/members') {
      html(response, 401, MEMBERS_PAGE, { 'www-authenticate': 'Basic realm="Members"' });
    } else if (page !== undefined) {
      html(response, 200, page);
    } else if (request.method === 'GET' && path === '/receipt.csv') {
      response.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="receipt.csv"' });
      response.end('batch,items\nDecember,17\n');
    } else if (request.method === 'GET' && path === '/archive.bin') {
      const transfer: ArchiveTransfer = { requestNumber: (archive?.requestNumber ?? 0) + 1, requestedAt: performance.now(), bytes: 0 };
      archive = transfer;
      archiveChanged();
      response.once('close', () => {
        if (!server.listening || response.writableEnded || archive !== transfer) return;
        transfer.interruptedAt = performance.now();
        archiveChanged();
      });
      streamArchive(response, transfer, archiveChanged);
    } else if (request.method === 'POST' && path === '/shown') {
      void readBody(request).then((title) => {
        shown.push(title);
        response.writeHead(204).end();
      });
    } else if (request.method === 'POST' && path === '/save') {
      saves += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/cancel') {
      cancels += 1;
      response.writeHead(204).end();
    } else if (request.method === 'POST' && path === '/feedback') {
      feedback += 1;
      html(response, 200, SENT_PAGE);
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
    get interruptedArchiveBytes() { return archive?.interruptedAt === undefined ? undefined : archive.bytes; },
    async waitForArchiveInterruption() {
      const start = performance.now();
      const requestDeadline = start + ARCHIVE_PHASE_MS;
      const totalDeadline = start + ARCHIVE_TOTAL_MS;
      for (;;) {
        if (!server.listening) throw new TestkitError('Browser site closed before the client interrupted /archive.bin');
        const transfer = archive;
        if (transfer !== undefined && transfer.requestNumber !== 1) throw new TestkitError('Expected a single /archive.bin request');
        if (transfer !== undefined && transfer.requestedAt > requestDeadline) throw new WaitTimeoutError('The /archive.bin request arrived too late');

        let deadline = requestDeadline;
        if (transfer !== undefined) {
          deadline = transfer.lastChunkAt === undefined
            ? totalDeadline
            : Math.min(totalDeadline, Math.max(start, transfer.lastChunkAt) + ARCHIVE_PHASE_MS);
          if (transfer.interruptedAt !== undefined && transfer.interruptedAt <= deadline) return transfer.bytes;
        }

        const describe = () => {
          if (transfer === undefined) return 'the browser to request /archive.bin';
          const event = transfer.lastChunkAt === undefined ? 'the last chunk of' : 'the browser to disconnect from';
          return `${event} /archive.bin (wrote ${transfer.bytes} bytes)`;
        };
        const timeoutMs = Math.ceil(deadline - performance.now());
        if (timeoutMs <= 0) throw new WaitTimeoutError(`Timed out waiting for ${describe()}`);
        await waitForEvent<void>((notify) => {
          archiveWaiters.add(notify);
          return () => { archiveWaiters.delete(notify); };
        }, { timeoutMs, describe });
      }
    },
    get files() { return [...files]; },
    get cancels() { return cancels; },
    get decisions() { return [...decisions]; },
    get feedback() { return feedback; },
    get shown() { return [...shown]; },
    get waiting() { return waiting.length; },
    release() {
      for (const response of waiting.splice(0)) response.writeHead(204).end();
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error === undefined ? resolve() : reject(error));
      archiveChanged();
      server.closeAllConnections();
    }),
  };
}
