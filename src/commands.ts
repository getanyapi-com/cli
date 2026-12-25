import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getConfigPath, mergeConfig } from './config.js';
import { AnyApiClient } from './api.js';
import { API_KEY_ENV, CONFIG_DIR_NAME, KEYLESS_SIGNUP_URL } from './constants.js';
import { CliError } from './errors.js';
import { JqEvalError } from './jq.js';
import { resolveApiKey } from './auth.js';
import { formatCatalogPrice, formatUsd, printTable } from './format.js';
import {
  buildRunOutputPath,
  formatIdempotencyError,
  formatTrialCapMessage,
  isTrialCapReached,
  keptHintLine,
  localRereadHint,
  parseMaxCost,
  parseRunInput,
  prepareRunIdempotency,
  stripLargeResultHint,
  summarizeRun,
  writeRunOutput,
} from './run.js';
import { hasShapeFlags, shapeAndJq, type ShapeRequest } from './shape.js';
import { resolveLastFile } from './view.js';
import { shortDefinition } from './describe.js';
import { configureMcp, detectAgents, installSkillsForAgents, printAgentDetection, type AgentDetection } from './init.js';
import { promptYesNo, writeLine, type CommandContext } from './io.js';
import { deviceLoginCommand, type DeviceLoginDependencies } from './login.js';
import { pendingUpgradeFrom } from './connect.js';
import { parseMaxPages, runPages } from './pages.js';
import type { AnyApiConfig, CatalogApi, RequestSnapshot, RunResult, SignupResponse } from './types.js';

interface ShapeCliOptions {
  fields?: string;
  maxItems?: string;
  summary?: boolean;
  jq?: string;
}

export interface GlobalOptions {
  apiKey?: string;
}

export async function signupCommand(ctx: CommandContext, options: { label?: string; showKey?: boolean }): Promise<void> {
  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const signup = await client.signup({ label: options.label });
  await saveSignup(ctx, signup);
  writeLine(ctx.stdout, `Free trial: ${formatUsd(signup.capUsd)} of requests, no account created.`);
  writeLine(ctx.stdout, `Self-expires in 7 days (${signup.expiresAt}) if never upgraded.`);
  if (signup.notice) {
    writeLine(ctx.stdout, signup.notice);
  }
  writeLine(ctx.stdout, 'When the trial budget runs out, run anyapi connect to upgrade past it.');
  if (options.showKey) {
    writeLine(ctx.stdout, `API key: ${signup.secret}`);
  } else {
    writeLine(ctx.stdout, 'API key saved to ~/.anyapi/config.json. Re-run with --show-key only if you need to reveal it.');
  }
}

export async function loginCommand(
  ctx: CommandContext,
  options: { apiKey?: string },
  dependencies: DeviceLoginDependencies = {},
): Promise<void> {
  if (!options.apiKey) {
    await deviceLoginCommand(ctx, dependencies);
    return;
  }
  await mergeConfig({
    apiKey: options.apiKey,
    refreshToken: undefined,
    accessTokenExpiresAt: undefined,
    oauthClientId: undefined,
    scope: undefined,
    keyId: undefined,
    capUsd: undefined,
    expiresAt: undefined,
    verificationStatus: undefined,
    clientId: undefined,
    pendingUpgrade: undefined,
  }, getConfigPath(ctx.homeDir));
  writeLine(ctx.stdout, 'AnyAPI key saved to ~/.anyapi/config.json.');
}

export async function searchCommand(
  ctx: CommandContext,
  query: string | undefined,
  options: { category?: string; platform?: string } = {},
): Promise<void> {
  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const results = await client.search({ query, category: options.category, platform: options.platform });
  writeCatalogTable(ctx, results.results);
}

export async function listCommand(ctx: CommandContext, options: { category?: string }): Promise<void> {
  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const catalog = await client.catalog({ category: options.category });
  writeCatalogTable(ctx, catalog.apis);
}

export async function describeCommand(ctx: CommandContext, sku: string, options: { full?: boolean } = {}): Promise<void> {
  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const api = await client.describe(sku);
  writeLine(ctx.stdout, JSON.stringify(options.full ? api : shortDefinition(api), null, 2));
  if (!options.full) {
    writeLine(ctx.stderr, 'For the output schema and the price and fill counts of each source, add --full.');
  }
}

