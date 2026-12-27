import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface ISessionPromptMetadataProjection {
  readonly _serviceBrand: undefined;
}

export const ISessionPromptMetadataProjection: ServiceIdentifier<ISessionPromptMetadataProjection> =
  createDecorator<ISessionPromptMetadataProjection>('sessionPromptMetadataProjection');
