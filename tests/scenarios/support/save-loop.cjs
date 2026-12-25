const { fork } = require('node:child_process');
const fs = require('node:fs');
const { join } = require('node:path');
if (process.argv[2] === 'read') {
  const [, , , file, every] = process.argv;
  let reads = 0;
  setInterval(() => { try { fs.readFileSync(file, 'utf8'); reads += 1; } catch {} }, Number(every));
  process.on('message', () => { process.send(reads, () => process.exit(0)); });
  return;
}
const [, , dir, label] = process.argv;
fs.mkdirSync(dir, { recursive: true });
const target = join(dir, 'kimi-code.json');
const body = JSON.stringify({ access_token: 'a'.repeat(900), refresh_token: 'b'.repeat(900), expires_at: 1 }, null, 2);
async function round(name, readers, every, ms) {
  const kids = Array.from({ length: readers }, () => fork(__filename, ['read', target, String(every)]));
  await new Promise((r) => setTimeout(r, 1000));
  const errors = {};
  let saves = 0;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const tmp = `${target}.tmp.${process.pid}.${saves}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeSync(fd, body);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    saves += 1;
    try { fs.renameSync(tmp, target); } catch (e) { errors[e.code] = (errors[e.code] ?? 0) + 1; fs.rmSync(tmp, { force: true }); }
    if (saves % 20 === 0) await new Promise((r) => setImmediate(r));
  }
  const reads = await Promise.all(kids.map((kid) => new Promise((r) => { kid.once('message', r); kid.send('stop'); })));
  console.log(`PROBE save ${label} ${name} saves=${saves} errors=${JSON.stringify(errors)} reads=${reads.reduce((a, b) => a + b, 0)}`);
}
(async () => {
  await round('no-reader', 0, 0, 20000);
  await round('one-reader-1s', 1, 1000, 10000);
  await round('three-readers-50ms', 3, 50, 15000);
})();
