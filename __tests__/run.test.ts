import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { AnyApiClient } from "../src/api.js";
import { runCommand } from "../src/commands.js";
import { ApiError } from "../src/errors.js";
import {
  buildRunOutputPath,
  formatIdempotencyError,
  formatTrialCapMessage,
  isTrialCapReached,
  normalizeRunCLIOptions,
  parseRunInput,
  prepareRunIdempotency,
} from "../src/run.js";
import type { CommandContext } from "../src/io.js";
import type { FetchLike } from "../src/types.js";

describe("run idempotency", () => {
  it("maps Commander negated --no-wait into the transport option", () => {
    const command = new Command().exitOverride().option("--no-wait");
    command.parse(["node", "test", "--no-wait"]);
    expect(normalizeRunCLIOptions(command.opts()).noWait).toBe(true);
  });

  it("preserves customer output fields without recursive rewriting", async () => {
    const responseBody = {
      output: {
        found: true,
        data: {
          creditScore: 812,
          provider: "source named by the customer API",
          providers: ["first source", "second source"],
          nested: { provider: { name: "structured provider value" } },
        },
      },
      provider: "AnyAPI",
      costUsd: 0.01,
      items: 1,
    };
    const ctx = commandContext(async () => Response.json(responseBody));

    await runCommand(ctx, { apiKey: "aa_live_test" }, "finance.profile", {
      input: "{}",
      json: true,
    });

    const stdout = ctx.stdout.read()?.toString().trim();
    expect(JSON.parse(stdout)).toEqual(responseBody);
  });

  it("preserves balance response fields without recursive rewriting", async () => {
    const responseBody = {
      balanceUsd: 1.25,
      creditScore: 812,
      provider: "account-data-source",
      providers: ["account-data-source"],
    };
    const client = new AnyApiClient({
      apiKey: "aa_live_test",
      fetchImpl: async () => Response.json(responseBody),
      restBaseUrl: "https://example.test/v1",
    });

    await expect(client.balance()).resolves.toEqual(responseBody);
  });

  it("passes the command flag through to the idempotency key header", async () => {
    let requestInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (_input, init) => {
      requestInit = init;
      return Response.json({
        output: {},
        provider: "AnyAPI",
        costUsd: 0.01,
        items: 1,
      });
    };

    await runCommand(
      commandContext(fetchImpl),
      { apiKey: "aa_live_test" },
      "reddit.search",
      {
        input: '{"query":"anyapi"}',
        idempotencyKey: "k1",
        json: true,
      },
    );

    expect(new Headers(requestInit?.headers).get("Idempotency-Key")).toBe("k1");
  });

  it("generates a fresh idempotency key when the flag is absent", async () => {
    let requestInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (_input, init) => {
      requestInit = init;
      return Response.json({
        output: {},
        provider: "AnyAPI",
        costUsd: 0.01,
        items: 1,
      });
    };

    await runCommand(
      commandContext(fetchImpl),
      { apiKey: "aa_live_test" },
      "reddit.search",
      {
        input: '{"query":"anyapi"}',
        json: true,
      },
    );

    expect(new Headers(requestInit?.headers).get("Idempotency-Key")).toMatch(
      /^anyapi-auto-/,
    );
  });

  it("derives a fresh auto key while keeping equivalent request bodies stable", async () => {
    const firstInput = await parseRunInput({
      input: '{"query":"anyapi","filters":{"sort":"new","limit":5}}',
    });
    const secondInput = await parseRunInput({
      input: '{ "filters": { "limit": 5, "sort": "new" }, "query": "anyapi" }',
    });
    const date = new Date("2026-07-27T12:00:00Z");

    const first = prepareRunIdempotency(
      "reddit.search",
      firstInput,
      "auto",
      date,
    );
    const second = prepareRunIdempotency(
      "reddit.search",
      secondInput,
      "auto",
      date,
    );

    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(JSON.stringify(second.input)).toBe(JSON.stringify(first.input));
    expect(first.idempotencyKey).toMatch(/^anyapi-auto-[a-f0-9-]{36}$/);
    expect(second.idempotencyKey).toMatch(/^anyapi-auto-[a-f0-9-]{36}$/);
  });

  it("rejects explicit keys outside the gateway wire format", () => {
    expect(() => prepareRunIdempotency("reddit.search", {}, "")).toThrow(
      "1 to 255 visible ASCII",
    );
    expect(() =>
      prepareRunIdempotency("reddit.search", {}, "contains space"),
    ).toThrow("1 to 255 visible ASCII");
    expect(() =>
      prepareRunIdempotency("reddit.search", {}, "ends-with-newline\n"),
    ).toThrow("1 to 255 visible ASCII");
    expect(() =>
      prepareRunIdempotency("reddit.search", {}, "x".repeat(256)),
    ).toThrow("1 to 255 visible ASCII");
    expect(
      prepareRunIdempotency("reddit.search", {}, "x".repeat(255))
        .idempotencyKey,
    ).toHaveLength(255);
  });
});

