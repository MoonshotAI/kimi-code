import { Type } from 'typebox';
import type { ModelSelectMenuPayload } from '@moonshot-ai/app-core/model-select-menu';
import { defineBrowserValidator } from './browser-validator';

const MenuModel = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 512 }),
  provider: Type.String({ minLength: 1, maxLength: 256 }),
  model: Type.String({ minLength: 1, maxLength: 512 }),
  displayName: Type.Optional(Type.String({ maxLength: 512 })),
  maxContextSize: Type.Number({ minimum: 0 }),
  capabilities: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 32 })),
  supportEfforts: Type.Optional(Type.Array(Type.String({ maxLength: 32 }), { maxItems: 16 })),
  defaultEffort: Type.Optional(Type.String({ maxLength: 32 })),
  upgrade: Type.Optional(Type.Object({
    model: Type.String({ minLength: 1, maxLength: 512 }),
    retirementAt: Type.Optional(Type.String({ maxLength: 64 })),
  }, { additionalProperties: false })),
}, { additionalProperties: false });

const MenuOption = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 256 }),
  label: Type.String({ maxLength: 512 }),
  description: Type.Optional(Type.String({ maxLength: 512 })),
  value: Type.Optional(Type.String({ maxLength: 256 })),
  selected: Type.Optional(Type.Boolean()),
  disabled: Type.Optional(Type.Boolean()),
  placement: Type.Enum(['top', 'actions']),
}, { additionalProperties: false });

const ModelSelectMenuPayloadSchema = Type.Object({
  models: Type.Array(MenuModel, { maxItems: 2048 }),
  recommendedModels: Type.Optional(Type.Array(MenuModel, { maxItems: 3 })),
  recentModels: Type.Array(MenuModel, { maxItems: 3 }),
  providerModels: Type.Array(MenuModel, { maxItems: 2048 }),
  providers: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 256 }), label: Type.String({ maxLength: 256 }) }, { additionalProperties: false }), { maxItems: 256 }),
  activeProvider: Type.String({ maxLength: 256 }),
  activeProviderLabel: Type.String({ maxLength: 256 }),
  currentModelId: Type.Optional(Type.String({ maxLength: 512 })),
  currentEffort: Type.Optional(Type.String({ maxLength: 32 })),
  effortDescriptions: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 32 }), Type.String({ maxLength: 1024 }))),
  options: Type.Optional(Type.Array(MenuOption, { maxItems: 32 })),
}, { additionalProperties: false });

export const browserValidators = {
  ModelSelectMenuPayload: defineBrowserValidator(ModelSelectMenuPayloadSchema),
};

export function asModelSelectMenuPayload(value: unknown): ModelSelectMenuPayload | null {
  return browserValidators.ModelSelectMenuPayload.Parse(value);
}
