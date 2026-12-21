import { access, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_URL } from './constants.js';
import { CliError } from './errors.js';
import type { CommandContext } from './io.js';
import { writeLine } from './io.js';

const execFileAsync = promisify(execFile);

export type AgentId = 'claude' | 'cursor' | 'codex' | 'windsurf';

export interface AgentDefinition {
  id: AgentId;
  label: string;
  homeName: string;
  skillsDirName: string;
  command?: string;
}

export interface AgentDetection extends AgentDefinition {
  detected: boolean;
  homePath: string;
  commandFound: boolean;
}

export const AGENTS: AgentDefinition[] = [
  { id: 'claude', label: 'Claude Code', homeName: '.claude', skillsDirName: 'skills', command: 'claude' },
  { id: 'cursor', label: 'Cursor', homeName: '.cursor', skillsDirName: 'skills' },
  { id: 'codex', label: 'Codex', homeName: '.codex', skillsDirName: 'skills' },
  { id: 'windsurf', label: 'Windsurf', homeName: '.windsurf', skillsDirName: 'skills' },
];

export async function detectAgents(ctx: CommandContext): Promise<AgentDetection[]> {
  return Promise.all(
    AGENTS.map(async (agent) => {
      const homePath = join(ctx.homeDir, agent.homeName);
      const homeExists = await pathExists(homePath);
      const commandFound = agent.command ? await hasCommand(agent.command) : true;
      const detected = agent.id === 'claude' ? homeExists && commandFound : homeExists;
      return { ...agent, detected, homePath, commandFound };
    }),
  );
}

export async function installSkillsForAgents(agents: AgentDetection[]): Promise<string[]> {
  const source = skillsSourceDir();
  const installed: string[] = [];
  for (const agent of agents) {
    const skillsRoot = join(agent.homePath, agent.skillsDirName);
    await mkdir(skillsRoot, { recursive: true });
    for (const skillName of ['anyapi-onboarding', 'anyapi-discover', 'anyapi-run']) {
      await cp(join(source, skillName), join(skillsRoot, skillName), { recursive: true, force: true });
    }
    installed.push(`${agent.label}: ${skillsRoot}`);
  }
  return installed;
}

// Every entry is the address alone. The server lists its tools and answers the
// catalog ones without a credential, and the agent signs in for the rest. A
// header would have to name ANYAPI_API_KEY, which init never sets: it saves the
// key to the config file. Claude Code also turns its sign-in off when it finds
// an Authorization header.
export async function configureMcp(agents: AgentDetection[], options: { yes?: boolean }): Promise<string[]> {
  const results: string[] = [];
  for (const agent of agents) {
    // Where Windsurf keeps its file depends on the system and the build. Only its
    // own menu opens the right one, so its entry is always added by hand.
    if (agent.id === 'windsurf') {
      results.push(`${agent.label} (choose "Open MCP config file" in its MCP menu)\n${mcpSnippet(agent.id)}`);
      continue;
    }
    if (!options.yes) {
      results.push(`${agent.label}\n${mcpSnippet(agent.id)}`);
      continue;
    }
    if (agent.id === 'claude' && agent.commandFound) {
      // `mcp add` refuses a name it already has, so take the old entry out, as
      // the file patches below do.
      await execFileAsync('claude', ['mcp', 'remove', 'anyapi', '--scope', 'local']).catch(() => undefined);
      await execFileAsync('claude', ['mcp', 'add', 'anyapi', '--transport', 'http', MCP_URL]);
      results.push(`${agent.label}: registered MCP server with claude mcp add`);
      continue;
    }
    if (agent.id === 'codex') {
      const target = join(agent.homePath, 'config.toml');
      await patchTomlMcp(target);
      results.push(`${agent.label}: patched ${target}`);
      continue;
    }
    if (agent.id === 'cursor') {
      const target = join(agent.homePath, 'mcp.json');
      await patchJsonMcp(target);
      results.push(`${agent.label}: patched ${target}`);
    }
  }
  return results;
}

export function printAgentDetection(ctx: CommandContext, detections: AgentDetection[]): void {
  for (const agent of detections) {
    const status = agent.detected ? 'detected' : 'not detected';
    writeLine(ctx.stdout, `${agent.label}: ${status}`);
  }
}

export function mcpSnippet(agent: AgentId): string {
  if (agent === 'claude') {
    return `claude mcp add anyapi --transport http ${MCP_URL}`;
  }
  if (agent === 'codex') {
    return [`[mcp_servers.anyapi]`, `url = "${MCP_URL}"`].join('\n');
  }
  return JSON.stringify({ mcpServers: { anyapi: { url: MCP_URL } } }, null, 2);
}

function skillsSourceDir(): string {
  return fileURLToPath(new URL('../skills', import.meta.url));
}

async function patchJsonMcp(target: string): Promise<void> {
  const root = parseMcpFile(target, await readTextFile(target));
  const mcpServers = isRecord(root.mcpServers) ? root.mcpServers : {};
  root.mcpServers = { ...mcpServers, anyapi: { url: MCP_URL } };
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(root, null, 2)}\n`, 'utf8');
}

// A file we cannot parse still holds the person's other servers, so it is never
// written over.
function parseMcpFile(target: string, text: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) return parsed;
  } catch {
    // Reported below with the file's name.
  }
  throw new CliError(`${target} is not valid JSON, so it was left as it is. Add this to it by hand:\n${mcpSnippet('cursor')}`);
}

async function patchTomlMcp(target: string): Promise<void> {
  const block = mcpSnippet('codex');
  const current = await readTextFile(target);
  const pattern = /\[mcp_servers\.anyapi\][\s\S]*?(?=\n\s*\[|$)/;
  const next = pattern.test(current) ? current.replace(pattern, block) : `${current.trimEnd()}\n\n${block}\n`;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, next.startsWith('\n') ? next.slice(1) : next, 'utf8');
}

async function readTextFile(target: string): Promise<string> {
  try {
    return await readFile(target, 'utf8');
  } catch {
    return '';
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function hasCommand(command: string): Promise<boolean> {
  try {
    await execFileAsync('sh', ['-lc', `command -v ${command}`]);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