export async function runCommand(
  ctx: CommandContext,
  global: GlobalOptions,
  sku: string,
  options: ShapeCliOptions & {
    input?: string;
    inputFile?: string;
    idempotencyKey?: string;
    output?: string;
    json?: boolean;
    noWait?: boolean;
    maxPages?: string;
    maxCost?: string;
  },
): Promise<void> {
  const input = await parseRunInput(options);
  const shape = parseShapeRequest(options);
  const maxCostUsd = parseMaxCost(options.maxCost);
  if (options.maxPages !== undefined) {
    const maxPages = parseMaxPages(options.maxPages);
    if (options.noWait || options.json || options.output || hasShapeFlags(shape)) {
      throw new CliError('--max-pages saves each page to its own file: use it without --no-wait, --json, -o, or shape flags, then slice pages with anyapi view.');
    }
    const client = await runClient(ctx, global);
    try {
      await runPages(ctx, client, sku, input, { maxPages, idempotencyKey: options.idempotencyKey, maxCostUsd });
    } catch (error) {
      throw await runFailure(ctx, error);
    }
    return;
  }
  const client = await runClient(ctx, global);
  const prepared = prepareRunIdempotency(sku, input, options.idempotencyKey);

  let result: RunResult | RequestSnapshot;
  let acceptedRequestId: string | undefined;
  const onInterrupt = () => {
    if (acceptedRequestId) writeLine(ctx.stderr, `Resume with: anyapi requests wait ${acceptedRequestId}`);
    process.exit(130);
  };
  try {
    result = stripLargeResultHint(await client.run(sku, prepared.input, {
      idempotencyKey: prepared.idempotencyKey,
      maxCostUsd,
      noWait: options.noWait,
      onAccepted: (snapshot) => {
        acceptedRequestId = snapshot.requestId;
        process.once('SIGINT', onInterrupt);
      },
    }) as RunResult);
  } catch (error) {
    throw await runFailure(ctx, error);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }

  if (isRequestSnapshot(result)) {
    const rendered = JSON.stringify(result, null, options.json ? 0 : 2);
    writeLine(ctx.stdout, rendered);
    if (!options.json) writeLine(ctx.stdout, `Resume with: anyapi requests wait ${result.requestId}`);
    return;
  }

  const hintLine = keptHintLine(result);
  if (hintLine) writeLine(ctx.stderr, hintLine);
  const shaped = hasShapeFlags(shape);
  const target = shapeTarget(result);

  // --json: print to stdout, write no file. Shaped when shape flags are set, else
  // the full envelope.
  if (options.json) {
    const view = shaped ? await evalShape(target, shape) : result;
    writeLine(ctx.stdout, JSON.stringify(view));
    return;
  }

  // Always save the FULL result, then print the 3-line summary.
  const outputPath = options.output ?? buildRunOutputPath(sku, new Date(), ctx.cwd);
  await writeRunOutput(result, outputPath);
  writeLine(ctx.stdout, summarizeRun(result, outputPath, ctx.cwd));

  // Shape flags: also print the locally shaped view (pretty). No shape flags: a
  // one-line nudge to re-slice the saved file for free when it is large.
  if (shaped) {
    writeLine(ctx.stdout, JSON.stringify(await evalShape(target, shape), null, 2));
    return;
  }
  const hint = localRereadHint(result, sku);
  if (hint) {
    writeLine(ctx.stdout, hint);
  }
}

// runFailure turns a failed run into the error the CLI reports. A trial that
// ran out saves the device authorization the 402 carried for `anyapi connect`.
async function runFailure(ctx: CommandContext, error: unknown): Promise<unknown> {
  const idempotencyMessage = formatIdempotencyError(error);
  if (idempotencyMessage) {
    return new CliError(idempotencyMessage);
  }
  if (isTrialCapReached(error)) {
    const pendingUpgrade = pendingUpgradeFrom(error.body);
    if (pendingUpgrade) await mergeConfig({ pendingUpgrade }, getConfigPath(ctx.homeDir));
    writeLine(ctx.stderr, formatTrialCapMessage(error));
    return new CliError('trial_cap_reached');
  }
  return error;
}

export async function getRequestCommand(ctx: CommandContext, global: GlobalOptions, requestId: string): Promise<void> {
  const auth = await requireApiKey(ctx, global);
  const client = new AnyApiClient({ apiKey: auth.apiKey, fetchImpl: ctx.fetchImpl });
  writeLine(ctx.stdout, JSON.stringify(await client.getRequest(requestId), null, 2));
}

export async function waitRequestCommand(ctx: CommandContext, global: GlobalOptions, requestId: string): Promise<void> {
  const auth = await requireApiKey(ctx, global);
  const client = new AnyApiClient({ apiKey: auth.apiKey, fetchImpl: ctx.fetchImpl });
  writeLine(ctx.stdout, JSON.stringify(await client.waitRequest(requestId), null, 2));
}

const isRequestSnapshot = (value: RunResult | RequestSnapshot): value is RequestSnapshot =>
  typeof value.requestId === 'string' && typeof value.status === 'string';

