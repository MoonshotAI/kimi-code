import { basename, dirname } from 'node:path';

import {
  decode1xFile,
  extractLegacyPlanRevisionKey,
  type CanonicalReplayFrame,
} from '@moonshot-ai/agent-core-v2/wire/v1x';

import type { AgentRecord, WireEntry } from './agent-record-types';

export interface WireReadResult {
  metadata: { protocolVersion: string; createdAt: number };
  records: ReadonlyArray<WireEntry>;
  warnings: string[];
  frames: readonly CanonicalReplayFrame[];
  degraded: boolean;
}

const HEADERLESS_PROTOCOL_VERSION = '1.4';

export async function readAgentWire(
  path: string,
  options: { readonly pruneHistory?: boolean } = {},
): Promise<WireReadResult> {
  const agentId = basename(dirname(path));
  let metadata: WireReadResult['metadata'] | null = null;
  let sawFirstRecord = false;
  let sawAnyLine = false;
  const records: WireEntry[] = [];
  const warnings: string[] = [];

  const decoded = await decode1xFile(path, {
    pruneHistory: options.pruneHistory,
    bestEffortUnknownVersion: (version, error) => {
      warnings.push(
        `unrecognised protocol_version "${version}" — parsing as best-effort (${error.message})`,
      );
    },
    onCorruptLine: (lineNo) => {
      sawAnyLine = true;
      warnings.push(`line ${lineNo}: malformed or corrupt wire record skipped`);
    },
    onRecord: (raw, lineNo, _byteOffset, prepared) => {
      sawAnyLine = true;
      if (!sawFirstRecord) {
        sawFirstRecord = true;
        if (raw.type === 'metadata') {
          metadata = {
            protocolVersion: String(raw['protocol_version']),
            createdAt: Number(raw['created_at']),
          };
          return;
        }
        warnings.push(
          `line ${lineNo}: missing metadata header — assuming protocol_version "${HEADERLESS_PROTOCOL_VERSION}"`,
        );
        metadata = { protocolVersion: HEADERLESS_PROTOCOL_VERSION, createdAt: 0 };
      }
      const normalized = normalizeDiagnosticRecord(prepared, agentId);
      if (normalized === undefined) {
        warnings.push(`line ${lineNo}: invalid legacy plan.revision record skipped`);
        return;
      }
      records.push({
        lineNo,
        data: normalized,
        raw,
      });
    },
  });

  if (metadata === null) {
    if (!sawAnyLine) throw new Error('Wire file is empty (no metadata)');
    throw new Error('Wire file is missing a valid metadata header');
  }
  return {
    metadata,
    records,
    warnings,
    frames: decoded.frames,
    degraded: decoded.degraded === true,
  };
}

function normalizeDiagnosticRecord(
  record: Record<string, unknown> & { type: string },
  agentId: string,
): AgentRecord | undefined {
  let data: Record<string, unknown> & { type: string } = record;
  if (data.type === 'plan.revision' && !('key' in data)) {
    const legacyPath = data['path'];
    if (typeof legacyPath !== 'string') return undefined;
    const key = extractLegacyPlanRevisionKey(legacyPath, agentId);
    if (key === undefined) return undefined;
    const { path: _path, ...rest } = data;
    data = { ...rest, key } as Record<string, unknown> & { type: string };
  }
  return data as unknown as AgentRecord;
}