describe("run rate limit", () => {
  it("passes through the gateway's 429 message and keeps the request id", async () => {
    const message =
      "this account's requests to this API could not be counted just now, so nothing was run or charged; retry in 37 seconds";
    const fetchImpl: FetchLike = async () =>
      Response.json(
        { error: message, code: "rate_limited" },
        { status: 429, headers: { "Retry-After": "37", "X-Anyapi-Request-Id": "req_limited" } },
      );

    await expect(
      runCommand(commandContext(fetchImpl), { apiKey: "aa_live_test" }, "reddit.search", {
        input: '{"query":"anyapi"}',
        json: true,
      }),
    ).rejects.toThrow(`${message} (request req_limited)`);
  });

  it("waits out a 429 while reading an accepted request and reads the same id again", async () => {
    const result = { output: { items: [] }, provider: "AnyAPI", costUsd: 0.01, items: 0 };
    const calls: string[] = [];
    const responses = [
      Response.json(
        { requestId: "req_running", sku: "reddit.search", status: "running", createdAt: "now", retryAfterSeconds: 1 },
        { status: 202 },
      ),
      Response.json(
        { error: "this request is still running; read it again after Retry-After seconds", code: "rate_limited" },
        { status: 429, headers: { "Retry-After": "1" } },
      ),
      Response.json({ requestId: "req_running", sku: "reddit.search", status: "succeeded", createdAt: "now", result }),
    ];
    const fetchImpl: FetchLike = async (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return responses.shift() as Response;
    };
    const ctx = commandContext(fetchImpl);

    await runCommand(ctx, { apiKey: "aa_live_test" }, "reddit.search", { input: '{"query":"anyapi"}', json: true });

    expect(JSON.parse(ctx.stdout.read()?.toString().trim())).toEqual({ ...result, requestId: "req_running" });
    expect(calls.filter((call) => call.startsWith("POST"))).toHaveLength(1);
    expect(calls.slice(1).every((call) => call.endsWith("/requests/req_running"))).toBe(true);
    expect(calls).toHaveLength(3);
  });
});

function commandContext(fetchImpl: FetchLike): CommandContext {
  return {
    cwd: "/tmp",
    homeDir: "/tmp",
    env: {},
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    fetchImpl,
  };
}

describe("run without a key", () => {
  const send = async (global: { apiKey?: string }, env: NodeJS.ProcessEnv = {}) => {
    let headers = new Headers();
    const ctx = commandContext(async (_input, init) => {
      headers = new Headers(init?.headers);
      return Response.json({ output: {}, provider: "AnyAPI", costUsd: 0, items: 0 });
    });
    ctx.homeDir = "/nonexistent-anyapi-home";
    ctx.env = env;
    await runCommand(ctx, global, "google.search", { input: "{}", json: true });
    return { headers, stdout: String(ctx.stdout.read() ?? ""), stderr: String(ctx.stderr.read() ?? "") };
  };

  it("asks for a free run and says how to go on, off stdout", async () => {
    const { headers, stdout, stderr } = await send({});
    expect(headers.get("x-anyapi-keyless")).toBe("1");
    expect(headers.has("authorization")).toBe(false);
    expect(JSON.parse(stdout).costUsd).toBe(0);
    expect(stderr).toContain("https://getanyapi.com/sign-up?utm_source=cli&utm_medium=keyless");
  });

  it("never asks for a free run when there is a key", async () => {
    for (const { headers, stderr } of [await send({ apiKey: "aa_live_x" }), await send({}, { ANYAPI_API_KEY: "aa_live_x" })]) {
      expect(headers.has("x-anyapi-keyless")).toBe(false);
      expect(headers.get("authorization")).toBe("Bearer aa_live_x");
      expect(stderr).toBe("");
    }
  });
});