export async function viewCommand(
  ctx: CommandContext,
  path: string | undefined,
  options: ShapeCliOptions & { last?: string | boolean; json?: boolean },
): Promise<void> {
  const filePath = await resolveViewPath(ctx, path, options.last);
  const doc = parseEnvelope(await readFile(filePath, 'utf8'), filePath);
  const shape = parseShapeRequest(options);
  // jq/fields target the `output` envelope ({found, data}) when the file is a run
  // envelope, matching server-side jq semantics; otherwise shape the whole document.
  const target = isRecord(doc) && 'output' in doc ? doc.output : doc;
  const view = hasShapeFlags(shape) ? await evalShape(target, shape) : target;
  writeLine(ctx.stdout, options.json ? JSON.stringify(view) : JSON.stringify(view, null, 2));
}

export async function balanceCommand(ctx: CommandContext, global: GlobalOptions): Promise<void> {
  const auth = await requireApiKey(ctx, global);
  const client = new AnyApiClient({ apiKey: auth.apiKey, fetchImpl: ctx.fetchImpl });
  const balance = await client.balance();
  writeLine(ctx.stdout, formatBalance(balance));
}

export async function initCommand(ctx: CommandContext, global: GlobalOptions, options: { all?: boolean; yes?: boolean }): Promise<void> {
  const auth = await resolveApiKey({
    apiKey: global.apiKey,
    env: ctx.env,
    configPath: getConfigPath(ctx.homeDir),
    fetchImpl: ctx.fetchImpl,
  });
  if (auth.source === 'missing') {
    await maybeSignup(ctx, true);
  }
  writeLine(ctx.stdout, 'If anyapi is not on your PATH, use npx -y anyapi-cli@latest for each command, e.g. npx -y anyapi-cli@latest search reddit.');
  const agents = await findAgents(ctx, options);
  if (agents.length === 0) return;
  const names = agents.map((agent) => agent.label).join(', ');
  // The skills change how a person's agents behave in every later session, so
  // that is theirs to say. Without a terminal to ask in, they are left out.
  if (options.yes || await promptYesNo(ctx, `Install the AnyAPI skills for ${names}, so they can use AnyAPI in later sessions?`)) {
    await installSkills(ctx, agents);
  } else {
    writeLine(ctx.stdout, `Skills not installed. To let ${names} use AnyAPI in later sessions, run: anyapi setup skills`);
  }
  writeLine(ctx.stdout, options.yes ? 'MCP setup:' : 'MCP setup snippets:');
  (await configureMcp(agents, { yes: options.yes })).forEach((line) => writeLine(ctx.stdout, line));
  writeLine(ctx.stdout, 'Over MCP, finding and pricing APIs needs no sign-in, and runs are free from a small daily allowance. To go beyond it, sign in from the agent (/mcp in Claude Code, codex mcp login anyapi for Codex).');
}

export async function setupSkillsCommand(ctx: CommandContext, options: { all?: boolean }): Promise<void> {
  const agents = await findAgents(ctx, options);
  if (agents.length > 0) await installSkills(ctx, agents);
}

async function findAgents(ctx: CommandContext, options: { all?: boolean }): Promise<AgentDetection[]> {
  const detections = await detectAgents(ctx);
  printAgentDetection(ctx, detections);
  const agents = options.all ? detections : detections.filter((agent) => agent.detected);
  if (agents.length === 0) {
    writeLine(ctx.stdout, 'No installed agents found. Re-run with --all to create skill directories.');
  }
  return agents;
}

async function installSkills(ctx: CommandContext, agents: AgentDetection[]): Promise<void> {
  writeLine(ctx.stdout, 'Installed skills:');
  (await installSkillsForAgents(agents)).forEach((line) => writeLine(ctx.stdout, `- ${line}`));
}

// runClient is the client of a run. With no key anywhere it runs free, from a
// small daily allowance, and says on stderr how to go on; stdout stays the result.
async function runClient(ctx: CommandContext, global: GlobalOptions): Promise<AnyApiClient> {
  const auth = await resolveApiKey({
    apiKey: global.apiKey,
    env: ctx.env,
    configPath: getConfigPath(ctx.homeDir),
    fetchImpl: ctx.fetchImpl,
  });
  if (!auth.apiKey) {
    writeLine(ctx.stderr, `No key found, so this run is free, from a small daily allowance. To keep using AnyAPI, create a free account: ${KEYLESS_SIGNUP_URL}, then run anyapi login.`);
  }
  return new AnyApiClient({ apiKey: auth.apiKey, fetchImpl: ctx.fetchImpl });
}

