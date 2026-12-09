/**
 * Kimi Code process entry.
 *
 * `kimi exec-server` (or the explicit `--listen stdio` spelling) is the
 * remote-executor light entry, and the SSH askpass helper is another: the
 * engine's SSH password retry re-enters this binary as `SSH_ASKPASS`,
 * recognised by its environment rather than argv. Both dispatch before the
 * CLI's static import chain pulls `@moonshot-ai/kimi-code-sdk` into module
 * evaluation (full registration, config/OAuth/telemetry/session services).
 * Only node builtins, the light SDK subpaths and these light helpers are
 * imported statically; the regular CLI lives behind a dynamic import so npm
 * and SEA bundles keep both paths free of the SDK mega-module.
 */

import { isSshAskpassEnvironment, runSshAskpass } from '@moonshot-ai/kimi-code-sdk/ssh-askpass';

import { isExecServerArgv, runExecServerCommand } from './cli/exec-server';

function isBareVersionArgv(argv: readonly string[]): boolean {
  return argv.length === 3 && (argv[2] === '--version' || argv[2] === '-V');
}

function isDoctorArgv(argv: readonly string[]): boolean {
  if (argv.length < 3 || argv[2] !== 'doctor') return false;
  if (argv.length === 3) return true;
  if (argv[3] !== 'config' && argv[3] !== 'tui') return false;
  return argv.length === 4 || argv.length === 5;
}

function doctorOptions(argv: readonly string[]): { target?: 'config' | 'tui'; path?: string } {
  if (argv.length === 3) return {};
  const target = argv[3] === 'tui' ? 'tui' : 'config';
  return argv.length === 4 ? { target } : { target, path: argv[4] };
}

if (isSshAskpassEnvironment()) {
  delete process.env['OSC7577_TOKEN'];
  void runSshAskpass().then((code) => {
    process.exitCode = code;
    return code;
  });
} else if (isExecServerArgv(process.argv)) {
  delete process.env['OSC7577_TOKEN'];
  // stdout is reserved for protocol frames; the runner logs to stderr only.
  void runExecServerCommand('stdio').then((code) => {
    process.exitCode = code;
    return code;
  });
} else if (isBareVersionArgv(process.argv) && process.env['KIMI_CODE_NATIVE_ASSET_SMOKE'] !== '1') {
  void import('./cli/version-info').then(({ getVersion }) => {
    const version = getVersion();
    process.stdout.write(`${version}\n`);
    return version;
  });
} else if (isDoctorArgv(process.argv)) {
  const options = doctorOptions(process.argv);
  void import('./cli/sub/doctor')
    .then(({ runDoctorCli }) => runDoctorCli(options))
    .catch(() =>
      import('./cli/main').then(({ main }) => {
        main();
        return true;
      }),
    );
} else {
  void import('./cli/main').then(({ main }) => {
    main();
    return true;
  });
}
