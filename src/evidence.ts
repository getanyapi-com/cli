// Reads what discovery detail publishes about each source beyond its price: its
// public identity, and the two measured objects `fills` (per-field fill counts)
// and `observed` (measured capabilities). All three are optional. A capability
// name this CLI does not know is dropped, so a new measurement needs no release.
import type {
  DiscoveryLane,
  LaneSource,
  ObservedCapability,
  SourceFills,
  SourceObserved,
} from './types.js';

const KNOWN_CAPABILITIES = new Set(['redirect_links', 'page_depth']);

export function readLaneEvidence(record: Record<string, unknown>): Partial<DiscoveryLane> {
  const source = record.source === undefined ? undefined : readSource(record.source);
  const fills = record.fills === undefined || record.fills === null ? undefined : readFills(record.fills);
  const observed = record.observed === undefined || record.observed === null
    ? undefined
    : readObserved(record.observed);
  return {
    ...(source ? { source } : {}),
    ...(fills ? { fills } : {}),
    ...(observed ? { observed } : {}),
  };
}

function readSource(value: unknown): LaneSource {
  const record = requireRecord(value, 'API lane source');
  const id = text(record.id);
  const name = text(record.name);
  if (!id || !name) throw evidenceError('API lane source');
  return { id, name };
}

function readFills(value: unknown): SourceFills {
  const record = requireRecord(value, 'API lane fills');
  const window = text(record.window);
  const since = text(record.since);
  const unit = text(record.unit);
  const records = count(record.records);
  if (!window || !since || !unit || records === undefined || !Array.isArray(record.fields)) {
    throw evidenceError('API lane fills');
  }
  const fields = record.fields.map((candidate) => {
    const field = requireRecord(candidate, 'API lane fills');
    const name = text(field.field);
    const served = count(field.records);
    const filled = count(field.filled);
    if (!name || served === undefined || filled === undefined) throw evidenceError('API lane fills');
    return { field: name, records: served, filled };
  });
  return { window, since, unit, records, fields };
}

function readObserved(value: unknown): SourceObserved {
  const record = requireRecord(value, 'API lane observed');
  const window = text(record.window);
  const since = text(record.since);
  if (!window || !since || !Array.isArray(record.capabilities)) throw evidenceError('API lane observed');
  const capabilities = record.capabilities.flatMap((candidate): ObservedCapability[] => {
    const item = requireRecord(candidate, 'API lane observed');
    const capability = text(item.capability);
    if (capability === undefined) throw evidenceError('API lane observed');
    if (!KNOWN_CAPABILITIES.has(capability)) return [];
    const attempts = count(item.attempts);
    const matched = count(item.matched);
    const condition = item.condition === undefined ? undefined : text(item.condition);
    const bucket = item.bucket === undefined ? undefined : text(item.bucket);
    if (
      attempts === undefined
      || matched === undefined
      || (item.condition !== undefined && condition === undefined)
      || (item.bucket !== undefined && bucket === undefined)
    ) {
      throw evidenceError('API lane observed');
    }
    return [{
      capability: capability as ObservedCapability['capability'],
      ...(condition !== undefined ? { condition } : {}),
      ...(bucket !== undefined ? { bucket } : {}),
      attempts,
      matched,
    }];
  });
  return { window, since, capabilities };
}

function requireRecord(value: unknown, subject: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw evidenceError(subject);
  return value as Record<string, unknown>;
}

function evidenceError(subject: string): Error {
  return new Error(`Invalid AnyAPI ${subject} discovery response.`);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}
