import type { PrPreviewManifest } from '../src/shared/pr-preview';

export interface StagePrPreviewOptions {
  outDir?: string;
  desktopRoot?: string;
  nativeArtifactsDir?: string;
  pr: number;
  commitSha: string;
  branch: string;
  title?: string;
  headRepo?: string;
  builtAt?: string;
}

export interface StagedPrPreviewResult {
  outDir: string;
  manifest: PrPreviewManifest;
  packageJson: {
    name: string;
    version: string;
    files: string[];
  };
}

export function stagePrPreviewPackage(options: StagePrPreviewOptions): Promise<StagedPrPreviewResult>;
