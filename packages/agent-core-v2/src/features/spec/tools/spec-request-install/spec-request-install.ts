import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import type { AgentTool } from '#/tool/toolContract';

export const SpecRequestInstallInputSchema = z
  .object({ reason: z.string().optional() })
  .strict();
export type SpecRequestInstallInput = z.infer<typeof SpecRequestInstallInputSchema>;

export interface ISpecRequestInstallTool extends AgentTool<SpecRequestInstallInput> {
  readonly _serviceBrand: undefined;
}

export const ISpecRequestInstallTool =
  createDecorator<ISpecRequestInstallTool>('specRequestInstallTool');
