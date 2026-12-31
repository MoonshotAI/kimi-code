import type { ResourceConfigRules } from './rules';

export interface ResourceConfigItem<T> {
  id: string;
  rules: ResourceConfigRules;
  content: T;
}

export interface ResourceConfigDefinition<T> {
  name: string;
  client: 'cli' | 'desktop';
  select: 'first' | 'random';
  items(config: unknown): unknown[];
  parse(raw: unknown): ResourceConfigItem<T> | null;
}
