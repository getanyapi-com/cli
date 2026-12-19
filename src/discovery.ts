import type {
  CatalogApi,
  CatalogResponse,
  DiscoveryLane,
  DiscoveryPricing,
  FilePrice,
  PricingOffer,
  PricingRates,
  SearchResponse,
} from './types.js';
import { readLaneEvidence } from './evidence.js';

export function readCatalogResponse(value: unknown): CatalogResponse {
  assertSafeDiscovery(value, 'catalog');
  const record = requireRecord(value, 'catalog');
  if (!Array.isArray(record.apis)) {
    throw contractError('catalog');
  }
  return { apis: record.apis.map(mapDiscoveryApi) };
}

export function readSearchResponse(value: unknown): SearchResponse {
  assertSafeDiscovery(value, 'search');
  const record = requireRecord(value, 'search');
  if (!Array.isArray(record.results)) {
    throw contractError('search');
  }
  const total = finiteNumber(record.total);
  const ranking = readRanking(record.ranking);
  if (total === undefined || total < 0 || !Number.isInteger(total) || !ranking) {
    throw contractError('search');
  }
  const results = record.results.map(mapDiscoveryApi);
  if (results.some((result) => result.relevance === undefined)) {
    throw contractError('search');
  }
  return {
    results,
    total,
    ranking,
  };
}

export function readDiscoveryApi(value: unknown): CatalogApi {
  assertSafeDiscovery(value, 'API');
  return mapDiscoveryApi(value);
}

function mapDiscoveryApi(value: unknown): CatalogApi {
  const record = requireRecord(value, 'API');
  const slug = stringValue(record.slug);
  const category = stringValue(record.category);
  const name = stringValue(record.name);
  const description = stringValue(record.description);
  const pricing = readPricing(record.pricing);
  if (
    !slug
    || !category
    || !name
    || description === undefined
    || record.provider !== 'AnyAPI'
    || !pricing
  ) {
    throw contractError('API');
  }

  const id = stringValue(record.id);
  const platformId = stringValue(record.platformId);
  const lanes = record.lanes === undefined ? undefined : readLanes(record.lanes);
  const relevance = finiteNumber(record.relevance);
  const highlightFields = record.highlightFields === undefined
    ? undefined
    : readHighlightFields(record.highlightFields);
  const failover = optionalBoolean(record, 'failover', 'API');
  const excludesCallerDelay = optionalBoolean(record, 'excludesCallerDelay', 'API');

  return {
    ...(id ? { id } : {}),
    ...(platformId ? { platformId } : {}),
    slug,
    category,
    name,
    description,
    provider: record.provider,
    pricing,
    ...(lanes !== undefined ? { lanes } : {}),
    ...(hasOwn(record, 'inputSchema') ? { inputSchema: record.inputSchema } : {}),
    ...(hasOwn(record, 'outputSchema') ? { outputSchema: record.outputSchema } : {}),
    ...(typeof record.heavy === 'boolean' ? { heavy: record.heavy } : {}),
    ...(typeof record.tryEligible === 'boolean' ? { tryEligible: record.tryEligible } : {}),
    ...(failover !== undefined ? { failover } : {}),
    ...(excludesCallerDelay !== undefined ? { excludesCallerDelay } : {}),
    ...(relevance !== undefined ? { relevance } : {}),
    ...(highlightFields !== undefined ? { highlightFields } : {}),
  };
}

function readPricing(value: unknown): DiscoveryPricing | undefined {
  const record = asRecord(value);
  const from = readOffer(record?.from);
  const failoverMaxUsd = usdNumber(record?.failoverMaxUsd);
  const failoverMaxPer1kUsd = usdNumber(record?.failoverMaxPer1kUsd);
  if (!from || failoverMaxUsd === undefined || failoverMaxPer1kUsd === undefined) {
    return undefined;
  }
  return { from, failoverMaxUsd, failoverMaxPer1kUsd };
}

// Every static price arrives in both denominations: maxUsd for one request and
// maxPer1kUsd for 1,000 of them. Both are read from the wire and neither is
// derived here, because scaling dollars in binary floating point turns the
// published 96.6 into 96.60000000000001 on 20 of the live catalog's prices.
// `rates` and `filePrice` are optional; present but malformed invalidates the
// offer, as a malformed required price term does.
function readOffer(value: unknown): PricingOffer | undefined {
  const record = asRecord(value);
  const model = stringValue(record?.model);
  const unit = stringValue(record?.unit);
  const maxUsd = usdNumber(record?.maxUsd);
  const maxPer1kUsd = usdNumber(record?.maxPer1kUsd);
  if (!record || maxUsd === undefined || maxPer1kUsd === undefined) {
    return undefined;
  }
  const filePrice = hasOwn(record, 'filePrice') ? readFilePrice(record.filePrice) : null;
  if (filePrice === undefined) {
    return undefined;
  }
  const fileTerms = filePrice ? { filePrice } : {};
  if (model === 'flat' && unit === 'request') {
    return { model, unit, maxUsd, maxPer1kUsd, ...fileTerms };
  }
  const baseUsd = usdNumber(record.baseUsd);
  const perUnitUsd = usdNumber(record.perUnitUsd);
  const rates = hasOwn(record, 'rates') ? readRates(record.rates) : null;
  if (model === 'linear' && unit && baseUsd !== undefined && perUnitUsd !== undefined && rates !== undefined) {
    return { model, unit, baseUsd, perUnitUsd, maxUsd, maxPer1kUsd, ...(rates ? { rates } : {}), ...fileTerms };
  }
  return undefined;
}

