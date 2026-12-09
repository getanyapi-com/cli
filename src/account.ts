import { AnyApiClient } from './api.js';
import { requireApiKey, type GlobalOptions } from './commands.js';
import { API_KEY_ENV } from './constants.js';
import { CliError } from './errors.js';
import { writeLine, type CommandContext } from './io.js';

export interface PageCliOptions {
  limit?: string;
  before?: string;
}

// The spend audit commands print the gateway's JSON as it arrives, so an agent
// reads exactly the request, usage, and wallet records the dashboard shows.

// The request list shows each request's input, so the gateway keeps it closed to
// OAuth sign-ins (aa_at_ tokens); only an account API key may read it. The CLI
// says so instead of sending a request that can only be refused.
export async function requestsListCommand(ctx: CommandContext, global: GlobalOptions, options: PageCliOptions): Promise<void> {
  const auth = await requireApiKey(ctx, global);
  if (auth.apiKey.startsWith('aa_at_')) {
    throw new CliError(
      `Listing requests needs an account API key, because it shows request inputs. Store one with anyapi login --api-key <key>, or set ${API_KEY_ENV}.`,
    );
  }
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