describe("run output paths", () => {
  const date = new Date("2026-07-05T19:20:30.456Z");
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

  it("uses sku, a file-safe ISO timestamp, and a random suffix under .anyapi", () => {
    const path = buildRunOutputPath("reddit.search", date, "/tmp/project");
    expect(path.startsWith(join("/tmp/project", ".anyapi", "reddit.search-2026-07-05T19-20-30-456Z-"))).toBe(true);
    expect(path).toMatch(new RegExp(`-${uuid}\\.json$`));
  });

  it("gives parallel runs started in the same millisecond different files", () => {
    expect(buildRunOutputPath("reddit.search", date, "/tmp/project"))
      .not.toBe(buildRunOutputPath("reddit.search", date, "/tmp/project"));
  });

  it("replaces unsafe sku characters", () => {
    const path = buildRunOutputPath("web/scrape test", date, "/tmp/project");
    expect(path).toMatch(new RegExp(`/web_scrape_test-2026-07-05T19-20-30-456Z-${uuid}\\.json$`));
  });
});

describe("run envelope", () => {
  it("saves the request id from the response header with the result", async () => {
    const ctx = commandContext(async () => Response.json(
      { output: { found: true, data: {} }, provider: "AnyAPI", costUsd: 0.001, items: 0 },
      { headers: { "X-Anyapi-Request-Id": "req_sync" } },
    ));

    await runCommand(ctx, { apiKey: "aa_live_test" }, "reddit.search", { input: "{}", json: true });

    expect(JSON.parse(ctx.stdout.read()?.toString().trim()).requestId).toBe("req_sync");
  });

  it("drops only the large_result hint and shows the others", async () => {
    const hint = "malformed_query: X read this as word soup; send (a b) OR (c d). " +
      "large_result: this response is ~40 KB. To keep future runs small, re-run with `fields`. " +
      "paging_unavailable: this result came from a source that cannot return a nextCursor.";
    const ctx = commandContext(async () => Response.json(
      { output: { found: true, data: {} }, provider: "AnyAPI", costUsd: 0.001, items: 0, hint },
    ));

    await runCommand(ctx, { apiKey: "aa_live_test" }, "twitter.search", { input: "{}", json: true });

    expect(JSON.parse(ctx.stdout.read()?.toString().trim()).hint).toBe(
      "malformed_query: X read this as word soup; send (a b) OR (c d). " +
      "paging_unavailable: this result came from a source that cannot return a nextCursor.",
    );
  });

  it.each([
    ["--json", { json: true }],
    ["--json --summary", { json: true, summary: true }],
  ])("prints a kept hint on stderr with %s, keeping stdout valid JSON", async (_name, flags) => {
    const ctx = commandContext(async () => Response.json({
      output: { found: true, data: {} }, costUsd: 0.001, items: 0,
      hint: "malformed_query: X read this as word soup.",
    }));

    await runCommand(ctx, { apiKey: "aa_live_test" }, "twitter.search", { input: "{}", ...flags });

    expect(ctx.stderr.read()?.toString()).toContain("hint: malformed_query: X read this as word soup.");
    expect(() => JSON.parse(ctx.stdout.read()?.toString().trim())).not.toThrow();
  });

  it.each(["", "  ", "0", "-1", "abc"])("rejects --max-cost %j before any request", async (maxCost) => {
    let called = false;
    const ctx = commandContext(async () => { called = true; return Response.json({}); });

    await expect(runCommand(ctx, { apiKey: "aa_live_test" }, "reddit.search", { input: "{}", json: true, maxCost }))
      .rejects.toThrow("--max-cost must be a positive USD amount");
    expect(called).toBe(false);
  });
});

