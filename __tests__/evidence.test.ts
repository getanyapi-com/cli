import { describe, expect, it } from 'vitest';
import { AnyApiClient } from '../src/api.js';
import type { FetchLike } from '../src/types.js';

const offer = { model: 'flat', unit: 'request', maxUsd: 0.001, maxPer1kUsd: 1 };
const fills = {
  window: '30d',
  since: '2026-12-09',
  unit: 'record',
  records: 4834519,
  fields: [
    { field: 'link', records: 4834519, filled: 4834519 },
    { field: 'currency', records: 4834519, filled: 0 },
  ],
};
const observed = {
  window: '30d',
  since: '2026-12-19',
  capabilities: [
    { capability: 'page_depth', bucket: '1', attempts: 128, matched: 116 },
    { capability: 'page_depth', condition: 'has_site_operator', bucket: '1', attempts: 255, matched: 60 },
    { capability: 'redirect_links', attempts: 177, matched: 50 },
    { capability: 'future_measure', attempts: 9, matched: 9 },
  ],
};

function detail(lanes: unknown[]) {
  return {
    slug: 'google.search',
    category: 'search',
    name: 'Google Search',
    description: 'Search Google',
    provider: 'AnyAPI',
    pricing: { from: offer, failoverMaxUsd: 0.001, failoverMaxPer1kUsd: 1 },
    lanes,
    inputSchema: {},
    outputSchema: {},
  };
}

function describeWith(lanes: unknown[]) {
  const fetchImpl: FetchLike = async () => new Response(JSON.stringify(detail(lanes)), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  return new AnyApiClient({ fetchImpl }).describe('google.search');
}

describe('describe shows each source with its measured evidence', () => {
  it('reads source, fills and observed, dropping unknown capability names', async () => {
    const api = await describeWith([{
      source: { id: 'prismcrawl', name: 'PrismCrawl', kind: 'brand', artworkKey: 'prismcrawl' },
      pricing: offer,
      fills,
      observed,
    }]);
    expect(api.lanes).toEqual([{
      source: { id: 'prismcrawl', name: 'PrismCrawl' },
      pricing: offer,
      fills,
      observed: { ...observed, capabilities: observed.capabilities.slice(0, 3) },
    }]);
    expect(Object.keys(api.lanes![0]!)).toEqual(['source', 'pricing', 'fills', 'observed']);
  });

  it('leaves absent or null evidence out', async () => {
    const api = await describeWith([{ pricing: offer, fills: null }]);
    expect(api.lanes).toEqual([{ pricing: offer }]);
  });

  it('rejects a malformed known shape', async () => {
    await expect(describeWith([{ pricing: offer, fills: { ...fills, records: -1 } }]))
      .rejects.toThrow('Invalid AnyAPI API lane fills discovery response.');
    await expect(describeWith([{
      pricing: offer,
      observed: { ...observed, capabilities: [{ capability: 'page_depth', attempts: 'x', matched: 0 }] },
    }])).rejects.toThrow('Invalid AnyAPI API lane observed discovery response.');
  });
});
