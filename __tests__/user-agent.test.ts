import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AnyApiClient } from '../src/api.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

describe('User-Agent', () => {
  it('names the CLI and its package version on every gateway request', async () => {
    const sent: Array<Record<string, string>> = [];
    const client = new AnyApiClient({
      apiKey: 'aa_test',
      fetchImpl: async (_input, init) => {
        sent.push((init?.headers ?? {}) as Record<string, string>);
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const ignore = () => undefined;
    const calls: Array<() => Promise<unknown>> = [
      () => client.signup({}),
      () => client.oauthMetadata('https://api.getanyapi.com/.well-known/oauth-authorization-server'),
      () => client.registerClient('https://api.getanyapi.com/oauth/register', { clientName: 'c', redirectUris: [] }),
      () => client.authorizeDevice('https://api.getanyapi.com/oauth/device', { client_id: 'c' }),
      () => client.exchangeToken('https://api.getanyapi.com/oauth/token', {}),
      () => client.catalog(),
      () => client.search({ query: 'x' }),
      () => client.describe('a.b'),
      () => client.run('a.b', {}),
      () => client.getRequest('req_1'),
      () => client.accountRead('usage', {}),
      () => client.balance(),
      () => client.submitReport('feedback', { summary: 's' }),
    ];
    for (const call of calls) await call().catch(ignore);

    expect(sent).toHaveLength(calls.length);
    for (const headers of sent) {
      const userAgents = Object.entries(headers).filter(([name]) => name.toLowerCase() === 'user-agent');
      expect(userAgents).toEqual([['User-Agent', `anyapi-cli/${manifest.version}`]]);
    }
  });
});
