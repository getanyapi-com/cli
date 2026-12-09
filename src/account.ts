import { AnyApiClient } from './api.js';
import { requireApiKey, type GlobalOptions } from './commands.js';
import { writeLine, type CommandContext } from './io.js';

export interface PageCliOptions {
  limit?: string;
  before?: string;
}

// The spend audit commands print the gateway's JSON as it arrives, so an agent
// reads exactly the request, usage, and wallet records the dashboard shows.

export async function requestsListCommand(ctx: CommandContext, global: GlobalOptions, options: PageCliOptions): Promise<void> {
  await printAccountRead(ctx, global, 'requests', { limit: options.limit, before: options.before });
}

export async function usageCommand(ctx: CommandContext, global: GlobalOptions, options: { days?: string }): Promise<void> {
  await printAccountRead(ctx, global, 'usage', { days: options.days });
}

export async function transactionsCommand(ctx: CommandContext, global: GlobalOptions, options: PageCliOptions): Promise<void> {
  await printAccountRead(ctx, global, 'transactions', { limit: options.limit, before: options.before });
}

async function printAccountRead(
  ctx: CommandContext,
  global: GlobalOptions,
  path: 'requests' | 'usage' | 'transactions',
  params: Record<string, string | undefined>,
): Promise<void> {
  const auth = await requireApiKey(ctx, global);
  const client = new AnyApiClient({ apiKey: auth.apiKey, fetchImpl: ctx.fetchImpl });
  writeLine(ctx.stdout, JSON.stringify(await client.accountRead(path, params), null, 2));
}
