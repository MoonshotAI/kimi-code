const net = require('node:net');
const fs = require('node:fs');
const { execFileSync, spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const E = '/tmp/ssh-e2e';
const BeforeBridge = require(E + '/before/client.cjs').SshKapBridge;
const AfterBridge = require(E + '/after/client.cjs').SshKapBridge;
const expandedCp = process.argv[2];
let oneWayMs = 0;
const proxy = net.createServer((client) => {
  const up = net.createConnection({ host: '127.0.0.2', port: 22 });
  const c2sQ = [], s2cQ = [];
  const timer = setInterval(() => {
    const now = performance.now();
    while (c2sQ.length && now >= c2sQ[0].at) { const it = c2sQ.shift(); if (!up.destroyed) up.write(it.data); }
    while (s2cQ.length && now >= s2cQ[0].at) { const it = s2cQ.shift(); if (!client.destroyed) client.write(it.data); }
  }, 0.5);
  timer.unref();
  client.on('data', (d) => c2sQ.push({ data: d, at: performance.now() + oneWayMs }));
  up.on('data', (d) => s2cQ.push({ data: d, at: performance.now() + oneWayMs }));
  client.on('close', () => { clearInterval(timer); up.destroy(); });
  up.on('close', () => { clearInterval(timer); client.destroy(); });
  client.on('error', () => up.destroy());
  up.on('error', () => client.destroy());
});
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const median = (a) => { const s = [...a].sort((x,y)=>x-y); return s[Math.floor(s.length/2)]; };
const minMax = (a) => [+Math.min(...a).toFixed(1), +Math.max(...a).toFixed(1)];
function entry(ver, host = 'root@127.0.0.1') { return { host, identityFile: E + '/client_key', remoteBin: E + '/' + ver + '/home/.kimi-code/bin/kimi' }; }
function makeBridge(ver) { return new (ver === 'before' ? BeforeBridge : AfterBridge)(entry(ver), { env: process.env }); }
async function killDaemon(ver) {
  try { execFileSync('pkill', ['-f', 'remote-' + ver + '/remote-cli.cjs server']); } catch {}
  for (let i = 0; i < 40; i++) {
    let alive = false;
    try { execFileSync('pgrep', ['-f', 'remote-' + ver + '/remote-cli.cjs server']); alive = true; } catch {}
    if (!alive) break;
    await sleep(50);
  }
  try { fs.rmSync(E + '/' + ver + '/home/.kimi-code/server/daemon.sock', { force: true }); } catch {}
}
async function closeMux(ver) {
  if (ver !== 'after') return;
  try { execFileSync('ssh', ['-o', 'ControlPath=' + expandedCp, '-O', 'exit', 'root@127.0.0.1'], { stdio: 'ignore', timeout: 5000 }); } catch {}
}
function authCountFrom(offset) {
  const text = fs.readFileSync(E + '/sshd.log', 'utf8');
  const slice = text.slice(offset);
  return (slice.match(/Accepted publickey/g) || []).length;
}
function logOffset() { return fs.statSync(E + '/sshd.log').size; }
async function verifyRpc(session) {
  const res = await session.request({ method: 'GET', path: '/api/v1/healthz', headers: {}, timeoutMs: 10000 });
  if (res.status !== 200 || !res.body.toString('utf8').includes('"ok":true')) throw new Error('bad healthz: ' + res.status + ' ' + res.body.toString());
}
async function sampleConnect(ver) {
  const b = makeBridge(ver);
  try {
    const t0 = performance.now();
    const s = await b.connect();
    const ms = performance.now() - t0;
    await verifyRpc(s);
    return ms;
  } finally { b.dispose(); }
}
async function sampleSaveFlow(ver) {
  const offset = logOffset();
  const b1 = makeBridge(ver);
  let b2;
  try {
    const t0 = performance.now();
    await b1.probe();
    b1.dispose();
    b2 = makeBridge(ver);
    const s = await b2.connect();
    const ms = performance.now() - t0;
    await verifyRpc(s);
    const auths = authCountFrom(offset);
    return { ms, auths };
  } finally { b1.dispose(); if (b2) b2.dispose(); }
}
async function main() {
  await new Promise(r => proxy.listen(22, '127.0.0.1', r));
  const results = { meta: { node: process.version, ssh: 'OpenSSH_9.2p1', hostCpu: execFileSync('nproc').toString().trim(), interleaved: true, warmupDiscarded: true }, rtts: {} };
  for (const ow of [10, 25, 50]) {
    oneWayMs = ow;
    const rtt = ow * 2;
    // warm up daemons and discard
    for (const v of ['before', 'after']) { await killDaemon(v); await closeMux(v); await sampleConnect(v); await sampleConnect(v); }
    const warm = { before: [], after: [] };
    for (let i = 0; i < 7; i++) {
      const order = i % 2 === 0 ? ['before', 'after'] : ['after', 'before'];
      for (const v of order) warm[v].push(await sampleConnect(v));
    }
    const cold = { before: [], after: [] };
    for (let i = 0; i < 5; i++) {
      const order = i % 2 === 0 ? ['before', 'after'] : ['after', 'before'];
      for (const v of order) { await killDaemon(v); await closeMux(v); await sleep(100); cold[v].push(await sampleConnect(v)); }
    }
    const save = { before: [], after: [], beforeAuths: [], afterAuths: [] };
    for (let i = 0; i < 5; i++) {
      const order = i % 2 === 0 ? ['before', 'after'] : ['after', 'before'];
      for (const v of order) {
        await killDaemon(v); await closeMux(v); await sleep(100);
        const r = await sampleSaveFlow(v);
        save[v].push(r.ms);
        save[v + 'Auths'].push(r.auths);
      }
    }
    results.rtts['rtt_' + rtt] = {
      warm: { beforeMed: +median(warm.before).toFixed(1), afterMed: +median(afterMedFix(warm.after)).toFixed(1), beforeRange: minMax(warm.before), afterRange: minMax(warm.after) },
      cold: { beforeMed: +median(cold.before).toFixed(1), afterMed: +median(cold.after).toFixed(1), beforeRange: minMax(cold.before), afterRange: minMax(cold.after) },
      save: { beforeMed: +median(save.before).toFixed(1), afterMed: +median(save.after).toFixed(1), beforeRange: minMax(save.before), afterRange: minMax(save.after), beforeAuths: save.beforeAuths, afterAuths: save.afterAuths },
    };
    fs.writeFileSync(E + '/ab-results.json', JSON.stringify(results, null, 2));
    console.log('done rtt ' + rtt + ' ' + JSON.stringify(results.rtts['rtt_' + rtt]));
  }
  for (const v of ['before', 'after']) { await killDaemon(v); await closeMux(v); }
  proxy.close();
  console.log('AB DONE');
  process.exit(0);
}
function afterMedFix(a) { return a; }
main().catch(e => { fs.writeFileSync(E + '/ab-error.txt', String(e.stack || e)); process.exit(1); });