import type { IHostProcessService } from '#/os/interface/hostProcess';

import { type SuggestQuery, VCS_METADATA_DIRS } from './fsSearch';
import { streamCommandLines } from './fsProcess';

export {
  ensureFdPath,
  type EnsureFdPathOptions,
  type FdProbe,
  type FdResolution,
  type FdResolutionSource,
} from '#/os/backends/node-local/tools/fdLocator';

const FD_USAGE_ERROR_EXIT_CODE = 2;

export class FdArgumentsRejectedError extends Error {
  constructor(stderr: string) {
    super(`fd rejected its arguments: ${stderr}`);
    this.name = 'FdArgumentsRejectedError';
  }
}

export interface FdEnumerateTarget {
  readonly baseDir: string;
  readonly relPrefix: string;
}

export interface FdEnumerateOptions<T extends FdEnumerateTarget = FdEnumerateTarget> {
  readonly fdBinary: string;
  readonly targets: readonly T[];
  readonly query?: Pick<SuggestQuery, 'nameQuery' | 'pathSegments'>;
  readonly showHidden: boolean;
  readonly includeIgnored: boolean;
  readonly process: IHostProcessService;
  readonly workDir: string;
  readonly signal: AbortSignal;
  readonly shouldStop?: () => boolean;
  readonly onEntry: (target: T, relPath: string, isDirectory: boolean) => void;
}

const FD_REGEX_META = /[.*+?^${}()|[\]\\]/;

function fdSubsequenceSegment(segment: string, gap: string): string {
  const chars = Array.from(segment);
  const parts: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (char === 'i' && chars[i + 1] === '\u0307') {
      parts.push('(?:İ|i\u0307)');
      i += 1;
    } else if (char === 'i') {
      parts.push('[iİ]');
    } else {
      parts.push(FD_REGEX_META.test(char) ? `\\${char}` : char);
    }
  }
  return parts.join(gap);
}

function fdSubsequenceFilter(
  query: Pick<SuggestQuery, 'nameQuery' | 'pathSegments'>,
): { readonly pattern: string; readonly fullPath: boolean } | null {
  if (query.pathSegments.length > 0) {
    const gap = '[^/\\\\]*';
    const nextSegment = '[^/\\\\]*[/\\\\](?:[^/\\\\]*[/\\\\])*';
    const pattern = query.pathSegments.map((segment) => fdSubsequenceSegment(segment, gap)).join(nextSegment);
    return { pattern: `(?i)${pattern}`, fullPath: true };
  }
  if (query.nameQuery === '') return null;
  return { pattern: `(?i)${fdSubsequenceSegment(query.nameQuery, '.*')}`, fullPath: false };
}

export async function enumerateWithFd<T extends FdEnumerateTarget>(options: FdEnumerateOptions<T>): Promise<void> {
  if (options.targets.length === 0 || options.signal.aborted) return;

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (options.signal.aborted) controller.abort();
  else options.signal.addEventListener('abort', onAbort, { once: true });
  const signal = controller.signal;
  const filter = options.query === undefined ? null : fdSubsequenceFilter(options.query);

  const runTarget = async (target: T): Promise<void> => {
    const args = [
      '--base-directory', target.baseDir,
      '--type', 'f',
      '--type', 'd',
      '--no-require-git',
      '--ignore-case',
    ];
    if (options.showHidden) args.push('--hidden');
    if (options.includeIgnored) args.push('--no-ignore-vcs');
    for (const dir of VCS_METADATA_DIRS) {
      args.push('--exclude', dir, '--exclude', `${dir}/*`, '--exclude', `${dir}/**`);
    }
    if (filter !== null) {
      if (filter.fullPath) args.push('--full-path');
      args.push('--', filter.pattern);
    }
    const basePrefix = `${target.baseDir.replaceAll('\\', '/').replace(/\/$/, '')}/`;
    try {
      const { exitCode, killed, stderr } = await streamCommandLines(
        options.process,
        options.fdBinary,
        args,
        {
          cwd: options.workDir,
          signal,
          onLine: (raw, stop) => {
            if (signal.aborted) return;
            if (options.shouldStop?.()) {
              stop();
              return;
            }
            let line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
            line = line.replaceAll('\\', '/');
            if (line.startsWith(basePrefix)) line = line.slice(basePrefix.length);
            if (line.startsWith('./')) line = line.slice(2);
            const isDirectory = line.endsWith('/');
            const rel = isDirectory ? line.slice(0, -1) : line;
            if (!rel || rel.split('/').some((segment) => VCS_METADATA_DIRS.has(segment))) return;
            options.onEntry(target, `${target.relPrefix}${rel}`, isDirectory);
            if (options.shouldStop?.()) stop();
          },
        },
      );
      if (!killed && exitCode === FD_USAGE_ERROR_EXIT_CODE && !options.signal.aborted) {
        throw new FdArgumentsRejectedError(stderr.trim());
      }
    } catch (error) {
      controller.abort();
      throw error;
    }
  };

  try {
    const results = await Promise.allSettled(options.targets.map(runTarget));
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected !== undefined && !options.signal.aborted) throw rejected.reason;
  } finally {
    options.signal.removeEventListener('abort', onAbort);
  }
}
