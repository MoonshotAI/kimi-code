export interface NightlyRun {
  readonly head_branch: string;
  readonly head_sha: string;
  readonly event: string;
  readonly html_url: string;
  readonly created_at: string;
  readonly run_started_at?: string;
  readonly repository: { readonly html_url: string };
}

export interface NightlyCard {
  readonly header: { readonly title: { readonly content: string } };
  readonly elements: readonly unknown[];
}

export function readResults(dir: string): readonly unknown[];

export function failureCard(options: { readonly run: NightlyRun; readonly jobs: readonly unknown[]; readonly results: readonly unknown[] }): NightlyCard | undefined;

export function briefFailureCard(options: { readonly run: NightlyRun; readonly jobs: readonly unknown[]; readonly results: readonly unknown[]; readonly triage?: string; readonly rehearsal?: boolean; readonly resultsDownloadFailed?: boolean }): NightlyCard | undefined;

export function briefDaytimeFailureCard(options: { readonly run: NightlyRun; readonly jobs: readonly unknown[]; readonly results: readonly unknown[]; readonly resultsDownloadFailed?: boolean }): NightlyCard | undefined;
