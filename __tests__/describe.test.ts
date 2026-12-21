import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { describeCommand } from '../src/commands.js';
import { endOnClosedPipe, type CommandContext } from '../src/io.js';

const offer = { model: 'flat', unit: 'request', maxUsd: 0.001, maxPer1kUsd: 1 };
const inputSchema = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] };
const definition = {
  slug: 'reddit.search', category: 'social', name: 'Reddit Search', description: 'Search posts.', provider: 'AnyAPI',
  pricing: { from: offer, failoverMaxUsd: 0.002, failoverMaxPer1kUsd: 2 },
  lanes: [{ pricing: offer, source: { id: 'apify', name: 'Apify' } }],
  inputSchema,
  outputSchema: {
    type: 'object',
    properties: {
      found: { type: 'boolean' },
      data: {
        oneOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: {
              posts: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, author: { type: 'object', properties: { name: { type: 'string' } } } } } },
              nextCursor: { type: ['string', 'null'] },
            },
          },
        ],
      },
    },
  },
};

describe('describe', () => {
  it('prints the input schema, the price and the output field paths by default', async () => {
    const { stdout, stderr } = await run({});

    expect(stdout.inputSchema).toEqual(inputSchema);
    expect(stdout.pricing).toEqual(definition.pricing);
    expect(stdout.outputFields).toEqual(['found', 'data.posts[].title', 'data.posts[].author.name', 'data.nextCursor']);
    expect(stdout).not.toHaveProperty('outputSchema');
    expect(stdout).not.toHaveProperty('lanes');
    expect(stderr).toContain('--full');
  });

  it('prints the whole definition with --full', async () => {
    const { stdout, stderr } = await run({ full: true });

    expect(stdout.outputSchema).toEqual(definition.outputSchema);
    expect(stdout.lanes).toHaveLength(1);
    expect(stdout).not.toHaveProperty('outputFields');
    expect(stderr).toBe('');
  });
});

describe('a reader that stops early', () => {
  it('ends the output quietly, and still raises any other write error', () => {
    const stream = new PassThrough();
    const codes: number[] = [];
    endOnClosedPipe(stream, (code) => codes.push(code));

    stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    expect(codes).toEqual([0]);
    expect(() => stream.emit('error', Object.assign(new Error('disk full'), { code: 'ENOSPC' }))).toThrow('disk full');
  });
});

async function run(options: { full?: boolean }): Promise<{ stdout: Record<string, unknown>; stderr: string }> {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const ctx: CommandContext = {
    cwd: '/tmp', homeDir: '/tmp', env: {}, stdin: new PassThrough(), stdout, stderr,
    fetchImpl: async () => Response.json(definition),
  };
  await describeCommand(ctx, 'reddit.search', options);
  return { stdout: JSON.parse(String(stdout.read())), stderr: String(stderr.read() ?? '') };
}
