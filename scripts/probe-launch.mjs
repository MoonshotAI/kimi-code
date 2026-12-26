import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const work = process.argv[2];
const repo = process.env.GITHUB_REPOSITORY;
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

function start(way, executable, home, directory) {
  const env = { ...process.env, KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: '1', KIMI_DESKTOP_NO_SHELL_ENV: '1' };
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE']) delete env[name];
  if (way === 'pipe') {
    const child = spawn(executable, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.resume();
    child.stderr.resume();
    return;
  }
  const script = join(directory, 'launch.vbs');
  writeFileSync(script, 'CreateObject("WScript.Shell").Run """" & WScript.Arguments(0) & """", 1, False\r\n');
  execFileSync('wscript.exe', ['//B', '//Nologo', script, executable], { env });
}

for (const version of ['1.9.0-canary.20261224185049-1b73a93', '1.9.0-canary.20261224082645-23f733c']) {
  const root = join(work, version.slice(-7));
  const app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  execFileSync('gh', ['release', 'download', `kimi-code-desktop@${version}`, '--pattern', '*-win-x64.exe', '--dir', join(root, 'download'), '--repo', repo]);
  execFileSync(join(root, 'download', readdirSync(join(root, 'download'))[0]), ['/S', `/D=${app}`], { windowsVerbatimArguments: true });
  const name = readdirSync(app).find((entry) => /\.exe$/i.test(entry) && !/^uninstall/i.test(entry));
  for (const way of ['pipe', 'wscript', 'wscript', 'wscript', 'pipe']) {
    const home = join(root, 'home');
    rmSync(home, { recursive: true, force: true });
    const since = new Date().toISOString();
    start(way, join(app, name), home, root);
    let steps = [];
    let running = true;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await delay(500);
      const log = read(join(home, 'logs', 'kimi-code-desktop.log'));
      steps = Array.from(log.matchAll(/\[m(\d+)\] \[startup\] (\S+) at=(\S+)/g), (match) => ({ pid: Number(match[1]), step: match[2], at: match[3] }));
      if (steps.length > 0) {
        try { process.kill(steps[0].pid, 0); } catch { running = false; }
      }
      if (!running || steps.some(({ step }) => step === 'ui-ready')) break;
    }
    await delay(3000);
    const events = spawnSync('powershell', ['-NoProfile', '-Command', `Get-WinEvent -FilterHashtable @{LogName='Application'; ProviderName='Application Error'; StartTime=[datetime]'${since}'} -ErrorAction SilentlyContinue | ForEach-Object { $_.Message.Split([char]10)[0..4] -join ' | ' }`], { encoding: 'utf8' }).stdout.trim();
    console.log(`RESULT ${version.slice(-7)} ${way}: ${steps.some(({ step }) => step === 'ui-ready') ? 'ui-ready' : 'NOT ready'}, ${running ? 'running' : 'exited'}, last step ${steps.at(-1)?.step ?? 'none'} at ${steps.at(-1)?.at ?? '-'}, crash events: ${events || 'none'}`);
    spawnSync('taskkill', ['/IM', name, '/T', '/F'], { stdio: 'ignore' });
    await delay(3000);
  }
}
