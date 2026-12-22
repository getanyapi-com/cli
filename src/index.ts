#!/usr/bin/env node
import { Command } from "commander";
import {
  balanceCommand,
  describeCommand,
  initCommand,
  getRequestCommand,
  listCommand,
  loginCommand,
  runCommand,
  searchCommand,
  setupSkillsCommand,
  signupCommand,
  viewCommand,
  waitRequestCommand,
  type GlobalOptions,
} from "./commands.js";
import { connectCommand } from "./connect.js";
import { requestsListCommand, transactionsCommand, usageCommand } from "./account.js";
import { feedbackCommand, reportBugCommand } from "./feedback.js";
import { CliError } from "./errors.js";
import { defaultContext, endOnClosedPipe } from "./io.js";
import { normalizeRunCLIOptions } from "./run.js";
import { VERSION } from "./version.js";

const program = new Command();
const ctx = defaultContext();
endOnClosedPipe(ctx.stdout);

program
  .name("anyapi")
  .description("Official CLI for AnyAPI.")
  .option(
    "--api-key <apiKey>",
    "AnyAPI API key. Overrides ANYAPI_API_KEY and local config.",
  )
  .version(VERSION);

program
  .command("signup")
  .description("Mint a free AnyAPI trial key and save it locally.")
  .option("--label <label>", "Label for the generated key.")
  .option("--show-key", "Print the generated secret key once.")
  .action((options) => run(() => signupCommand(ctx, options)));

program
  .command("login")
  .description(
    "Sign in with cross-device OAuth, or store an existing key with --api-key.",
  )
  .option(
    "--api-key <apiKey>",
    "Store an existing AnyAPI API key instead of starting OAuth.",
  )
  .action((options) =>
    run(() =>
      loginCommand(ctx, { apiKey: options.apiKey ?? globalOptions().apiKey }),
    ),
  );

program
  .command("search")
  .description("Search the public AnyAPI catalog.")
  .argument("[query]", "Search query. Optional when --category or --platform is given.")
  .option("--category <category>", "Filter by category.")
  .option("--platform <platform>", "Filter by platform.")
  .action((query, options) => run(() => searchCommand(ctx, query, options)));

program
  .command("list")
  .description("List APIs in the public AnyAPI catalog.")
  .option("--category <category>", "Filter by category.")
  .action((options) => run(() => listCommand(ctx, options)));

program
  .command("describe")
  .description("Print an API's input schema, output fields and USD price. No key needed.")
  .argument("<sku>", "API SKU.")
  .option("--full", "Also print the output schema and the price and fill counts of each source.")
  .action((sku, options) => run(() => describeCommand(ctx, sku, options)));

program
  .command("run")
  .description(
    "Save the full result by default. Use --json for stdout only, with no file for anyapi view.",
  )
  .argument("<sku>", "API SKU.")
  .option("--input <json>", "JSON input body.")
  .option("-i, --input-file <file>", "Read JSON input from a file.")
  .option(
    "--idempotency-key <key>",
    'Deduplicate this run with an explicit key, or use "auto" for a random per-invocation key.',
  )
  .option(
    "--no-wait",
    "Return a durable request ID immediately instead of polling for completion.",
  )
  .option(
    "--jq <expr>",
    "Local jq expression over the result output ({found, data}). Applied to stdout only.",
  )
  .option(
    "--fields <fields>",
    "Local: comma-separated fields to keep in each result item (stdout only).",
  )
  .option(
    "--max-items <count>",
    "Local: cap result items shown on stdout (the saved file keeps all).",
  )
  .option(
    "--summary",
    "Local: print a structural summary of the result on stdout.",
  )
  .option(
    "--max-pages <count>",
    "Follow nextCursor (as the cursor input) for up to this many pages. Each page is billed and saved to its own file.",
  )
  .option(
    "--max-cost <usd>",
    "Price ceiling in USD for each run (each page with --max-pages): sources that charge more are skipped, and the run is refused with no charge if none is left.",
  )
  .option("-o, --output <path>", "Output path for the full result JSON.")
  .option(
    "--json",
    "Print the (shaped) JSON to stdout instead of writing a file.",
  )
  .action((sku, options) =>
    run(() =>
      runCommand(ctx, globalOptions(), sku, normalizeRunCLIOptions(options)),
    ),
  );

const requests = program
  .command("requests")
  .description("Inspect and resume durable requests.");
