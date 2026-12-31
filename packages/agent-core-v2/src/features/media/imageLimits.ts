import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export interface IImageLimitsService {
  readonly _serviceBrand: undefined;
  maxEdgePx(): number;
  readByteBudget(): number;
}

export const IImageLimitsService: ServiceIdentifier<IImageLimitsService> =
  createDecorator<IImageLimitsService>('imageLimitsService');
