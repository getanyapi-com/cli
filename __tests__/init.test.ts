import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCommand } from '../src/commands.js';
import { configureMcp, mcpSnippet, AGENTS, type AgentDetection, type AgentId } from '../src/init.js';
import type { CommandContext } from '../src/io.js';

const MCP = 'https://api.getanyapi.com/mcp';
let home = '';

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'anyapi-init-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('MCP setup', () => {
  // init saves the key to the config file and never sets ANYAPI_API_KEY, so an
  // entry that names the variable is dead: Codex will not start it, and Claude
  // Code sends the literal text and turns its own sign-in off.
  it('writes the bare address for every agent', async () => {
    await configureMcp([agent('codex'), agent('cursor')], { yes: true });

    expect((await readFile(join(home, '.codex/config.toml'), 'utf8')).trim()).toBe(`[mcp_servers.anyapi]\nurl = "${MCP}"`);
    expect(JSON.parse(await readFile(join(home, '.cursor/mcp.json'), 'utf8'))).toEqual({ mcpServers: { anyapi: { url: MCP } } });
    for (const { id } of AGENTS) {
      expect(mcpSnippet(id)).toContain(MCP);
      expect(mcpSnippet(id)).not.toMatch(/ANYAPI_API_KEY|Authorization/);
    }
  });

  it('repairs an entry an older version left behind and keeps the other servers', async () => {
    await mkdir(join(home, '.codex'), { recursive: true });
    await writeFile(join(home, '.codex/config.toml'),
      `model = "m"\n\n[mcp_servers.anyapi]\nurl = "${MCP}"\nbearer_token_env_var = "ANYAPI_API_KEY"\n\n  [mcp_servers.other]\n  url = "https://other.test"\n`);
    await configureMcp([agent('codex')], { yes: true });

    const config = await readFile(join(home, '.codex/config.toml'), 'utf8');
    expect(config).not.toContain('bearer_token_env_var');
    expect(config).toContain('model = "m"');
    expect(config).toContain('[mcp_servers.other]\n  url = "https://other.test"');
  });

  // Windsurf reads no file at a place we can name, so nothing may claim one was patched.
  it('hands the Windsurf entry over instead of writing a file Windsurf does not read', async () => {
    const [line] = await configureMcp([agent('windsurf')], { yes: true });

    expect(line).toContain('Open MCP config file');
    expect(line).toContain(MCP);
    await expect(readdir(join(home, '.windsurf'))).rejects.toThrow('ENOENT');
  });

  it('never writes over a file it cannot parse', async () => {
    const target = join(home, '.cursor/mcp.json');
    const original = '{ "mcpServers": { "other": { "url": "https://other.test" }, } } // mine';
    await mkdir(join(home, '.cursor'), { recursive: true });
    await writeFile(target, original);

    await expect(configureMcp([agent('cursor')], { yes: true })).rejects.toThrow(target);
    expect(await readFile(target, 'utf8')).toBe(original);
  });
});

describe('init and the bundled skills', () => {
  it('leaves them out when there is no terminal to ask in, and says how to add them', async () => {
    const output = await init({});

    expect(await skillsIn('.cursor')).toEqual([]);
    expect(output).toContain('Skills not installed.');
    expect(output).toContain('anyapi setup skills');
  });

  it('installs them without asking under --yes', async () => {
    await init({ yes: true });

    expect(await skillsIn('.cursor')).toEqual(['anyapi-discover', 'anyapi-onboarding', 'anyapi-run']);
  });
});

function agent(id: AgentId): AgentDetection {
  const definition = AGENTS.find((candidate) => candidate.id === id)!;
  return { ...definition, detected: true, commandFound: true, homePath: join(home, definition.homeName) };
}

async function init(options: { yes?: boolean }): Promise<string> {
  await mkdir(join(home, '.cursor'), { recursive: true });
  const stdout = new PassThrough();
  const ctx: CommandContext = {
    cwd: home, homeDir: home, env: { ANYAPI_API_KEY: 'aa_live_x' },
    stdin: new PassThrough(), stdout, stderr: new PassThrough(),
  };
  await initCommand(ctx, {}, options);
  return String(stdout.read());
}

async function skillsIn(agentHome: string): Promise<string[]> {
  return readdir(join(home, agentHome, 'skills')).then((names) => names.sort(), () => []);
}
