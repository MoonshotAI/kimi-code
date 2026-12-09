import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { SpecData } from '../spec';

export type SpecVerificationStatus = 'passed' | 'failed' | 'spec_defect' | 'impossible';

export interface SpecVerificationItem {
  readonly id: string;
  readonly kind: 'requirement' | 'task';
  readonly ok: boolean;
  readonly evidence: string;
  readonly missing?: string;
  readonly dataFlow?: string;
  readonly trace?: unknown;
  readonly command?: string;
  readonly exitCode?: number;
  readonly fileLine?: string;
}

export interface SpecVerificationCheck {
  readonly command: string;
  readonly exitCode: number;
  readonly summary: string;
  readonly taskId?: string;
}

export interface SpecVerificationResult {
  readonly status: SpecVerificationStatus;
  readonly ok: boolean;
  readonly reason: string;
  readonly items: readonly SpecVerificationItem[];
  readonly checks: readonly SpecVerificationCheck[];
  readonly unverifiable: readonly string[];
  readonly report: string;
}

export interface SpecVerificationRequest {
  readonly spec: SpecData;
  readonly round: number;
  readonly acceptanceReport: string;
  readonly signal?: AbortSignal;
}

export interface ISpecVerifierService {
  readonly _serviceBrand: undefined;
  verify(request: SpecVerificationRequest): Promise<SpecVerificationResult>;
}

export const ISpecVerifierService: ServiceIdentifier<ISpecVerifierService> =
  createDecorator<ISpecVerifierService>('specVerifierService');