requests
  .command("list")
  .description("List recent requests with their outcome and USD cost, newest first (last 24 hours). Needs an account API key, not an OAuth sign-in.")
  .option("--limit <count>", "Requests per page.")
  .option("--before <cursor>", "The nextCursor from the previous page.")
  .action((options) => run(() => requestsListCommand(ctx, globalOptions(), options)));
requests
  .command("get")
  .argument("<requestId>")
  .action((id) => run(() => getRequestCommand(ctx, globalOptions(), id)));
requests
  .command("wait")
  .argument("<requestId>")
  .action((id) => run(() => waitRequestCommand(ctx, globalOptions(), id)));

program
  .command("view")
  .description("Re-shape a saved run file locally. Zero network, zero cost.")
  .argument(
    "[path]",
    "Path to a saved run file. Omit to use the newest saved run.",
  )
  .option(
    "--last [sku]",
    "Use the newest saved run (optionally for a specific SKU).",
  )
  .option(
    "--jq <expr>",
    "Local jq expression over the result output ({found, data}).",
  )
  .option(
    "--fields <fields>",
    "Comma-separated fields to keep in each result item.",
  )
  .option("--max-items <count>", "Cap the number of result items shown.")
  .option("--summary", "Print a structural summary of the result.")
  .option("--json", "Print compact JSON instead of pretty JSON.")
  .action((path, options) => run(() => viewCommand(ctx, path, options)));

program
  .command("balance")
  .description("Print the remaining USD balance.")
  .action(() => run(() => balanceCommand(ctx, globalOptions())));

program
  .command("usage")
  .description("Print USD spend per SKU and per day.")
  .option("--days <days>", "Window in days: 7, 30, or 90.")
  .action((options) => run(() => usageCommand(ctx, globalOptions(), options)));

program
  .command("transactions")
  .description("List wallet transactions in USD (top-ups and charges), newest first.")
  .option("--limit <count>", "Transactions per page.")
  .option("--before <cursor>", "The nextCursor from the previous page.")
  .action((options) => run(() => transactionsCommand(ctx, globalOptions(), options)));

program
  .command("report-bug")
  .description(
    "Tell AnyAPI something is broken: a wrong or empty result, a misleading error, a price that looks off. Free.",
  )
  .argument("<summary>", "One line saying what went wrong.")
  .option("--details <details>", "What you expected, what you got, what you tried.")
  .option("--sku <sku>", "The SKU this is about, e.g. instagram.reels_search.")
  .option(
    "--request-id <requestId>",
    "The requestId or resultId from the run that went wrong. The most useful thing you can attach.",
  )
  .option("--contact <email>", "Email to reply to. Supply one if you are on a trial key.")
  .action((summary, options) =>
    run(() => reportBugCommand(ctx, globalOptions(), summary, options)),
  );

program
  .command("feedback")
  .description(
    "Tell AnyAPI something that is not a defect: a missing API, a missing field, confusing docs. Free.",
  )
  .argument("<summary>", "One line of feedback.")
  .option("--details <details>", "What you were trying to accomplish.")
  .option("--sku <sku>", "The SKU this is about, if any.")
  .option("--request-id <requestId>", "A related requestId or resultId, if any.")
  .option("--contact <email>", "Email to reply to. Supply one if you are on a trial key.")
  .action((summary, options) =>
    run(() => feedbackCommand(ctx, globalOptions(), summary, options)),
  );

program
  .command("connect")
  .description(
    "Continue past the free trial with one human approval (OAuth device flow; works on remote machines).",
  )
  .action(() => run(() => connectCommand(ctx)));

program
  .command("init")
  .description(
    "Mint a free trial key if none exists, offer to install the bundled skills, and show MCP setup.",
  )
  .option("--all", "Target all supported agents, even if not detected.")
  .option(
    "--yes",
    "Install the skills and apply the MCP setup without asking.",
  )
  .action((options) => run(() => initCommand(ctx, globalOptions(), options)));

const setup = program.command("setup").description("Setup helpers.");
setup
  .command("skills")
  .description("Install bundled skills only.")
  .option("--all", "Target all supported agents, even if not detected.")
  .action((options) => run(() => setupSkillsCommand(ctx, options)));

await program.parseAsync(process.argv);

function globalOptions(): GlobalOptions {
  return program.opts<GlobalOptions>();
}

async function run(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof CliError) {
      if (error.message !== "trial_cap_reached") {
        ctx.stderr.write(`${error.message}\n`);
      }
      process.exitCode = error.exitCode;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
