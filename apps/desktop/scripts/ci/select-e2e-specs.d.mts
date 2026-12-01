export interface E2eSpecSelection {
  mode: 'full' | 'none' | 'specs';
  specs: string[];
  reason: string;
  shared: string[];
  deleted: string[];
}

export function selectE2eSpecs(
  input: string,
  options?: { root?: string; exists?: (path: string) => boolean },
): E2eSpecSelection;

export function main(
  input?: string,
  env?: Record<string, string | undefined>,
  log?: (message: string) => void,
): E2eSpecSelection;
