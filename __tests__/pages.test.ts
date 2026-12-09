import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { runCommand } from '../src/commands.js';
import type { CommandContext } from '../src/io.js';
import type { FetchLike } from '../src/types.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('run --max-pages', () => {
  it('follows nextCursor, saves every page, and prints per-page and total cost', async () => {
    const pages = [
      { cursor: 'c2', cost: 0.0012 },
      { cursor: 'c3', cost: 0.0012 },
      { cursor: null, cost: 0.0011 },
    ];
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const ctx = await commandContext(async (input, init) => {
      urls.push(String(input));
      bodies.push(JSON.parse(String(init?.body)));
      const page = pages[bodies.length - 1];
      return Response.json({
        output: { found: true, data: { comments: [{ id: bodies.length }], nextCursor: page.cursor } },
        provider: 'AnyAPI',
        costUsd: page.cost,
        items: 1,
      });
    });

    await runCommand(ctx, { apiKey: 'aa_live_test' }, 'reddit.post_comments', {
      input: '{"url":"https://www.reddit.com/r/x/comments/abc/"}',
      maxPages: '5',
      maxCost: '0.002',
    });

    expect(bodies).toEqual([
      { url: 'https://www.reddit.com/r/x/comments/abc/' },
      { url: 'https://www.reddit.com/r/x/comments/abc/', cursor: 'c2' },
      { url: 'https://www.reddit.com/r/x/comments/abc/', cursor: 'c3' },
    ]);
    expect(urls.every((url) => new URL(url).searchParams.get('max_cost_usd') === '0.002')).toBe(true);
    expect(await savedFiles(ctx)).toHaveLength(3);
    const stdout = ctx.stdout.read()?.toString() ?? '';
    expect(stdout).toContain('page 3');
    expect(stdout).toContain('pages: 3, total costUsd: USD 0.0035');
    expect(stdout).not.toContain('More pages remain');
  });

  it('stops at the page limit and says more pages remain', async () => {
    const ctx = await commandContext(async () => Response.json({
      output: { found: true, data: { comments: [], nextCursor: 'more' } }, costUsd: 0.001, items: 0,
    }));

    await runCommand(ctx, { apiKey: 'aa_live_test' }, 'reddit.post_comments', { input: '{}', maxPages: '2' });

    expect(await savedFiles(ctx)).toHaveLength(2);
    const stdout = ctx.stdout.read()?.toString() ?? '';
    expect(stdout).toContain('pages: 2, total costUsd: USD 0.0020');
    expect(stdout).toContain('More pages remain');
  });

  it('keeps every paid page on disk when a later page fails', async () => {
    let calls = 0;
    const ctx = await commandContext(async () => {
      calls += 1;
      return calls === 1
        ? Response.json({ output: { found: true, data: { comments: [], nextCursor: 'c2' } }, costUsd: 0.001, items: 0 })
        : Response.json({ error: 'all providers failed' }, { status: 502 });
    });

    await expect(runCommand(ctx, { apiKey: 'aa_live_test' }, 'reddit.post_comments', { input: '{}', maxPages: '3' }))
      .rejects.toThrow('all providers failed');

    const files = await savedFiles(ctx);
    expect(files).toHaveLength(1);
    expect(JSON.parse(await readFile(join(ctx.cwd, '.anyapi', files[0]), 'utf8')).costUsd).toBe(0.001);
    expect(ctx.stdout.read()?.toString()).toContain('pages: 1, total costUsd: USD 0.0010');
  });

  it('rejects a page limit that is not a positive integer', async () => {
    const ctx = await commandContext(async () => { throw new Error('must not run'); });
    await expect(runCommand(ctx, { apiKey: 'aa_live_test' }, 'reddit.search', { maxPages: '0' }))
      .rejects.toThrow('--max-pages must be a positive integer.');
  });
});

async function savedFiles(ctx: CommandContext): Promise<string[]> {
  return readdir(join(ctx.cwd, '.anyapi'));
}

async function commandContext(fetchImpl: FetchLike): Promise<CommandContext> {
  const dir = await mkdtemp(join(tmpdir(), 'anyapi-pages-'));
  tempDirs.push(dir);
  return {
    cwd: dir,
    homeDir: dir,
    env: {},
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    fetchImpl,
  };
}
