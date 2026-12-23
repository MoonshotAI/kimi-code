import type { TestInfo } from '@playwright/test';

export type MetricKind = 'count' | 'ratio' | 'wallclock';

export interface Metric {
  readonly name: string;
  readonly value: number;
  readonly unit: string;
  readonly kind: MetricKind;
  readonly baseline: number | null;
  readonly labels: Readonly<Record<string, string>>;
}

export type MetricValue = Omit<Metric, 'name' | 'baseline' | 'labels'> & Partial<Pick<Metric, 'baseline' | 'labels'>>;

export const METRIC_PREFIX = 'metric:';

const METRIC_KINDS: readonly MetricKind[] = ['count', 'ratio', 'wallclock'];
const METRIC_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function labelsOf(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return {};
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value);
  return entries.every((entry): entry is [string, string] => typeof entry[1] === 'string') ? Object.fromEntries(entries) : undefined;
}

function isMetricKind(kind: unknown): kind is MetricKind {
  return METRIC_KINDS.includes(kind as MetricKind);
}

export function parseMetric(attachmentName: string, body: string): Metric {
  const name = attachmentName.slice(METRIC_PREFIX.length);
  if (!attachmentName.startsWith(METRIC_PREFIX) || !METRIC_NAME.test(name)) {
    throw new Error(`the attachment name ${JSON.stringify(attachmentName)} is not ${METRIC_PREFIX} followed by lower-case words joined by dots`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new Error(`the body is not JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!isRecord(parsed)) throw new Error('the body is not a JSON object');
  const { value, unit, kind, baseline = null } = parsed;
  const labels = labelsOf(parsed['labels']);
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('value is not a finite number');
  if (typeof unit !== 'string' || unit === '') throw new Error('unit is not a non-empty string');
  if (!isMetricKind(kind)) throw new Error(`kind is not one of ${METRIC_KINDS.join(', ')}`);
  if (baseline !== null && (typeof baseline !== 'number' || !Number.isFinite(baseline))) throw new Error('baseline is neither null nor a finite number');
  if (labels === undefined) throw new Error('labels is not an object of strings');
  return { name, value, unit, kind, baseline, labels };
}

export async function attachMetric(testInfo: Pick<TestInfo, 'attach'>, name: string, metric: MetricValue): Promise<void> {
  const attachmentName = `${METRIC_PREFIX}${name}`;
  const body = JSON.stringify({ baseline: null, labels: {}, ...metric });
  parseMetric(attachmentName, body);
  await testInfo.attach(attachmentName, { body, contentType: 'application/json' });
}
