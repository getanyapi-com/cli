import { describe, expect, it } from 'vitest';
import { AnyApiClient } from '../src/api.js';
import { formatCatalogPrice, formatPricingOffer } from '../src/format.js';
import type { FetchLike } from '../src/types.js';

const catalogResponse = {
  apis: [{
    id: 'reddit.search',
    slug: 'reddit.search',
    category: 'social',
    name: 'Reddit Search',
    description: 'Search Reddit',
    provider: 'AnyAPI',
    pricing: {
      from: {
        model: 'linear', unit: 'result', baseUsd: 0.00005, perUnitUsd: 0.0001, maxUsd: 0.004, maxPer1kUsd: 4,
      },
      failoverMaxUsd: 0.005,
      failoverMaxPer1kUsd: 5,
    },
    lanes: [{
      pricing: {
        model: 'linear', unit: 'result', baseUsd: 0.00005, perUnitUsd: 0.0001, maxUsd: 0.004, maxPer1kUsd: 4,
      },
      health: { window: '30d', uptimePct: 99.5, latencyP50Ms: 240, requests: 80 },
    }],
    tryEligible: true,
    failover: false,
  }],
};

describe('customer-safe discovery reader', () => {
  it('reads browse responses with discriminated nested USD pricing', async () => {
    let requested = '';
    const client = clientFor(catalogResponse, (url) => { requested = url; });
    const response = await client.catalog({ category: 'social' });

    const url = new URL(requested);
    expect(url.pathname).toBe('/catalog');
    expect(Object.fromEntries(url.searchParams)).toEqual({ category: 'social' });
    expect(response).toEqual(catalogResponse);
    expect(formatCatalogPrice(response.apis[0]!)).toBe(
      'up to USD 4.00/1k req (USD 0.00005 + USD 0.0001/result)',
    );
    expectCustomerSafe(response);
  });

  it('quotes the published per-1k rate instead of scaling the per-request price', async () => {
    // booking.search in the live catalog: 0.0966 * 1000 is 96.60000000000001,
    // so the displayed rate is only exact when the published field is read.
    const client = clientFor({
      apis: [{
        ...catalogResponse.apis[0],
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd: 0.0966, maxPer1kUsd: 96.6 },
          failoverMaxUsd: 0.0966,
          failoverMaxPer1kUsd: 96.6,
        },
        lanes: undefined,
      }],
    });

    const api = (await client.catalog()).apis[0]!;

    expect(api.pricing.from.maxPer1kUsd).toBe(96.6);
    expect(api.pricing.from.maxPer1kUsd).not.toBe(0.0966 * 1000);
    expect(api.pricing.failoverMaxPer1kUsd).toBe(96.6);
    expect(formatCatalogPrice(api)).toBe('from USD 96.60/1k req');
  });

  // A rate for a thousand requests is always a whole number of cents, because
  // one credit is $0.00001 and lane prices are whole credits. The shared
  // sub-dollar formatter pads to four decimals for real per-request charges,
  // which would print 39 of the live catalog's rates as `USD 0.9000/1k req`.
  it('prints a sub-dollar rate in cents rather than padded millionths', async () => {
    const client = clientFor({
      apis: [{
        ...catalogResponse.apis[0],
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd: 0.0009, maxPer1kUsd: 0.9 },
          failoverMaxUsd: 0.0009,
          failoverMaxPer1kUsd: 0.9,
        },
        lanes: undefined,
      }],
    });

    const api = (await client.catalog()).apis[0]!;

    expect(formatCatalogPrice(api)).toBe('from USD 0.90/1k req');
  });

  // youtube.video_download as the live gateway publishes it, plus filePrice.
  const videoDownloadOffer = {
    model: 'linear',
    unit: 'video minute',
    baseUsd: 0.00219,
    perUnitUsd: 0.00348,
    maxUsd: 30.12769,
    maxPer1kUsd: 30127.69,
    rates: {
      field: 'quality',
      perUnitUsd: { '1080p': 0.04184, '360p': 0.00348, '480p': 0.00603, '720p': 0.02379 },
      billedUnit: 'video second',
      billedPerUnit: 60,
      addedBilledUnits: 1,
    },
    filePrice: { baseUsd: 0.00219, perGbUsd: 0.12 },
  };

  it('keeps per-value rates and the file price on offers and prints them', async () => {
    const pricing = { from: videoDownloadOffer, failoverMaxUsd: 30.12769, failoverMaxPer1kUsd: 30127.69 };
    const client = clientFor({
      apis: [{ ...catalogResponse.apis[0], pricing, lanes: [{ pricing: videoDownloadOffer }] }],
    });

    const api = (await client.catalog()).apis[0]!;

    expect(api.pricing).toEqual(pricing);
    expect(api.lanes).toEqual([{ pricing: videoDownloadOffer }]);
    const rated = '(USD 0.00219 + USD 0.00348/video minute); '
      + 'quality: 360p USD 0.00348, 480p USD 0.00603, 720p USD 0.02379, 1080p USD 0.04184 per video minute';
    expect(formatCatalogPrice(api)).toBe(
      `USD 0.00219 + USD 0.1200 per GB of the file, at most USD 30127.69/1k req ${rated}`,
    );
    const { filePrice: _filePrice, ...ratedOnly } = api.pricing.from;
    expect(formatPricingOffer(ratedOnly)).toBe(`up to USD 30127.69/1k req ${rated}`);
  });

  it('rejects offers published without the per-1k rate', async () => {
    const client = clientFor({
      apis: [{
        ...catalogResponse.apis[0],
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd: 0.0966 },
          failoverMaxUsd: 0.0966,
          failoverMaxPer1kUsd: 96.6,
        },
      }],
    });

    await expect(client.catalog()).rejects.toThrow('Invalid AnyAPI API discovery response.');
  });

  it('accepts discovery from older gateways without optional routing booleans', async () => {
    const api = { ...catalogResponse.apis[0] };
    delete (api as Partial<typeof api>).failover;
    const client = clientFor({ apis: [api] });

    await expect(client.catalog()).resolves.toEqual({ apis: [api] });
  });

  it('uses dedicated ranked search and accepts only relevance and ranking', async () => {
    let requested = '';
    const client = clientFor({
      results: [{
        slug: 'amazon.product',
        platformId: 'amazon',
        name: 'Amazon Product',
        description: 'Get product details',
        category: 'shopping',
        provider: 'AnyAPI',
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd: 0.005, maxPer1kUsd: 5 },
          failoverMaxUsd: 0.006,
          failoverMaxPer1kUsd: 6,
        },
        relevance: 0.92,
        highlightFields: [{ path: 'items[].price', type: 'number' }],
      }],
      total: 1,
      ranking: 'semantic',
      futureEnvelopeField: true,
    }, (url) => { requested = url; });

    const response = await client.search({
      query: 'wireless headphones', category: 'shopping', platform: 'amazon', limit: 10,
    });

    const url = new URL(requested);
    expect(url.pathname).toBe('/catalog/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'wireless headphones',
      category: 'shopping',
      platform: 'amazon',
      limit: '10',
    });
    expect(response).toMatchObject({
      total: 1,
      ranking: 'semantic',
      results: [{
        slug: 'amazon.product',
        provider: 'AnyAPI',
        pricing: { from: { model: 'flat', unit: 'request', maxUsd: 0.005, maxPer1kUsd: 5 } },
        relevance: 0.92,
      }],
    });
    expect(response).not.toHaveProperty('futureEnvelopeField');
    expectCustomerSafe(response);
  });

  it('scopes a search without a query and omits q rather than sending it empty', async () => {
    let requested = '';
    const client = clientFor({ results: [], total: 0, ranking: 'semantic' }, (url) => { requested = url; });

    await client.search({ platform: 'reddit' });

    let url = new URL(requested);
    expect(url.pathname).toBe('/catalog/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ platform: 'reddit' });

    await client.search({ category: 'social', limit: 5 });

    url = new URL(requested);
    expect(Object.fromEntries(url.searchParams)).toEqual({ category: 'social', limit: '5' });
  });

  it('rejects a search naming no query, category, or platform without calling the gateway', async () => {
    let called = false;
    const client = clientFor({ results: [] }, () => { called = true; });

    await expect(client.search({})).rejects.toThrow('Search needs a query, --category, or --platform.');
    expect(called).toBe(false);
  });

  it('reads detail from the keyless public route and preserves schemas as opaque JSON', async () => {
    let authorization = '';
    let url = '';
    const body = {
      ...catalogResponse.apis[0],
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        'x-future-schema-keyword': { nested: true },
        providers: ['schema-vocabulary-value'],
      },
      outputSchema: { type: 'array' },
      heavy: true,
      excludesCallerDelay: true,
    };
    const client = clientFor(body, (requested) => { url = requested; }, (init) => {
      authorization = new Headers(init?.headers).get('Authorization') ?? '';
    }, true);

    const response = await client.describe('reddit.search');

    expect(url).toBe('https://api.example.test/public/try/reddit.search/schema');
    expect(authorization).toBe('');
    expect(response).toEqual(body);
    expectCustomerSafe(response);
  });

  it('ignores safe additive fields while trusting gateway-owned routing and pricing facts', async () => {
    const body = {
      futureEnvelopeField: 'ignored',
      apis: [{
        ...catalogResponse.apis[0],
        futureApiField: 'ignored',
        failover: true,
        excludesCallerDelay: true,
        pricing: {
          from: {
            model: 'linear',
            unit: 'result',
            baseUsd: 0.2,
            perUnitUsd: 0.3,
            maxUsd: 0.4,
            maxPer1kUsd: 400,
            futureOfferField: 'ignored',
          },
          failoverMaxUsd: 0.1,
          failoverMaxPer1kUsd: 100,
          futurePricingField: 'ignored',
        },
        lanes: [{
          futureLaneField: 'ignored',
          pricing: {
            model: 'flat',
            unit: 'request',
            maxUsd: 0.9,
            maxPer1kUsd: 900,
            futureOfferField: 'ignored',
          },
          health: {
            window: '7d',
            uptimePct: 42,
            latencyP50Ms: 123,
            requests: 1,
            futureHealthField: 'ignored',
          },
        }],
      }],
    };
    const client = clientFor(body);

    const response = await client.catalog();

    expect(response).toEqual({
      apis: [{
        ...catalogResponse.apis[0],
        failover: true,
        excludesCallerDelay: true,
        pricing: {
          from: {
            model: 'linear',
            unit: 'result',
            baseUsd: 0.2,
            perUnitUsd: 0.3,
            maxUsd: 0.4,
            maxPer1kUsd: 400,
          },
          failoverMaxUsd: 0.1,
          failoverMaxPer1kUsd: 100,
        },
        lanes: [{
          pricing: { model: 'flat', unit: 'request', maxUsd: 0.9, maxPer1kUsd: 900 },
          health: {
            window: '7d',
            uptimePct: 42,
            latencyP50Ms: 123,
            requests: 1,
          },
        }],
      }],
    });
  });

  it('projects known search highlight fields and ignores additive highlight metadata', async () => {
    const client = clientFor({
      results: [{
        slug: 'amazon.product',
        platformId: 'amazon',
        name: 'Amazon Product',
        description: 'Get product details',
        category: 'shopping',
        provider: 'AnyAPI',
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd: 0.005, maxPer1kUsd: 5 },
          failoverMaxUsd: 0.006,
          failoverMaxPer1kUsd: 6,
        },
        relevance: 0.92,
        highlightFields: [{
          path: 'items[].price',
          type: 'number',
          why: 'Price returned by the API.',
          futureHighlightField: 'ignored',
        }],
      }],
      total: 1,
      ranking: 'keyword',
    });

    const response = await client.search({ query: 'price' });

    expect(response.results[0]?.highlightFields).toEqual([{
      path: 'items[].price',
      type: 'number',
      why: 'Price returned by the API.',
    }]);
  });

  it.each([
    {
      name: 'credit metadata',
      mutate: (body: Record<string, unknown>) => ({ ...body, internalCredits: 500 }),
    },
    {
      name: 'case-insensitive nested credit metadata',
      mutate: (body: Record<string, unknown>) => ({
        ...body,
        inputSchema: { type: 'object', CreditScore: { type: 'number' } },
      }),
    },
    {
      name: 'non-AnyAPI provider metadata',
      mutate: (body: Record<string, unknown>) => ({ ...body, provider: 'hidden-upstream' }),
    },
    {
      name: 'nested non-AnyAPI provider metadata',
      mutate: (body: Record<string, unknown>) => ({
        ...body,
        inputSchema: { type: 'object', provider: 'hidden-upstream' },
      }),
    },
  ])('rejects forbidden discovery $name instead of rewriting it', async ({ mutate }) => {
    const client = clientFor(mutate({ ...catalogResponse.apis[0] }), undefined, undefined, true);

    await expect(client.describe('reddit.search')).rejects.toThrow(
      'Invalid AnyAPI API discovery response.',
    );
  });

  it('accepts empty lane arrays without treating them as a routing invariant', async () => {
    const accepted = clientFor({
      apis: [{ ...catalogResponse.apis[0], lanes: [] }],
    });
    await expect(accepted.catalog()).resolves.toMatchObject({ apis: [{ lanes: [] }] });
  });

  it.each([-0.01, Number.POSITIVE_INFINITY])('rejects invalid USD pricing: %s', async (maxUsd) => {
    const rejected = clientFor({
      apis: [{
        ...catalogResponse.apis[0],
        pricing: {
          from: { model: 'flat', unit: 'request', maxUsd, maxPer1kUsd: 10 },
          failoverMaxUsd: 0.01,
          failoverMaxPer1kUsd: 10,
        },
      },
      ],
    });

    await expect(rejected.catalog()).rejects.toThrow('Invalid AnyAPI API discovery response.');
  });

  it('rejects discovery entries without nested pricing', async () => {
    const client = clientFor({
      apis: [{
        slug: 'reddit.search',
        category: 'social',
        name: 'Reddit Search',
        description: 'Search Reddit',
        provider: 'AnyAPI',
      }],
    });

    await expect(client.catalog()).rejects.toThrow('Invalid AnyAPI API discovery response.');
  });
});

function expectCustomerSafe(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(expectCustomerSafe);
    return;
  }
  if (typeof value !== 'object' || value === null) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    expect(key.toLowerCase()).not.toContain('credit');
    if (key.toLowerCase() === 'provider') {
      expect(child).toBe('AnyAPI');
    }
    expectCustomerSafe(child);
  }
}

function clientFor(
  body: unknown,
  onUrl?: (url: string) => void,
  onInit?: (init?: RequestInit) => void,
  authenticated = false,
): AnyApiClient {
  const fetchImpl: FetchLike = async (input, init) => {
    onUrl?.(input.toString());
    onInit?.(init);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return new AnyApiClient({
    apiKey: authenticated ? 'aa_live_test' : undefined,
    fetchImpl,
    catalogUrl: 'https://api.example.test/catalog',
    restBaseUrl: 'https://api.example.test/v1',
  });
}