describe("failed run traceability", () => {
  // Every bug report filed through `anyapi report-bug` on 2026-08-26 said "no
  // request id was produced": the gateway sends one on X-Anyapi-Request-Id for
  // failures too, and this client dropped it, leaving support to reconstruct
  // the run from a customer id and a timestamp.
  it("surfaces the gateway request id on a failed run", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({ error: "all providers failed", code: "all_providers_failed" }),
        {
          status: 502,
          headers: {
            "Content-Type": "application/json",
            "X-Anyapi-Request-Id": "0a508adc-c7d7-4734-a43e-fdbb3d3b7b0e",
          },
        },
      );
    const client = new AnyApiClient({
      apiKey: "aa_live_test",
      fetchImpl,
      restBaseUrl: "https://example.test/v1",
    });

    await expect(client.run("facebook.search_companies", { query: "acme" }))
      .rejects.toThrow(
        "all providers failed (request 0a508adc-c7d7-4734-a43e-fdbb3d3b7b0e)",
      );
  });

  it("tells an OAuth session refused with 401 to sign in again, keeping the server message", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ error: "invalid credential" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    const client = new AnyApiClient({
      apiKey: "aa_at_expired",
      fetchImpl,
      restBaseUrl: "https://example.test/v1",
    });

    await expect(client.balance()).rejects.toThrow(
      /^invalid credential\. Your AnyAPI sign-in is no longer valid; run anyapi login to sign in again\.$/,
    );
  });

  it("leaves the message alone when the response carries no request id", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ error: "Missing or invalid API key." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    const client = new AnyApiClient({
      apiKey: "aa_live_test",
      fetchImpl,
      restBaseUrl: "https://example.test/v1",
    });

    await expect(client.run("reddit.search", { query: "anyapi" }))
      .rejects.toThrow(/^Missing or invalid API key\.$/);
  });
});

describe("402 handling", () => {
  it("detects trial cap errors and relays the server upgrade guidance", async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          error: "trial_cap_reached",
          message: "Trial budget used up; run anyapi connect.",
        }),
        { status: 402, headers: { "Content-Type": "application/json" } },
      );
    const client = new AnyApiClient({
      apiKey: "aa_live_test",
      fetchImpl,
      restBaseUrl: "https://example.test/v1",
    });

    try {
      await client.run("reddit.search", { query: "anyapi" });
      throw new Error("Expected run to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(isTrialCapReached(error)).toBe(true);
      expect(formatTrialCapMessage(error)).toMatch(
        /^Trial budget used up; run anyapi connect\.\nWith the CLI, run anyapi connect/,
      );
    }
  });

  it("falls back to a connect nudge when the 402 body has no message", () => {
    const error = new ApiError("trial_cap_reached", 402, {
      error: "trial_cap_reached",
    });
    expect(isTrialCapReached(error)).toBe(true);
    expect(formatTrialCapMessage(error)).toContain("anyapi connect");
  });
});

describe("409 idempotency handling", () => {
  it("explains when the key belongs to a different request using the error code", () => {
    const error = new ApiError("Original request is still running.", 409, {
      error: "Original request is still running.",
      code: "idempotency_conflict",
    });

    expect(formatIdempotencyError(error)).toBe(
      "This idempotency key was already used for a different request. Use a new key, or retry with the original SKU and input.",
    );
  });

  it("explains when the original request is still running using the error code", () => {
    const error = new ApiError("This key belongs to another request.", 409, {
      error: "This key belongs to another request.",
      code: "idempotency_in_progress",
    });

    expect(formatIdempotencyError(error)).toBe(
      "The original request for this idempotency key is still running. Retry shortly with the same key.",
    );
  });
});
