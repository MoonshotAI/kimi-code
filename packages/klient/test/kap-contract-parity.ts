import type {
  ApprovalResponse as KapApprovalResponse,
  Camelize,
  CapabilityInstallProgressWire as KapCapabilityInstallProgress,
  CapabilityStatusWire as KapCapabilityStatus,
  FileMeta as KapFileMeta,
  FsBrowseResponse as KapFsBrowseResponse,
  FsHomeResponse as KapFsHomeResponse,
  ModelCatalogItem as KapModelCatalogItem,
  OAuthFlowSnapshot as KapOAuthFlowSnapshot,
  OAuthFlowStart as KapOAuthFlowStart,
  OAuthLoginCancelResponse as KapOAuthLoginCancelResponse,
  OAuthLogoutResponse as KapOAuthLogoutResponse,
  ProviderCatalogItem as KapProviderCatalogItem,
  QuestionResponse as KapQuestionResponse,
  RefreshOAuthProviderModelsResponse as KapRefreshOAuthProviderModelsResponse,
  RefreshProviderModelsResponse as KapRefreshProviderModelsResponse,
  SetDefaultModelResponse as KapSetDefaultModelResponse,
  SkillDescriptor as KapSkillDescriptor,
} from '@moonshot-ai/kap-server/contract';
import type { z } from 'zod';

import type {
  oAuthFlowSnapshotSchema,
  oAuthFlowStartSchema,
  oAuthLoginCancelResponseSchema,
  oAuthLogoutResponseSchema,
  refreshOAuthProviderModelsResponseSchema,
} from '../src/contract/global/auth.js';
import type {
  capabilityInstallProgressSchema,
  capabilityStatusSchema,
} from '../src/contract/global/capabilities.js';
import type {
  modelCatalogItemSchema,
  providerCatalogItemSchema,
  setDefaultModelResponseSchema,
} from '../src/contract/global/catalog.js';
import type { catalogChangedSchema } from '../src/contract/global/events.js';
import type { fileMetaSchema } from '../src/contract/global/files.js';
import type { fsBrowseResponseSchema, fsHomeResponseSchema } from '../src/contract/global/hostFs.js';
import type { refreshProviderModelsResponseSchema } from '../src/contract/global/providerDiscovery.js';
import type { approvalResponseSchema } from '../src/contract/session/approval.js';
import type { questionResponseSchema } from '../src/contract/session/question.js';
import type { skillSummarySchema } from '../src/contract/session/skills.js';
import type { AssertWire, MutableDeep } from './helpers/typeAssert.js';

type AssertExact<A, B> = ([A] extends [MutableDeep<B>] ? true : never) &
  ([MutableDeep<B>] extends [A] ? true : never);

export const _fileMeta: AssertWire<typeof fileMetaSchema, KapFileMeta> = true;
export const _modelCatalogItem: AssertWire<typeof modelCatalogItemSchema, KapModelCatalogItem> = true;
export const _providerCatalogItem: AssertWire<typeof providerCatalogItemSchema, KapProviderCatalogItem> = true;
export const _setDefaultModel: AssertWire<typeof setDefaultModelResponseSchema, KapSetDefaultModelResponse> = true;
export const _refreshProviders: AssertWire<typeof refreshProviderModelsResponseSchema, KapRefreshProviderModelsResponse> = true;
export const _catalogChanged: AssertWire<typeof catalogChangedSchema, KapRefreshProviderModelsResponse> = true;
export const _fsBrowse: AssertWire<typeof fsBrowseResponseSchema, KapFsBrowseResponse> = true;
export const _fsHome: AssertWire<typeof fsHomeResponseSchema, KapFsHomeResponse> = true;
export const _oauthStart: AssertWire<typeof oAuthFlowStartSchema, KapOAuthFlowStart> = true;
export const _oauthSnapshot: AssertWire<typeof oAuthFlowSnapshotSchema, KapOAuthFlowSnapshot> = true;
export const _oauthCancel: AssertWire<typeof oAuthLoginCancelResponseSchema, KapOAuthLoginCancelResponse> = true;
export const _oauthLogout: AssertWire<typeof oAuthLogoutResponseSchema, KapOAuthLogoutResponse> = true;
export const _oauthRefresh: AssertWire<typeof refreshOAuthProviderModelsResponseSchema, KapRefreshOAuthProviderModelsResponse> = true;

export const _approvalResponse: AssertWire<typeof approvalResponseSchema, Camelize<KapApprovalResponse>> = true;
export const _capabilityInstall: AssertWire<typeof capabilityInstallProgressSchema, Camelize<KapCapabilityInstallProgress>> = true;
export const _skillSummary: AssertWire<typeof skillSummarySchema, Camelize<KapSkillDescriptor> & { isSubSkill?: boolean; argumentNames?: string[] }> = true;

export const _capabilityStatusKapToKlient: [Omit<Camelize<KapCapabilityStatus>, 'id'>] extends [Omit<z.infer<typeof capabilityStatusSchema>, 'id'>] ? true : never = true;
export const _capabilityIdKlientToKap: [z.infer<typeof capabilityStatusSchema>['id']] extends [KapCapabilityStatus['id']] ? true : never = true;
export const _capabilityStatusKlientToKap: [z.infer<typeof capabilityStatusSchema>] extends [MutableDeep<Camelize<KapCapabilityStatus>>] ? true : never = true;

export const _questionMethodKlientToKap: [z.infer<typeof questionResponseSchema>['method']] extends [KapQuestionResponse['method']] ? true : never = true;
export const _questionAnswersExact: AssertExact<z.infer<typeof questionResponseSchema>['answers'], Record<string, string | true>> = true;
