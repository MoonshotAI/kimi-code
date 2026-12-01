import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { playwrightEnv } from './mode-env.ts';

const desktopDir = fileURLToPath(new URL('..', import.meta.url));
const bun = process.execPath;

export function e2eSteps({ args = [], env = process.env, platform = process.platform, xvfb = false } = {}) {
  const headless = env.npm_lifecycle_event === 'e2e:headless';
  const build = !args.includes('--no-build');
  const playwrightArgs = args.filter(arg => arg !== '--no-build');
  const playwright = ['x', '--bun', 'playwright', 'test', '-c', 'e2e', ...playwrightArgs];
  const steps = [];
  if (build) steps.push({ command: bun, args: ['run', 'build'], env });
  const testEnv = playwrightEnv(headless, env);
  if (xvfb && platform === 'linux' && (headless || !env.DISPLAY)) {
    steps.push({ command: 'xvfb-run', args: ['--auto-servernum', '--server-args=-screen 0 1920x1080x24', bun, ...playwright], env: testEnv });
  } else {
    steps.push({ command: bun, args: playwright, env: testEnv });
  }
  return steps;
}

export function runSteps(steps, spawn = spawnSync) {
  for (const step of steps) {
    const result = spawn(step.command, step.args, { cwd: desktopDir, stdio: 'inherit', shell: false, env: step.env });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

function hasXvfb() {
  return process.platform === 'linux' && spawnSync('sh', ['-c', 'command -v xvfb-run'], { stdio: 'ignore' }).status === 0;
}

const invokedDirectly = import.meta.main === true
  || process.argv[1] === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  runSteps(e2eSteps({ args, env: process.env, xvfb: hasXvfb() }));
}