// Exported so sibling command modules resolve a key through exactly this path,
// including its offer to mint a trial key rather than dead-ending.
export async function requireApiKey(ctx: CommandContext, global: GlobalOptions): Promise<{ apiKey: string; config: AnyApiConfig }> {
  const auth = await resolveApiKey({
    apiKey: global.apiKey,
    env: ctx.env,
    configPath: getConfigPath(ctx.homeDir),
    fetchImpl: ctx.fetchImpl,
  });
  if (auth.apiKey) {
    return { apiKey: auth.apiKey, config: auth.config };
  }
  const signedUp = await maybeSignup(ctx);
  if (signedUp.apiKey) {
    return { apiKey: signedUp.apiKey, config: signedUp.config };
  }
  throw new CliError(`No AnyAPI key found. Run anyapi signup or set ${API_KEY_ENV}.`);
}

async function maybeSignup(ctx: CommandContext, force?: boolean): Promise<{ apiKey?: string; config: AnyApiConfig }> {
  const shouldSignup = force === true ? true : await promptYesNo(ctx, 'No AnyAPI key found. Mint a free AnyAPI trial key now?');
  if (!shouldSignup) {
    return { config: {} };
  }
  const client = new AnyApiClient({ fetchImpl: ctx.fetchImpl });
  const signup = await client.signup({ label: 'anyapi-cli' });
  const config = await saveSignup(ctx, signup);
  writeLine(ctx.stdout, `Minted a free AnyAPI trial key: ${formatUsd(signup.capUsd)} of requests, no account, self-expires in 7 days.`);
  if (signup.notice) {
    writeLine(ctx.stdout, signup.notice);
  }
  writeLine(ctx.stdout, 'When the trial budget runs out, run anyapi connect to upgrade past it.');
  return { apiKey: signup.secret, config };
}

async function saveSignup(ctx: CommandContext, signup: SignupResponse): Promise<AnyApiConfig> {
  return mergeConfig(
    {
      apiKey: signup.secret,
      keyId: signup.keyId,
      capUsd: signup.capUsd,
      clientId: signup.clientId,
      expiresAt: signup.expiresAt,
      verificationStatus: signup.verificationStatus,
      refreshToken: undefined,
      accessTokenExpiresAt: undefined,
      oauthClientId: undefined,
      scope: undefined,
      pendingUpgrade: undefined,
    },
    getConfigPath(ctx.homeDir),
  );
}

function writeCatalogTable(ctx: CommandContext, apis: CatalogApi[]): void {
  const rows = [['sku', 'name', 'price']];
  for (const api of apis) {
    rows.push([api.slug, api.name, formatCatalogPrice(api)]);
  }
  writeLine(ctx.stdout, printTable(rows));
}

function parseShapeRequest(options: ShapeCliOptions): ShapeRequest {
  const parsed: ShapeRequest = {};
  if (options.fields) {
    const fields = options.fields.split(',').map((field) => field.trim()).filter(Boolean);
    if (fields.length > 0) {
      parsed.fields = fields;
    }
  }
  if (options.maxItems !== undefined) {
    const value = Number(options.maxItems);
    if (!Number.isInteger(value) || value < 0) {
      throw new CliError('--max-items must be a non-negative integer.');
    }
    parsed.maxItems = value;
  }
  if (options.summary) {
    parsed.summary = true;
  }
  if (options.jq) {
    parsed.jq = options.jq;
  }
  return parsed;
}

// evalShape applies local shaping and turns a jq failure into a CliError so the
// message surfaces once on stderr with a non-zero exit. The full paid result is
// already safe on disk, so nothing is wasted.
async function evalShape(target: unknown, shape: ShapeRequest): Promise<unknown> {
  try {
    return await shapeAndJq(target, shape);
  } catch (error) {
    if (error instanceof JqEvalError) {
      throw new CliError(error.message);
    }
    throw error;
  }
}

function shapeTarget(result: RunResult): unknown {
  return result.output !== undefined ? result.output : result;
}

async function resolveViewPath(ctx: CommandContext, path: string | undefined, last: string | boolean | undefined): Promise<string> {
  if (path) {
    return path;
  }
  const sku = typeof last === 'string' ? last : undefined;
  const dir = join(ctx.cwd, CONFIG_DIR_NAME);
  const found = await resolveLastFile(dir, sku);
  if (!found) {
    throw new CliError(sku ? `No saved runs for ${sku} in ${dir}.` : `No saved runs in ${dir}. Run a SKU first.`);
  }
  return found;
}

function parseEnvelope(raw: string, source: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError(`Invalid JSON in ${source}: ${message}`);
  }
}

function formatBalance(value: unknown): string {
  if (isRecord(value)) {
    const candidate = value.balanceUsd ?? value.availableUsd ?? value.usd ?? value.balance;
    return `Balance: ${formatUsd(typeof candidate === 'number' ? candidate : undefined)}`;
  }
  return `Balance: ${formatUsd(undefined)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
