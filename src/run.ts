import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { ApiError, CliError } from "./errors.js";
import { formatUsd } from "./format.js";
import type { RunResult } from "./types.js";

export interface ParseInputOptions {
  input?: string;
  inputFile?: string;
}

export function normalizeRunCLIOptions<
  T extends { wait?: boolean; noWait?: boolean },
>(options: T): T & { noWait: boolean } {
  return {
    ...options,
    noWait: options.noWait === true || options.wait === false,
  };
}

export async function parseRunInput(
  options: ParseInputOptions,
): Promise<unknown> {
  if (options.input && options.inputFile) {
    throw new CliError("Use either --input or --input-file, not both.");
  }
  if (options.inputFile) {
    return parseJson(
      await readFile(options.inputFile, "utf8"),
      options.inputFile,
    );
  }
  if (options.input) {
    return parseJson(options.input, "--input");
  }
  return {};
}

export function prepareRunIdempotency(
  _sku: string,
  input: unknown,
  option: string | undefined,
  _date = new Date(),
): { input: unknown; idempotencyKey?: string } {
  if (option === undefined || option === "auto") {
    const canonicalInput = canonicalizeJson(input);
    return {
      input: canonicalInput,
      idempotencyKey: `anyapi-auto-${randomUUID()}`,
    };
  }
  if (
    option.length === 0 ||
    Buffer.byteLength(option, "utf8") > 255 ||
    /[^\x21-\x7e]/.test(option)
  ) {
    throw new CliError(
      "--idempotency-key must be 1 to 255 visible ASCII characters.",
    );
  }
  return { input, idempotencyKey: option };
}

export function buildRunOutputPath(
  sku: string,
  date = new Date(),
  cwd = process.cwd(),
): string {
  const safeSku = sku.replace(/[^a-zA-Z0-9._-]/g, "_");
  const timestamp = date.toISOString().replace(/[:.]/g, "-");
  // The random suffix keeps parallel runs started in the same millisecond from
  // writing over each other's paid result.
  return join(cwd, ".anyapi", `${safeSku}-${timestamp}-${randomUUID()}.json`);
}

export async function writeRunOutput(
  result: RunResult,
  outputPath: string,
): Promise<void> {
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
}

export function summarizeRun(
  result: RunResult,
  outputPath: string,
  cwd = process.cwd(),
): string {
  const pathText = relative(cwd, outputPath) || outputPath;
  const cost = formatUsd(result.costUsd);
  const items =
    typeof result.items === "number" ? String(result.items) : "unknown";
  return [`Wrote ${pathText}`, `costUsd: ${cost}`, `items: ${items}`].join(
    "\n",
  );
}

// keptHintLine is the line that reports a gateway hint left after
// stripLargeResultHint. Callers write it to stderr in every output mode, so the
// caller always sees it and stdout stays valid JSON under --json.
export function keptHintLine(result: RunResult): string | undefined {
  return typeof result.hint === "string" && result.hint !== ""
    ? `hint: ${result.hint}`
    : undefined;
}

// parseMaxCost checks --max-cost before any request. A blank value would send
// an empty max_cost_usd, which the gateway reads as no ceiling at all.
export function parseMaxCost(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed) || !(Number(trimmed) > 0)) {
    throw new CliError("--max-cost must be a positive USD amount, for example 0.05.");
  }
  return trimmed;
}

// stripLargeResultHint removes the `large_result:` part of the server's `hint`.
// That part recommends server-side reshaping, which is the wrong advice for CLI
// users (local shaping over the saved file is free). The gateway joins several
// `<kind>: ` hints with spaces, and every other kind (paging_unavailable,
// malformed_query, date_adjusted, or one added later) tells the caller
// something about the result itself, so it is kept in the file and on stdout.
export function stripLargeResultHint(result: RunResult): RunResult {
  if (typeof result.hint !== "string") {
    return result;
  }
  const kept = result.hint
    .split(/\s+(?=[a-z]+(?:_[a-z]+)+: )/)
    .filter((part) => !part.startsWith("large_result:"))
    .join(" ");
  const { hint, ...rest } = result;
  return kept === "" ? rest : { ...rest, hint: kept };
}

// hintThresholdBytes is the saved-envelope size above which an unshaped run earns a
// one-line nudge toward free local re-slicing with `anyapi view`.
const hintThresholdBytes = 8 * 1024;

// localRereadHint returns a nudge to re-slice the saved file for free with
// `anyapi view`, but only for a large result saved without shape flags.
export function localRereadHint(
  result: RunResult,
  sku: string,
): string | undefined {
  if (Buffer.byteLength(JSON.stringify(result)) < hintThresholdBytes) {
    return undefined;
  }
  return `hint: slice this file at no cost: anyapi view --last ${sku} --jq '.data'`;
}

// isTrialCapReached detects the 402 the gateway returns once a trial key's spend
// cap is reached (error code trial_cap_reached). No charge is made for the
// blocked call.
export function isTrialCapReached(error: unknown): error is ApiError {
  if (!(error instanceof ApiError) || error.status !== 402) {
    return false;
  }
  if (!isRecord(error.body)) {
    return false;
  }
  const keys = [error.body.error, error.body.key, error.body.code];
  return keys.some((value) => value === "trial_cap_reached");
}

// formatTrialCapMessage relays the server's upgrade guidance when present, else a
// local default, then says how the CLI collects the credential: `anyapi connect`
// polls the device authorization the 402 carried, from any machine.
export function formatTrialCapMessage(error: unknown): string {
  const serverMessage = trialCapServerMessage(error);
  return [
    serverMessage ??
      "This trial key has reached its spend cap. No charge was made for the blocked call.",
    "With the CLI, run anyapi connect: it prints the approval link for your human, waits for the approval, and saves the new credential.",
  ].join("\n");
}

export function formatIdempotencyError(error: unknown): string | undefined {
  if (
    !(error instanceof ApiError) ||
    error.status !== 409 ||
    !isRecord(error.body)
  ) {
    return undefined;
  }
  switch (error.body.code) {
    case "idempotency_conflict":
      return "This idempotency key was already used for a different request. Use a new key, or retry with the original SKU and input.";
    case "idempotency_in_progress":
      return "The original request for this idempotency key is still running. Retry shortly with the same key.";
    default:
      return undefined;
  }
}

function trialCapServerMessage(error: unknown): string | undefined {
  if (
    error instanceof ApiError &&
    isRecord(error.body) &&
    typeof error.body.message === "string" &&
    error.body.message.length > 0
  ) {
    return error.body.message;
  }
  return undefined;
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalizeJson(value[key])]),
  );
}

function parseJson(raw: string, source: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError(`Invalid JSON in ${source}: ${message}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
