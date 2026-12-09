import type { AnyApiClient } from './api.js';
import { CliError } from './errors.js';
import { formatUsd } from './format.js';
import { writeLine, type CommandContext } from './io.js';
import { buildRunOutputPath, keptHintLine, prepareRunIdempotency, stripLargeResultHint, summarizeRun, writeRunOutput } from './run.js';
import type { RunResult } from './types.js';

export interface PageOptions {
  maxPages: number;
  idempotencyKey?: string;
  maxCostUsd?: string;
}

// parseMaxPages reads --max-pages, a positive whole number of pages.
export function parseMaxPages(value: string): number {
  const pages = Number(value);
  if (!Number.isInteger(pages) || pages < 1) {
    throw new CliError('--max-pages must be a positive integer.');
  }
  return pages;
}

// runPages runs a SKU and follows its `nextCursor` (passed back as the `cursor`
// input) for up to maxPages pages. Every page is a separately billed run, so
// each one is saved to its own file the moment it arrives: a later page that
// fails never costs the pages already paid for. The total is printed even then.
export async function runPages(
  ctx: CommandContext,
  client: AnyApiClient,
  sku: string,
  input: unknown,
  options: PageOptions,
): Promise<void> {
  let saved = 0;
  let totalUsd = 0;
  let pageInput = input;
  let remaining: string | undefined;
  await requireCursorInput(client, sku);
  try {
    while (saved < options.maxPages) {
      const page = saved + 1;
      const prepared = prepareRunIdempotency(sku, pageInput, pageKey(options.idempotencyKey, page));
      const result = stripLargeResultHint(await client.run(sku, prepared.input, {
        idempotencyKey: prepared.idempotencyKey,
        maxCostUsd: options.maxCostUsd,
      }) as RunResult);
      const outputPath = buildRunOutputPath(sku, new Date(), ctx.cwd);
      await writeRunOutput(result, outputPath);
      saved = page;
      totalUsd += typeof result.costUsd === 'number' ? result.costUsd : 0;
      writeLine(ctx.stdout, `page ${page}`);
      writeLine(ctx.stdout, summarizeRun(result, outputPath, ctx.cwd));
      const hintLine = keptHintLine(result);
      if (hintLine) writeLine(ctx.stderr, hintLine);
      remaining = nextCursor(result);
      if (!remaining) break;
      pageInput = { ...(isRecord(input) ? input : {}), cursor: remaining };
    }
  } finally {
    writeLine(ctx.stdout, `pages: ${saved}, total costUsd: ${formatUsd(totalUsd)}`);
  }
  if (remaining) {
    writeLine(ctx.stdout, 'More pages remain: the last saved file has the nextCursor to continue from.');
  }
}

// requireCursorInput refuses paging, before anything is paid for, on a SKU
// whose published input schema has no `cursor` property: it continues through
// another field, and passing `cursor` would fail every page after the first.
async function requireCursorInput(client: AnyApiClient, sku: string): Promise<void> {
  const schema = (await client.describe(sku)).inputSchema;
  const properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : undefined;
  if (!properties || !('cursor' in properties)) {
    throw new CliError(
      `--max-pages follows nextCursor through the cursor input, and ${sku} has no cursor input. Run it without --max-pages and pass its own paging field yourself.`,
    );
  }
}

// pageKey keeps an explicit idempotency key meaningful per page: page 1 uses
// it as given and later pages get their own derived key, so resuming the same
// command replays every page instead of colliding on one key. Without an
// explicit key each page gets a fresh random one.
function pageKey(key: string | undefined, page: number): string | undefined {
  if (key === undefined || key === 'auto' || page === 1) return key;
  return `${key}-page-${page}`;
}

function nextCursor(result: RunResult): string | undefined {
  const output = isRecord(result.output) ? result.output : undefined;
  const data = output && isRecord(output.data) ? output.data : undefined;
  const cursor = data?.nextCursor;
  return typeof cursor === 'string' && cursor !== '' ? cursor : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
