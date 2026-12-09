import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { requestsListCommand, transactionsCommand, usageCommand } from '../src/account.js';
import { balanceCommand } from '../src/commands.js';
import type { CommandContext } from '../src/io.js';
import type { FetchLike } from '../src/types.js';

describe('spend audit commands', () => {
  it.each([
    ['requests list', (ctx: CommandContext) => requestsListCommand(ctx, { apiKey: 'aa_at_x' }, { limit: '20', before: '1765000000000' }),
      'https://api.getanyapi.com/v1/requests?limit=20&before=1765000000000'],
    ['usage', (ctx: CommandContext) => usageCommand(ctx, { apiKey: 'aa_at_x' }, { days: '7' }),
      'https://api.getanyapi.com/v1/usage?days=7'],
    ['transactions', (ctx: CommandContext) => transactionsCommand(ctx, { apiKey: 'aa_at_x' }, {}),
      'https://api.getanyapi.com/v1/transactions'],
  ])('%s reads its gateway route and prints the JSON unchanged', async (_name, command, expectedUrl) => {
    const body = { requests: [{ id: 'r1', sku: 'reddit.search', costUsd: 0.00123 }], nextCursor: null };
    let url = '';
    let authorization = '';
    const ctx = commandContext(async (input, init) => {
      url = String(input);
      authorization = new Headers(init?.headers).get('Authorization') ?? '';
      return Response.json(body);
    });

    await command(ctx);

    expect(url).toBe(expectedUrl);
    expect(authorization).toBe('Bearer aa_at_x');
    expect(JSON.parse(ctx.stdout.read()?.toString())).toEqual(body);
  });
});

describe('balance', () => {
  it('shows every digit the gateway returns above one dollar', async () => {
    const ctx = commandContext(async () => Response.json({ usd: 12.34567 }));
    await balanceCommand(ctx, { apiKey: 'aa_live_x' });
    expect(ctx.stdout.read()?.toString().trim()).toBe('Balance: USD 12.34567');
  });
});

function commandContext(fetchImpl: FetchLike): CommandContext {
  return {
    cwd: '/tmp',
    homeDir: '/tmp',
    env: {},
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    fetchImpl,
  };
}
