import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import { SPEC_LEDGER_FILE } from './specLedger';
import type { SpecVerificationItem } from './run/specVerifier';

export { SPEC_LEDGER_FILE };

export const SPEC_DIR_NAME = 'specs';

export const SPEC_REQUIREMENTS_FILE = 'requirements.md';
export const SPEC_DESIGN_FILE = 'design.md';
export const SPEC_TASKS_FILE = 'tasks.md';
export const SPEC_PROGRESS_FILE = 'progress.md';

export const SPEC_REQUIRED_FILES = [
  SPEC_REQUIREMENTS_FILE,
  SPEC_DESIGN_FILE,
  SPEC_TASKS_FILE,
] as const;

export const SPEC_REVIEW_FILE = 'spec-review.md';
export const SPEC_VERIFICATION_FILE = 'verification.md';
export const SPEC_ACCEPTANCE_REPORT_FILE = 'acceptance-report.md';

export const SPEC_GENERATED_FILES = [
  SPEC_LEDGER_FILE,
  SPEC_REVIEW_FILE,
  SPEC_VERIFICATION_FILE,
  SPEC_ACCEPTANCE_REPORT_FILE,
] as const;

export const SPEC_ALL_FILES = [...SPEC_REQUIRED_FILES, SPEC_PROGRESS_FILE] as const;

export const SPEC_CLEANUP_FILES = [...SPEC_ALL_FILES, ...SPEC_GENERATED_FILES] as const;

export type SpecRequiredFile = (typeof SPEC_REQUIRED_FILES)[number];

export type SpecStage = 'specify' | 'plan' | 'tasks' | 'implement';

export interface SpecData {
  readonly id: string;
  readonly dir: string;
  readonly files: Readonly<Record<string, string>>;

  readonly progress: string;
  readonly missing: readonly SpecRequiredFile[];
  readonly complete: boolean;
  readonly stage: SpecStage;
}

export interface SpecPreflightInput {
  readonly id: string;
  readonly draftSha256: string;
  readonly ok: boolean;
  readonly summary?: string;
  readonly reviewerAgentId?: string;
  readonly report: string;
  readonly referenceAudit?: string;
}

export interface SpecApprovalPreparation {
  readonly id: string;
  readonly revisionKey: string;
  readonly revisionSha256: string;
}

export interface SpecVerificationInput {
  readonly id: string;
  readonly round: number;
  readonly ok: boolean;
  readonly reason: string;
  readonly missing: readonly string[];
  readonly report: string;
  readonly items?: readonly SpecVerificationItem[];
  readonly evidenceByTask?: Readonly<Record<string, unknown>>;
}

export interface IAgentSpecService {
  readonly _serviceBrand: undefined;

  enter(id?: string): Promise<void>;
  prepareApproval(id?: string): Promise<SpecApprovalPreparation>;
  approve(): void;
  resume(): Promise<void>;
  discard(): Promise<void>;
  cancel(id?: string): void;
  exit(id?: string): void;
  clear(): Promise<void>;
  assertContractIntact(): Promise<boolean>;
  recordRevision(data?: SpecData): Promise<void>;
  recordPreflight(input: SpecPreflightInput): Promise<void>;
  recordVerification(input: SpecVerificationInput): Promise<void>;
  status(): Promise<SpecData | null>;
  activeSpecDir(): string | null;
}

export const IAgentSpecService: ServiceIdentifier<IAgentSpecService> =
  createDecorator<IAgentSpecService>('agentSpecService');
