export interface ResolvedRemote {
  readonly bin: string;
  readonly target: 'posix' | 'windows';
  readonly shell: 'posix' | 'powershell';
}

export const DEFAULT_REMOTE_BIN = '~/.kimi-code/bin/kimi';
const DEFAULT_WINDOWS_REMOTE_BIN = '~/.kimi-code/bin/kimi.exe';
const DISCOVERY_BIN_TAG = '__KAP_CAND__';
const DISCOVERY_CODE_TAG = '__KAP_END__';
const DISCOVERY_WIN_TAG = '__KAP_WIN__';
const POWERSHELL_UTF8_SETUP = '[Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)';
const POWERSHELL_SINGLE_QUOTES = /['\u2018-\u201b]/g;
export const WINDOWS_MISSING_COMMAND_RE =
  /not recognized as an internal or external command|is not recognized as the name of a cmdlet/i;

const SHELL_MARKER = 'echo "__KAP_OS__%OS% ${OSTYPE-} $HOME"';

function quotePowerShellLiteral(value: string): string {
  return `'${value.replaceAll(POWERSHELL_SINGLE_QUOTES, '$&$&')}'`;
}

function powerShellCommand(script: string): string {
  return `powershell -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
}

export const REMOTE_BIN_DISCOVERY = [
  SHELL_MARKER,
  'for p in "$HOME/.kimi-code/bin/kimi" "$(command -v kimi 2>/dev/null)" "$HOME/.local/bin/kimi" /usr/local/bin/kimi /opt/homebrew/bin/kimi "$HOME/.local/share/pnpm/kimi" "$HOME/Library/pnpm/kimi" "$HOME/.bun/bin/kimi"; do',
  '  [ -n "$p" ] && [ -f "$p" ] && [ -x "$p" ] || continue',
  `  printf '${DISCOVERY_BIN_TAG}%s\\n' "$p"`,
  '  "$p" server ensure-daemon --probe 2>&1',
  '  c=$?',
  `  printf '${DISCOVERY_CODE_TAG}%s\\n' "$c"`,
  'done',
].join('\n');

export const WINDOWS_REMOTE_BIN_DISCOVERY = powerShellCommand([
  'if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { exit 63 }',
  POWERSHELL_UTF8_SETUP,
  "$ErrorActionPreference = 'Continue'",
  `[Console]::Out.WriteLine('${DISCOVERY_WIN_TAG}')`,
  '$candidates = @(',
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.kimi-code\\bin\\kimi.exe' }),",
  '  $(try { (Get-Command kimi.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source } catch {}),',
  '  $(try { (Get-Command kimi -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source } catch {}),',
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.local\\bin\\kimi.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\\kimi\\kimi.exe' }),",
  "  $(if ($env:APPDATA) { Join-Path $env:APPDATA 'npm\\kimi.cmd' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'pnpm\\kimi.cmd' }),",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.bun\\bin\\kimi.exe' })",
  ')',
  '$seen = @{}',
  'foreach ($p in $candidates) {',
  '  if (-not $p) { continue }',
  '  $key = $p.ToLowerInvariant()',
  '  if ($seen.ContainsKey($key)) { continue }',
  '  if (-not [IO.File]::Exists($p)) { continue }',
  '  $seen[$key] = $true',
  `  [Console]::Out.WriteLine("${DISCOVERY_BIN_TAG}$p")`,
  '  $global:LASTEXITCODE = 0',
  '  try {',
  '    $out = & $p server ensure-daemon --probe 2>&1',
  '    foreach ($line in $out) { [Console]::Out.WriteLine("$line") }',
  '    $code = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 }',
  '  } catch {',
  '    [Console]::Out.WriteLine("$_")',
  '    $code = 1',
  '  }',
  `  [Console]::Out.WriteLine("${DISCOVERY_CODE_TAG}$code")`,
  '}',
  'exit 0',
].join('\n'));

const BARE_BIN = /^[A-Za-z0-9._+-]+$/;

function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function remoteBinCommand(remoteBin: string | undefined): string {
  const bin = remoteBin ?? DEFAULT_REMOTE_BIN;
  if (BARE_BIN.test(bin)) return bin;
  return bin.startsWith('~/') ? `"$HOME"/${shQuote(bin.slice(2))}` : shQuote(bin);
}

export function remoteKimiCommand(
  remoteBin: string | undefined,
  subcommand: string,
  shell: ResolvedRemote['shell'] = 'posix',
): string {
  if (shell === 'powershell') {
    const configured =
      remoteBin === undefined || remoteBin === DEFAULT_REMOTE_BIN ? DEFAULT_WINDOWS_REMOTE_BIN : remoteBin;
    const bin =
      configured.startsWith('~/') || configured.startsWith('~\\')
        ? `($env:USERPROFILE + ${quotePowerShellLiteral(configured.slice(1))})`
        : quotePowerShellLiteral(configured);
    return powerShellCommand(
      `if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { exit 63 }; ${POWERSHELL_UTF8_SETUP}; $ErrorActionPreference = 'Stop'; $global:LASTEXITCODE = 0; try { & ${bin} ${subcommand} } catch [Management.Automation.CommandNotFoundException] { [Console]::Error.WriteLine($_); exit 127 }; exit $(if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 0 })`,
    );
  }
  return `${remoteBinCommand(remoteBin)} ${subcommand}`;
}

export function configuredRemote(bin: string): ResolvedRemote {
  if (!bin.startsWith('/') && (bin.includes('\\') || /^[A-Za-z]:\//.test(bin))) {
    return { bin, target: 'windows', shell: 'powershell' };
  }
  return { bin, target: 'posix', shell: 'posix' };
}

export function bootstrapCommand(remote: ResolvedRemote, subcommand: string): string {
  const command = remoteKimiCommand(remote.bin, subcommand, remote.shell);
  if (remote.shell === 'powershell' || remote.bin.startsWith('/')) return command;
  return `${SHELL_MARKER}; ${command}`;
}

export function windowsShell(stdout: string): boolean {
  return /^"?__KAP_OS__(?:Windows_NT\b|%OS% (?:msys|cygwin)\b|%OS% +[a-z]:[\\/])/im.test(stdout);
}

export function windowsDiscovery(stdout: string): boolean {
  return stdout.split(/\r?\n/).some((line) => line.trim() === DISCOVERY_WIN_TAG);
}

export function windowsSyntaxError(stderr: string): boolean {
  return /ParserError|MissingOpenParenthesisAfterKeyword|was unexpected at this time/i.test(stderr);
}

interface ProbedBin {
  readonly bin: string;
  readonly stdout: string;
  readonly code?: number;
}

export function parseProbedBins(stdout: string): ProbedBin[] {
  const probed: ProbedBin[] = [];
  const seen = new Set<string>();
  let bin: string | undefined;
  let lines: string[] = [];
  const flush = (code?: number): void => {
    if (bin === undefined || seen.has(bin)) return;
    seen.add(bin);
    probed.push(code === undefined ? { bin, stdout: lines.join('\n') } : { bin, stdout: lines.join('\n'), code });
  };
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(DISCOVERY_BIN_TAG)) {
      flush();
      bin = line.slice(DISCOVERY_BIN_TAG.length).trim();
      lines = [];
    } else if (bin !== undefined && line.startsWith(DISCOVERY_CODE_TAG)) {
      flush(Number(line.slice(DISCOVERY_CODE_TAG.length)));
      bin = undefined;
    } else if (bin !== undefined) {
      lines.push(line);
    }
  }
  flush();
  return probed;
}
