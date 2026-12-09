import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { inputSchema } from '#/app/marketCards/marketCardStorageSchema';
import type { AgentTool } from '#/tool/toolContract';

export const CreateMarketCardInputSchema = z.strictObject({
  security_code: inputSchema.shape.securityCode.max(128).describe('The exact security code, including its market suffix when required.'),
  requested_date: inputSchema.shape.requestedDate.describe('The requested trading date in YYYY-MM-DD format.'),
  adjustment: inputSchema.shape.adjustment.describe('The requested price adjustment.'),
  title: inputSchema.shape.title.unwrap().max(200).optional().describe('Optional card title.'),
});

export type CreateMarketCardInput = z.infer<typeof CreateMarketCardInputSchema>;

export interface ICreateMarketCardTool extends AgentTool<CreateMarketCardInput> {}
export const ICreateMarketCardTool = createDecorator<ICreateMarketCardTool>('createMarketCardTool');