function readFilePrice(value: unknown): FilePrice | undefined {
  const record = asRecord(value);
  const baseUsd = usdNumber(record?.baseUsd);
  const perGbUsd = usdNumber(record?.perGbUsd);
  return baseUsd !== undefined && perGbUsd !== undefined ? { baseUsd, perGbUsd } : undefined;
}

function readRates(value: unknown): PricingRates | undefined {
  const record = asRecord(value);
  const field = stringValue(record?.field);
  const billedUnit = stringValue(record?.billedUnit);
  const billedPerUnit = countValue(record?.billedPerUnit);
  const addedBilledUnits = countValue(record?.addedBilledUnits);
  const prices = asRecord(record?.perUnitUsd);
  if (!field || !billedUnit || billedPerUnit === undefined || addedBilledUnits === undefined || !prices) {
    return undefined;
  }
  const perUnitUsd: Record<string, number> = {};
  for (const [option, price] of Object.entries(prices)) {
    const usd = usdNumber(price);
    if (usd === undefined) {
      return undefined;
    }
    perUnitUsd[option] = usd;
  }
  return { field, perUnitUsd, billedUnit, billedPerUnit, addedBilledUnits };
}

function readLanes(value: unknown): DiscoveryLane[] {
  if (!Array.isArray(value)) {
    throw contractError('API lanes');
  }
  return value.map((candidate) => {
    const record = requireRecord(candidate, 'API lane');
    const pricing = readOffer(record.pricing);
    if (!pricing) {
      throw contractError('API lane');
    }
    const health = record.health === undefined ? undefined : readHealth(record.health);
    const evidence = readLaneEvidence(record);
    return {
      ...(evidence.source ? { source: evidence.source } : {}),
      pricing,
      ...(health ? { health } : {}),
      ...evidence,
    };
  });
}

function readHealth(value: unknown): DiscoveryLane['health'] {
  const record = requireRecord(value, 'API lane health');
  const window = stringValue(record.window);
  const uptimePct = finiteNumber(record.uptimePct);
  const latencyP50Ms = finiteNumber(record.latencyP50Ms);
  const requests = finiteNumber(record.requests);
  if (!window || uptimePct === undefined || latencyP50Ms === undefined || requests === undefined) {
    throw contractError('API lane health');
  }
  return { window, uptimePct, latencyP50Ms, requests };
}

function readHighlightFields(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw contractError('search highlight fields');
  }
  return value.map((candidate) => {
    const record = requireRecord(candidate, 'search highlight field');
    const path = stringValue(record.path);
    const type = stringValue(record.type);
    const why = stringValue(record.why);
    return {
      ...(path !== undefined ? { path } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(why !== undefined ? { why } : {}),
    };
  });
}

function assertSafeDiscovery(value: unknown, subject: string): void {
  if (Array.isArray(value)) {
    value.forEach((child) => assertSafeDiscovery(child, subject));
    return;
  }
  const record = asRecord(value);
  if (!record) {
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    const lower = key.toLowerCase();
    if (lower.includes('credit')) {
      throw contractError(subject);
    }
    if (lower === 'provider' && child !== 'AnyAPI') {
      throw contractError(subject);
    }
    assertSafeDiscovery(child, subject);
  }
}

function readRanking(value: unknown): SearchResponse['ranking'] | undefined {
  return value === 'semantic' || value === 'keyword' ? value : undefined;
}

function requireRecord(value: unknown, subject: string): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) {
    throw contractError(subject);
  }
  return record;
}

function contractError(subject: string): Error {
  return new Error(`Invalid AnyAPI ${subject} discovery response.`);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function usdNumber(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  return parsed !== undefined && parsed >= 0 ? parsed : undefined;
}

function countValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
  subject: string,
): boolean | undefined {
  if (!hasOwn(record, key)) {
    return undefined;
  }
  if (typeof record[key] !== 'boolean') {
    throw contractError(subject);
  }
  return record[key];
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}
