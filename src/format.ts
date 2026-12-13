import type { CatalogApi, LinearPricingOffer, PricingOffer } from './types.js';

export function formatUsd(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'USD unknown';
  }
  return `USD ${formatUsdNumber(value)}`;
}

/** Catalog prices are quoted at this shared rate; a run is still billed per request. */
const REQUEST_RATE_LABEL = '/1k req';

/**
 * A per-1,000-request rate in USD.
 *
 * Two decimals is exact here, not a rounding: one internal credit is $0.00001
 * and lane prices are whole credits, so a rate for a thousand requests is always
 * a whole number of cents. `formatUsd` pads sub-dollar amounts to four decimals
 * because a per-request charge really is that small, which would print the
 * cheapest 39 of the catalog's rates as `USD 0.9000/1k req`.
 */
function formatRateUsd(value: number): string {
  return `USD ${value.toFixed(2)}`;
}

export function formatCatalogPrice(api: CatalogApi): string {
  return formatPricingOffer(api.pricing.from);
}

// Catalog prices are quoted per 1,000 requests because most of the catalog costs
// a fraction of a cent per call. The rate is the gateway's published
// maxPer1kUsd, never maxUsd scaled here. A metered offer keeps its per-item rate
// per item, which is what the customer's `limit` actually moves.
export function formatPricingOffer(offer: PricingOffer): string {
  const rate = `${formatRateUsd(offer.maxPer1kUsd)}${REQUEST_RATE_LABEL}`;
  const filePart = offer.filePrice
    ? `${formatUsd(offer.filePrice.baseUsd)} + ${formatUsd(offer.filePrice.perGbUsd)} per GB of the file, at most `
    : '';
  if (offer.model !== 'flat' && offer.rates) {
    return `${filePart}${formatRatedTerms(offer, offer.rates)}; overall at most ${rate}`;
  }
  const terms = offer.model === 'flat'
    ? rate
    : `${rate} (${formatUsd(offer.baseUsd)} + ${formatUsd(offer.perUnitUsd)}/${offer.unit})`;
  return filePart ? `${filePart}${terms}` : `${offer.model === 'flat' ? 'from' : 'up to'} ${terms}`;
}

// The per-call cap depends on the chosen value, so every value's rate is shown,
// cheapest first with equal prices in value order; no single rate stands for all.
function formatRatedTerms(offer: LinearPricingOffer, rates: NonNullable<LinearPricingOffer['rates']>): string {
  const values = Object.entries(rates.perUnitUsd)
    .sort(([a, aUsd], [b, bUsd]) => aUsd - bUsd || (a < b ? -1 : a > b ? 1 : 0))
    .map(([value, usd]) => `${value} ${formatUsd(usd)}`);
  return `${formatUsd(offer.baseUsd)} + the chosen ${rates.field}'s rate per ${offer.unit} (${values.join(', ')})`;
}

export function printTable(rows: string[][]): string {
  if (rows.length === 0) {
    return '';
  }
  const widths = rows[0].map((_, index) => Math.max(...rows.map((row) => row[index]?.length ?? 0)));
  return rows
    .map((row) => row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join('  ').trimEnd())
    .join('\n');
}

// formatUsdNumber keeps every digit the gateway sends (it bills in units of
// $0.00001), so sub-cent spend stays visible at any balance. Sub-dollar amounts
// show at least four decimals and larger ones at least two.
function formatUsdNumber(value: number): string {
  if (value === 0) {
    return '0.00';
  }
  const [whole, fraction = ''] = value.toFixed(6).split('.');
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(Math.abs(value) < 1 ? 4 : 2, '0')}`;
}
